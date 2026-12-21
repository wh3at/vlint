export type FailureStage =
  | "config"
  | "report"
  | "provider"
  | "browser-setup"
  | "authentication"
  | "navigation"
  | "ready-condition"
  | "web-font"
  | "rule-evaluation"
  | "interrupt";

export type FailureCode =
  | "config-not-found"
  | "report-write-failed"
  | "config-read-failed"
  | "config-too-large"
  | "config-invalid-json"
  | "config-schema-invalid"
  | "config-already-exists"
  | "config-write-failed"
  | "init-device-unavailable"
  | "init-environment-required"
  | "init-environment-invalid"
  | "targets-empty"
  | "provider-spawn-failed"
  | "provider-exit-nonzero"
  | "provider-timeout"
  | "provider-output-too-large"
  | "provider-output-invalid"
  | "provider-empty"
  | "provider-cleanup-failed"
  | "browser-cache-override-unsupported"
  | "browser-download-host-override-unsupported"
  | "browser-missing"
  | "browser-install-failed"
  | "browser-launch-failed"
  | "browser-incompatible"
  | "browser-context-failed"
  | "browser-page-failed"
  | "browser-cleanup-failed"
  | "state-missing"
  | "state-read-failed"
  | "state-not-regular"
  | "state-too-large"
  | "state-invalid"
  | "state-apply-failed"
  | "navigation-network"
  | "navigation-http-status"
  | "navigation-timeout"
  | "url-mismatch"
  | "navigation-during-measurement"
  | "ready-invalid-selector"
  | "ready-timeout"
  | "ready-lost"
  | "minimum-inspected-unmet"
  | "elements-inspected-invalid"
  | "font-load-failed"
  | "font-check-timeout"
  | "font-load-timeout"
  | "candidate-selector-invalid"
  | "exclude-selector-invalid"
  | "label-selector-invalid"
  | "label-selector-cardinality"
  | "label-selector-not-rendered"
  | "generated-content-unsupported"
  | "diagnostic-field-too-large"
  | "geometry-evaluation-failed"
  | "rule-script-failed"
  | "plugin-file-not-found"
  | "plugin-path-invalid"
  | "plugin-source-too-large"
  | "plugin-source-read-failed"
  | "plugin-dependency-forbidden"
  | "plugin-transpile-failed"
  | "plugin-contract-invalid"
  | "plugin-contract-version-mismatch"
  | "plugin-settings-invalid"
  | "plugin-descriptor-invalid"
  | "plugin-load-failed"
  | "plugin-load-timeout"
  | "plugin-evaluator-invalid"
  | "plugin-finalizer-invalid"
  | "plugin-evaluation-timeout"
  | "plugin-finalization-timeout"
  | "plugin-diagnostic-too-large"
  | "local-violation-invalid"
  | "local-fact-invalid"
  | "signal-interrupt";

export type MeasurementPhase = "before" | "after";

export interface FailedFont {
  readonly family: string;
  readonly weight: string;
}

export interface MeasurementDiagnostic {
  readonly phase: MeasurementPhase;
  readonly reason: "font-error" | "dom-not-ready" | "fonts-loading" | "state-check-failed";
}

export interface FailureDetail {
  readonly stage: FailureStage;
  readonly code: FailureCode;
  readonly message: string;
  readonly causeMessage?: string;
}

export interface Failure extends FailureDetail {
  readonly failedFonts?: readonly FailedFont[];
  readonly relatedFailure?: FailureDetail;
  readonly target: string | null;
  readonly device: string | null;
  readonly rule: string | null;
  readonly actualUrl?: string;
  readonly measurement?: MeasurementDiagnostic;
}

export function causeMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function ruleScriptFailure(error: unknown): FailureDetail {
  return {
    stage: "rule-evaluation", code: "rule-script-failed",
    message: "internal adapter operation failed", causeMessage: causeMessage(error),
  };
}

export function withRelatedFailure(primary: Failure, earlier: Failure): Failure {
  const { stage, code, message, causeMessage } = earlier;
  const current = primary.failedFonts ?? [];
  const missing = earlier.failedFonts?.filter(font => !current.some(
    observed => observed.family === font.family && observed.weight === font.weight,
  ));
  const result = missing?.length ? { ...primary, failedFonts: [...current, ...missing] } : primary;
  if (earlier.failedFonts && primary.failedFonts && code === primary.code && causeMessage === undefined) return result;
  return {
    ...result,
    relatedFailure: { stage, code, message, ...(causeMessage !== undefined && { causeMessage }) },
  };
}

export type BoundaryResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: Failure };

export function boundarySuccess<T>(value: T): BoundaryResult<T> {
  return { ok: true, value };
}

export function boundaryFailure<T>(failure: Failure): BoundaryResult<T> {
  return { ok: false, failure };
}
