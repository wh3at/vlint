import type { Frame, Page, Request } from "playwright";
import type { EffectiveAuditCase } from "../contracts/config";
import type { RuleEvaluationOutcome } from "../contracts/evaluation";
import type { Failure, MeasurementPhase } from "../contracts/failure";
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
    if (!sameUrl(actualUrl, fixedUrl)) return navigationFailure(actualUrl);
    if (snapshot.failedFonts.length) return { ...fontLoadFailure(phase, snapshot.failedFonts), ...scope, actualUrl };
    if (!ready) return readyLost(actualUrl, "dom-not-ready");
    if (snapshot.status !== "loaded") return phase === "before" ? "fonts-loading" : readyLost(actualUrl, "fonts-loading");
    return null;
  } catch {
    const actualUrl = page.url();
    if (!sameUrl(actualUrl, fixedUrl) || auditCase.readyCondition === null) return navigationFailure(actualUrl);
    return readyLost(actualUrl, "state-check-failed");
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
  while (true) {
    const fonts = await waitForFonts(page, deadline, signal, "before");
    if (!fonts.ok && fonts.failure.code === "signal-interrupt") return failedMeasurement(fonts.failure);
    let boundary: Failure | "fonts-loading" | null;
    try {
      boundary = await raceDeadline(deadline, signal, () => checkBoundary(page, auditCase, fixedUrl, "before"));
    } catch (error) {
      if (isAbortError(error)) return failedMeasurement(interruptFailure());
      if (isTimeoutError(error)) return failedMeasurement({ stage: "web-font", code: "font-load-timeout", message: "web fonts did not settle within the target deadline", target: auditCase.name, device: auditCase.deviceName, rule: null, actualUrl: page.url() });
      throw error;
    }
    if (boundary !== null && boundary !== "fonts-loading") return failedMeasurement(boundary);
    if (!fonts.ok) return failedMeasurement({ ...fonts.failure, target: auditCase.name, device: auditCase.deviceName, actualUrl: page.url() });
    if (boundary === null) break;
  }
  let outcome: RuleEvaluationOutcome;
  try {
    outcome = await evaluate(page);
  } catch (error) {
    const failure = await checkBoundary(page, auditCase, fixedUrl, "after");
    if (failure !== null) return failedMeasurement(failure);
    throw error;
  }
  const failure = await checkBoundary(page, auditCase, fixedUrl, "after");
  return failure === null ? outcome : failedMeasurement(failure);
}
