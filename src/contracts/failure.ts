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

export type MeasurementDiagnostic =
  | { readonly phase: MeasurementPhase; readonly reason: "font-error"; readonly failedFonts: readonly FailedFont[] }
  | { readonly phase: MeasurementPhase; readonly reason: "dom-not-ready" | "fonts-loading" | "state-check-failed" };

export interface Failure {
  readonly stage: FailureStage;
  readonly code: FailureCode;
  readonly message: string;
  readonly target: string | null;
  readonly device: string | null;
  readonly rule: string | null;
  readonly actualUrl?: string;
  readonly measurement?: MeasurementDiagnostic;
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
