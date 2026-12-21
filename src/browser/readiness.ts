import type { Page } from "playwright";
import type { ReadyState } from "../contracts/config";
import { boundaryFailure, boundarySuccess, causeMessage, type BoundaryResult, type FailedFont, type Failure, type MeasurementPhase } from "../contracts/failure";

/** Monotonic budget shared across the target acquisition stages (KTD7). */
export interface Deadline {
  readonly totalMs: number;
  remainingMs(): number;
  elapsedMs(): number;
}

export function createDeadline(totalMs: number): Deadline {
  const start = Date.now();
  return {
    totalMs,
    remainingMs: () => Math.max(0, totalMs - (Date.now() - start)),
    elapsedMs: () => Date.now() - start,
  };
}

export function interruptFailure(): Failure {
  return {
    stage: "interrupt",
    code: "signal-interrupt",
    message: "operation cancelled",
    target: null,
    device: null,
    rule: null,
  };
}

function readyFailure(code: Failure["code"], message: string): Failure {
  return { stage: "ready-condition", code, message, target: null, device: null, rule: null };
}

function fontFailure(code: Failure["code"], message: string): Failure {
  return { stage: "web-font", code, message, target: null, device: null, rule: null };
}

export function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/**
 * Races a task against an abort signal. Resolves/rejects with the task's
 * outcome; rejects with an `AbortError` the instant the signal fires. Used so a
 * cancellation request during any acquisition wait recovers promptly through the
 * same LIFO cleanup path as a normal failure.
 */
export function raceAbort<T>(signal: AbortSignal | undefined, task: Promise<T>): Promise<T> {
  if (signal === undefined) return task;
  if (signal.aborted) return Promise.reject(abortError());
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const onAbort = (): void => reject(abortError());
  signal.addEventListener("abort", onAbort, { once: true });
  task.then(
    (value) => {
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    },
    (error: unknown) => {
      signal.removeEventListener("abort", onAbort);
      reject(error);
    },
  );
  return promise;
}

export function raceDeadline<T>(deadline: Deadline, signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T> {
  if (signalAborted(signal)) return Promise.reject(abortError());
  const remaining = deadline.remainingMs();
  if (remaining <= 0) return Promise.reject(deadlineError());
  return new Promise<T>((resolve, reject) => {
    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => { cleanup(); reject(abortError()); };
    const timer = setTimeout(() => { cleanup(); reject(deadlineError()); }, remaining);
    signal?.addEventListener("abort", onAbort, { once: true });
    Promise.resolve().then(() => {
      if (signalAborted(signal)) throw abortError();
      if (deadline.remainingMs() <= 0) throw deadlineError();
      return task();
    }).then(
      (value) => { cleanup(); if (deadline.remainingMs() <= 0) reject(deadlineError()); else resolve(value); },
      (error: unknown) => {
        cleanup();
        reject(deadline.remainingMs() <= 0 && !isAbortError(error) ? deadlineError(causeMessage(error)) : error);
      },
    );
  });
}

function deadlineError(message = "deadline exceeded"): Error {
  const error = new Error(message);
  error.name = "TimeoutError";
  return error;
}

function abortError(): Error {
  const error = new Error("cancelled");
  error.name = "AbortError";
  return error;
}


export function signalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * Waits for the declarative ready selector to reach `state` within the
 * remaining target budget. A timed-out wait is `ready-timeout`; an invalid
 * selector is `ready-invalid-selector`; an abort is an interrupt failure.
 */
export async function waitForReadyCondition(
  page: Page,
  selector: string,
  state: ReadyState,
  deadline: Deadline,
  signal: AbortSignal | undefined = undefined,
): Promise<BoundaryResult<void>> {
  if (signalAborted(signal)) return boundaryFailure(interruptFailure());
  const timeout = deadline.remainingMs();
  try {
    await raceAbort(signal, page.waitForSelector(selector, { state, timeout }));
  } catch (error) {
    if (isAbortError(error)) return boundaryFailure(interruptFailure());
    const failure = isTimeoutError(error)
      ? readyFailure("ready-timeout", "ready condition was not reached within the target deadline")
      : readyFailure("ready-invalid-selector", "ready selector is invalid");
    return boundaryFailure({ ...failure, causeMessage: causeMessage(error) });
  }
  return boundarySuccess(undefined);
}

export function readFontState(mode: "wait" | "boundary") {
  if (mode === "boundary") document.documentElement.getBoundingClientRect();
  const status = mode === "wait" ? document.fonts.status : undefined;
  if (status === "loading") return { status, failedFonts: [], url: location.href };

  const failedFonts: FailedFont[] = [];
  document.fonts.forEach((face) => {
    if (face.status === "error") failedFonts.push({ family: face.family, weight: face.weight });
  });
  return { url: location.href, status: status ?? document.fonts.status, failedFonts };
}

export function fontLoadFailure(phase: MeasurementPhase | "initial", failedFonts: readonly FailedFont[] = []): Failure {
  const message = failedFonts.length ? "one or more web fonts failed to load" : "web font readiness check failed";
  const failure = fontFailure("font-load-failed", phase === "initial" ? message : `${message} ${phase} rule evaluation`);
  return {
    ...failure,
    ...(failedFonts.length ? { failedFonts } : {}),
    ...(phase === "initial" ? {} : { measurement: { phase, reason: failedFonts.length ? "font-error" : "state-check-failed" } }),
  };
}

export async function waitForFonts(
  page: Page,
  deadline: Deadline,
  signal: AbortSignal | undefined = undefined,
  phase: "initial" | "before" = "initial",
): Promise<BoundaryResult<void>> {
  let waitingForLoad = false;
  try {
    while (true) {
      const state = await raceDeadline(deadline, signal, () => page.evaluate(readFontState, "wait" as const));
      if (state.failedFonts.length) return boundaryFailure(fontLoadFailure(phase, state.failedFonts));
      if (state.status === "loaded") return boundarySuccess(undefined);
      waitingForLoad = true;
      await raceDeadline(deadline, signal, () =>
        page.waitForFunction(
          () => document.fonts.status === "loaded",
          undefined,
          { timeout: deadline.remainingMs() },
        ).then((handle) => handle.dispose()),
      );
      waitingForLoad = false;
    }
  } catch (error) {
    if (isAbortError(error)) return boundaryFailure(interruptFailure());
    if (!isTimeoutError(error)) return boundaryFailure({ ...fontLoadFailure(phase), causeMessage: causeMessage(error) });
    const failure = waitingForLoad
      ? fontFailure("font-load-timeout", "web fonts did not settle within the target deadline")
      : fontFailure("font-check-timeout", "the browser did not return the web font state within the deadline");
    return boundaryFailure({ ...failure, causeMessage: causeMessage(error) });
  }
}
