import { platform, arch, release } from "node:os";
import { existsSync } from "node:fs";
import { chromium, firefox, webkit, type Browser } from "playwright";
import coreBundle from "playwright-core/lib/coreBundle";
import { escapeTerminal } from "../output/terminal";

import type { BrowserEngine } from "../contracts/config";
import type { EngineExecution } from "../contracts/result";

interface Executable {
  readonly name: string;
  readonly revision: string;
  readonly browserVersion?: string;
  readonly directory: string;
  readonly downloadURLs: readonly string[];
  executablePath(): string;
  _validateHostRequirements(language: string): Promise<void>;
}

interface Registry {
  findExecutable(name: string): Executable;
  installDeps(executables: readonly Executable[], dryRun: boolean): Promise<void>;
  install(executables: readonly Executable[], options: { force: boolean }): Promise<void>;
  validateHostRequirementsForExecutablesIfNeeded(executables: readonly Executable[], language: string): Promise<void>;
}

const bundle = coreBundle as unknown as { registry: { registry: Registry }; utils: { isOfficiallySupportedPlatform: boolean } };
const registry = bundle.registry.registry;
const engines = { chromium, firefox, webkit };
const engineNames = Object.keys(engines) as BrowserEngine[];

export interface EngineReadiness extends EngineExecution {
  readonly status: "ready" | "unavailable";
  readonly executablePresent: boolean;
  readonly dependencyValidation: "passed" | "failed" | "not-run";
  readonly launch: "passed" | "failed" | "not-run";
  readonly emptyPage: "passed" | "failed" | "not-run";
  readonly close: "passed" | "failed" | "not-run";
  readonly diagnostic: string | null;
}

export function managedExecutable(engine: BrowserEngine): Executable {
  return registry.findExecutable(engine === "chromium" ? "chromium-headless-shell" : engine);
}

export function managedEngineExecution(engine: BrowserEngine, obtainedVersion: string | null = null): EngineExecution {
  const executable = managedExecutable(engine);
  return {
    engine,
    expectedVersion: executable.browserVersion ?? null,
    obtainedVersion,
    versionSource: obtainedVersion === null ? null : engine === "webkit" ? "playwright-metadata" : "browser.version",
    revision: executable.revision,
    artifact: { name: executable.name, directory: executable.directory, downloadURLs: executable.downloadURLs },
    executablePath: executable.executablePath(),
    diagnostic: null,
  };
}

export function managedBrowsersPresent(): boolean {
  return engineNames.every((engine) => existsSync(managedExecutable(engine).executablePath()));
}

export async function downloadManagedBrowsers(force: boolean): Promise<void> {
  await registry.install(engineNames.map(managedExecutable), { force });
}

export function supportsManagedBrowserDependencyInstall(): boolean {
  return platform() === "linux" && bundle.utils.isOfficiallySupportedPlatform;
}

export async function installManagedBrowserDependencies(): Promise<void> {
  await registry.installDeps(engineNames.map(managedExecutable), false);
}

function withCancellation<T>(operation: Promise<T>, signal?: AbortSignal, onLateResult?: (value: T) => Promise<void>): Promise<T> {
  if (signal === undefined) return operation;
  return new Promise<T>((resolve, reject) => {
    let cancelled = false;
    const abort = () => {
      cancelled = true;
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    operation.then((value) => {
      signal.removeEventListener("abort", abort);
      if (cancelled) {
        void onLateResult?.(value).catch(() => {});
      } else {
        resolve(value);
      }
    }, (error: unknown) => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  });
}

function reportedMissingLinuxLibraries(error: unknown): readonly string[] | undefined {
  if (!(error instanceof Error)) return undefined;
  const [opening, border, heading, ...details] = error.message.split("\n");
  if (opening !== "" || !border?.startsWith("╔") || !heading?.startsWith("║ Host system is missing dependencies to run browsers.")) return undefined;
  return details.flatMap((line) => {
    const library = /^║\s+(\S+\.so(?:\.\S+)?)\s+║$/.exec(line)?.[1];
    return library === undefined ? [] : [library];
  });
}

export async function inspectManagedBrowsers(signal?: AbortSignal) {
  const { ready, host, engines } = await probeManagedBrowsers(signal, "cached");
  return { ready, host, engines };
}

export function inspectManagedBrowsersForInstall(signal?: AbortSignal) {
  return probeManagedBrowsers(signal, "fresh");
}

async function probeManagedBrowsers(signal: AbortSignal | undefined, validation: "cached" | "fresh") {
  const results: EngineReadiness[] = [];
  const missingLibrariesByEngine = new Map<BrowserEngine, readonly string[]>();
  for (const engine of engineNames) {
    signal?.throwIfAborted();
    const executable = managedExecutable(engine);
    const path = executable.executablePath();
    let browser: Browser | undefined;
    let obtainedVersion: string | null = null;
    let dependencyValidation: EngineReadiness["dependencyValidation"] = "not-run";
    let launch: EngineReadiness["launch"] = "not-run";
    let emptyPage: EngineReadiness["emptyPage"] = "not-run";
    let close: EngineReadiness["close"] = "not-run";
    let diagnostic: string | null = null;
    try {
      signal?.throwIfAborted();
      dependencyValidation = "failed";
      const validate = validation === "fresh"
        ? executable._validateHostRequirements("javascript")
        : registry.validateHostRequirementsForExecutablesIfNeeded([executable], "javascript");
      await withCancellation(validate, signal);
      dependencyValidation = "passed";
      launch = "failed";
      browser = await withCancellation(engines[engine].launch({ headless: true, timeout: 30_000 }), signal, (lateBrowser) => lateBrowser.close());
      launch = "passed";
      obtainedVersion = browser.version();
      if (executable.browserVersion !== undefined && obtainedVersion !== executable.browserVersion) {
        throw new Error(`managed browser version does not match expected version: expected ${executable.browserVersion}, obtained ${obtainedVersion}`);
      }
      emptyPage = "failed";
      const page = await withCancellation(browser.newPage(), signal);
      await withCancellation(page.close(), signal);
      emptyPage = "passed";
    } catch (error) {
      signal?.throwIfAborted();
      if (validation === "fresh" && dependencyValidation === "failed") {
        const missingLibraries = reportedMissingLinuxLibraries(error);
        if (missingLibraries !== undefined) missingLibrariesByEngine.set(engine, missingLibraries);
      }
      diagnostic = escapeTerminal(error instanceof Error ? error.message : String(error));
    } finally {
      if (browser !== undefined) {
        close = "failed";
        try {
          await withCancellation(browser.close(), signal);
          close = "passed";
        } catch (error) {
          signal?.throwIfAborted();
          diagnostic = escapeTerminal(error instanceof Error ? error.message : String(error));
        }
      }
    }
    const ready = dependencyValidation === "passed" && launch === "passed" && emptyPage === "passed" && close === "passed";
    results.push({ ...managedEngineExecution(engine, obtainedVersion), status: ready ? "ready" : "unavailable",
      executablePresent: existsSync(path), dependencyValidation, launch, emptyPage, close, diagnostic });
  }
  return { ready: results.every((result) => result.status === "ready"), host: { platform: platform(), architecture: arch(), release: release() }, engines: results, missingLibrariesByEngine };
}
