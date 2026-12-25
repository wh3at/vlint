import type { Frame, Page, Request } from "playwright";
import type { EffectiveAuditCase } from "../contracts/config";
import type { RuleEvaluationOutcome } from "../contracts/evaluation";
import { causeMessage, ruleScriptFailure, withRelatedFailure, type Failure, type MeasurementPhase } from "../contracts/failure";
import { createDeadline, fontLoadFailure, interruptFailure, isAbortError, isTimeoutError, raceDeadline, readFontState, waitForFonts } from "./readiness";

export function sameUrl(left: string, right: string): boolean {
  return new URL(left).href === new URL(right).href;
}

export function observeMainFrameNavigation(
  page: Page,
  fixedUrl: string,
  onNavigation: (url: string) => void,
): { stop(): void; hasDocumentNavigation(): boolean } {
  let documentNavigation = false;
  const onRequest = (request: Request): void => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentNavigation = true;
  };
  const onFrameNavigated = (frame: Frame): void => {
    if (frame !== page.mainFrame()) return;
    const url = frame.url();
    if (documentNavigation || !sameUrl(url, fixedUrl)) onNavigation(url);
  };
  page.on("request", onRequest);
  page.on("framenavigated", onFrameNavigated);
  return {
    hasDocumentNavigation: () => documentNavigation,
    stop: () => {
      page.off("request", onRequest);
      page.off("framenavigated", onFrameNavigated);
    },
  };
}

export function allowedArrival(auditCase: Pick<EffectiveAuditCase, "url" | "allowedUrls">, url: string): boolean {
  return [auditCase.url, ...(auditCase.allowedUrls ?? [])].some((allowed) => sameUrl(allowed, url));
}

function checkBoundary(page: Page, auditCase: EffectiveAuditCase, fixedUrl: string, phase: "after"): Promise<Failure | null>;
function checkBoundary(page: Page, auditCase: EffectiveAuditCase, fixedUrl: string, phase: "before"): Promise<Failure | "fonts-loading" | null>;
async function checkBoundary(page: Page, auditCase: EffectiveAuditCase, fixedUrl: string, phase: MeasurementPhase): Promise<Failure | "fonts-loading" | null> {
  const scope = { target: auditCase.name, device: auditCase.deviceName, rule: null };
  function navigationFailure(actualUrl: string): Failure {
    return {
      ...scope, actualUrl, stage: "navigation",
      code: sameUrl(actualUrl, fixedUrl) ? "navigation-during-measurement" : "url-mismatch",
      message: `target URL could not be verified ${phase} rule evaluation`,
    };
  }
  function readyLost(actualUrl: string, reason: "dom-not-ready" | "fonts-loading" | "state-check-failed"): Failure {
    const messages = {
      "dom-not-ready": "the DOM ready condition was not satisfied",
      "fonts-loading": "web fonts were still loading",
      "state-check-failed": "the ready state could not be verified",
    };
    return {
      ...scope, actualUrl, stage: "ready-condition", code: "ready-lost",
      message: `${messages[reason]} ${phase} rule evaluation`,
      measurement: { phase, reason },
    };
  }
  try {
    const condition = auditCase.readyCondition;
    let ready = true;
    if (condition !== null) {
      const locator = page.locator(condition.selector);
      const matches = condition.state === "attached" ? locator : locator.filter({ visible: true });
      const count = await matches.count();
      ready = condition.state === "hidden" ? count === 0 : count > 0;
    }
    const snapshot = await page.evaluate(readFontState, "boundary" as const);
    const actualUrl = snapshot.url;
    if (!sameUrl(actualUrl, fixedUrl)) {
      const failure = navigationFailure(actualUrl);
      return snapshot.failedFonts.length ? { ...failure, failedFonts: snapshot.failedFonts } : failure;
    }
    if (snapshot.failedFonts.length) return { ...fontLoadFailure(phase, snapshot.failedFonts), ...scope, actualUrl };
    if (!ready) return readyLost(actualUrl, "dom-not-ready");
    if (snapshot.status !== "loaded") return phase === "before" ? "fonts-loading" : readyLost(actualUrl, "fonts-loading");
    return null;
  } catch (error) {
    const actualUrl = page.url();
    const failure = !sameUrl(actualUrl, fixedUrl) || auditCase.readyCondition === null
      ? navigationFailure(actualUrl)
      : readyLost(actualUrl, "state-check-failed");
    return { ...failure, causeMessage: causeMessage(error) };
  }
}

function failedMeasurement(failure: Failure): RuleEvaluationOutcome {
  return { facts: { elementsInspected: 0, violations: [] }, failure };
}

export async function measureRule(
  page: Page,
  auditCase: EffectiveAuditCase,
  fixedUrl: string,
  evaluate: (page: Page) => Promise<RuleEvaluationOutcome>,
  signal?: AbortSignal,
): Promise<RuleEvaluationOutcome> {
  const deadline = createDeadline(auditCase.timeoutMs);
  let retry = false;
  while (true) {
    const fonts = await waitForFonts(page, deadline, signal, "before");
    if (!fonts.ok && fonts.failure.code === "signal-interrupt") return failedMeasurement(fonts.failure);
    try {
      const boundary = await raceDeadline(deadline, signal, () => checkBoundary(page, auditCase, fixedUrl, "before"));
      if (boundary !== null && boundary !== "fonts-loading") {
        return failedMeasurement(fonts.ok ? boundary : withRelatedFailure(boundary, fonts.failure));
      }
      if (!fonts.ok) return failedMeasurement({ ...fonts.failure, target: auditCase.name, device: auditCase.deviceName, actualUrl: page.url() });
      if (boundary === "fonts-loading") continue;
      const outcome = retry ? await raceDeadline(deadline, signal, evaluateOnce) : await evaluateOnce();
      if (outcome !== "fonts-loading") return outcome;
      retry = true;
    } catch (error) {
      if (isAbortError(error)) return failedMeasurement(interruptFailure());
      if (!isTimeoutError(error) || deadline.remainingMs() > 0) throw error;
      const timeout: Failure = {
        stage: "web-font", code: "font-load-timeout", message: "web fonts did not settle within the target deadline",
        causeMessage: causeMessage(error), target: auditCase.name, device: auditCase.deviceName, rule: null, actualUrl: page.url(),
      };
      return failedMeasurement(fonts.ok ? timeout : withRelatedFailure(timeout, fonts.failure));
    }
  }

  async function evaluateOnce(): Promise<RuleEvaluationOutcome | "fonts-loading"> {
    let outcome: RuleEvaluationOutcome;
    try {
      outcome = await evaluate(page);
    } catch (error) {
      const failure = await checkBoundary(page, auditCase, fixedUrl, "after");
      if (failure !== null) return failedMeasurement({
        ...failure,
        relatedFailure: ruleScriptFailure(error),
      });
      throw error;
    }
    const failure = await checkBoundary(page, auditCase, fixedUrl, "after");
    if (failure === null) return outcome;
    if (outcome.failure === null && failure.measurement?.reason === "fonts-loading") return "fonts-loading";
    return failedMeasurement(outcome.failure === null ? failure : withRelatedFailure(failure, outcome.failure));
  }
}
