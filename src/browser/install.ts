import { escapeTerminal } from "../output/terminal";
import { downloadManagedBrowsers, inspectManagedBrowsersForInstall, installManagedBrowserDependencies, managedBrowsersPresent, managedExecutable, supportsManagedBrowserDependencyInstall, type EngineReadiness } from "./management";
import { readdirSync, readFileSync } from "node:fs";
import coreBundle from "playwright-core/lib/coreBundle";
import {
  boundaryFailure,
  boundarySuccess,
  type BoundaryResult,
  type Failure,
} from "../contracts/failure";
import { interruptFailure, isAbortError, raceAbort, signalAborted } from "./readiness";

const bundle = coreBundle as unknown as { registry: { runOopDownloadBrowserMain(): void } };

export const MANAGED_BROWSER_NAME = "chromium-headless-shell";
export type ManagedBrowserName = typeof MANAGED_BROWSER_NAME;

export interface ManagedBrowserInfo {
  readonly name: ManagedBrowserName;
  readonly revision: string;
  readonly browserVersion: string;
  readonly executablePath: string;
}

export type InstallOutcomeKind = "already-present" | "installed" | "repaired";

export interface InstallOutcome {
  readonly kind: InstallOutcomeKind;
}

export interface InstallOptions {
  readonly force: boolean;
  readonly signal?: AbortSignal;
}

export const INSTALLER_WORKER_TOKEN = "__vlint_internal_browser_installer_worker__";

type InstallAction = "--force" | "--no-force" | "--dependencies";

const WORKER_GRACE_MS = 3_000;

function browserSetupFailure(code: Failure["code"], message: string): Failure {
  return { stage: "browser-setup", code, message, target: null, device: null, rule: null };
}

export function isInstallerWorkerInvocation(argv: readonly string[]): boolean {
  return argv.length === 4
    && argv[2] === INSTALLER_WORKER_TOKEN
    && (argv[3] === "--force" || argv[3] === "--no-force" || argv[3] === "--dependencies");
}

export function isOopDownloaderInvocation(firstArg: string | undefined): boolean {
  return firstArg !== undefined && firstArg.endsWith("/oopBrowserDownload.js");
}

export function runOopDownloaderMain(): void {
  bundle.registry.runOopDownloadBrowserMain();
}

export async function runInstallerWorkerMain(argv: readonly string[]): Promise<void> {
  process.on("SIGINT", () => undefined);
  process.env.PLAYWRIGHT_SKIP_BROWSER_GC = "1";
  try {
    if (argv[3] === "--dependencies") {
      await installManagedBrowserDependencies();
    } else {
      await downloadManagedBrowsers(argv[3] === "--force");
    }
    process.exit(0);
  } catch (error) {
    console.error(escapeTerminal(error instanceof Error ? error.message : String(error)));
    process.exit(2);
  }
}

export function findManagedBrowser(): ManagedBrowserInfo {
  const executable = managedExecutable("chromium");
  return {
    name: MANAGED_BROWSER_NAME,
    revision: String(executable.revision),
    browserVersion: String(executable.browserVersion),
    executablePath: executable.executablePath(),
  };
}

async function terminateInstallerTree(pid: number): Promise<void> {
  const snapshot = (child: number) => {
    try {
      const stat = readFileSync(`/proc/${child}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(") ") + 2).split(" ");
      return { state: fields[0], parent: Number(fields[1]), start: fields[19] };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  };
  const processes = new Map<number, NonNullable<ReturnType<typeof snapshot>>>();
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const info = snapshot(Number(entry));
    if (info !== undefined) processes.set(Number(entry), info);
  }
  const owned = new Set([pid]);
  for (const parent of owned) {
    for (const [child, info] of processes) {
      if (info.parent === parent) owned.add(child);
    }
  }
  const alive = (child: number): boolean => {
    const current = snapshot(child);
    return current !== undefined && current.state !== "Z" && current.start === processes.get(child)?.start;
  };
  const signalOwned = (sig: "SIGTERM" | "SIGKILL"): void => {
    for (const child of [...owned].reverse()) {
      if (!alive(child)) continue;
      try { process.kill(child, sig); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
          console.error(`Browser preparation cleanup could not send ${sig} to process ${child}: ${escapeTerminal(String(error))}`);
        }
      }
    }
  };
  signalOwned("SIGTERM");
  const deadline = Date.now() + WORKER_GRACE_MS;
  while ([...owned].some(alive) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if ([...owned].some(alive)) signalOwned("SIGKILL");
}

type InstallActionOutcome = { readonly aborted: boolean; readonly success: boolean };

async function runInstallAction(action: InstallAction, signal?: AbortSignal): Promise<InstallActionOutcome> {
  if (signalAborted(signal)) return { aborted: true, success: false };
  const proc = Bun.spawn({
    cmd: [process.execPath, INSTALLER_WORKER_TOKEN, action],
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    detached: false,
  });
  const pid = proc.pid;
  try {
    const code = await raceAbort(signal, proc.exited);
    return { aborted: false, success: code === 0 };
  } catch (error) {
    if (isAbortError(error)) {
      await terminateInstallerTree(pid);
      await proc.exited;
      return { aborted: true, success: false };
    }
    throw error;
  }
}

function describeUnavailableEngine(engine: EngineReadiness, missingLibraries?: readonly string[]): string {
  if (missingLibraries !== undefined) {
    const details = missingLibraries.length === 0 ? "" : ` (${missingLibraries.join(", ")})`;
    return `${engine.engine}: missing system libraries${details}. Install the libraries supplied by your distribution. On Omarchy/Arch, use ldd on the binaries and shared libraries in ${engine.artifact.directory} and pacman -F to find which packages provide the missing files.`;
  }
  return `${engine.engine}: ${engine.diagnostic ?? "launch verification failed"}`;
}

export async function installBrowser(options: InstallOptions): Promise<BoundaryResult<InstallOutcome>> {
  if (signalAborted(options.signal)) return boundaryFailure(interruptFailure());
  try {
    const alreadyPresent = managedBrowsersPresent();
    const download = await runInstallAction(options.force ? "--force" : "--no-force", options.signal);
    if (download.aborted) return boundaryFailure(interruptFailure());
    if (!download.success) {
      return boundaryFailure(browserSetupFailure("browser-install-failed", "Managed browser download failed"));
    }
    const canInstallDependencies = supportsManagedBrowserDependencyInstall();
    let status = await inspectManagedBrowsersForInstall(options.signal);
    let installedDependencies = false;
    if (canInstallDependencies && status.missingLibrariesByEngine.size > 0) {
      const dependencies = await runInstallAction("--dependencies", options.signal);
      if (dependencies.aborted) return boundaryFailure(interruptFailure());
      if (!dependencies.success) {
        const affected = [...status.missingLibrariesByEngine.keys()].join(", ");
        return boundaryFailure(browserSetupFailure("browser-install-failed", `Playwright could not install missing OS dependencies for ${affected}`));
      }
      installedDependencies = true;
      status = await inspectManagedBrowsersForInstall(options.signal);
    }
    if (!status.ready) {
      const reasons = status.engines.filter(({ status }) => status !== "ready")
        .map((engine) => describeUnavailableEngine(engine, canInstallDependencies ? undefined : status.missingLibrariesByEngine.get(engine.engine)));
      return boundaryFailure(browserSetupFailure("browser-install-failed", reasons.join("; ")));
    }
    return boundarySuccess({
      kind: options.force ? "repaired" : alreadyPresent && !installedDependencies ? "already-present" : "installed",
    });
  } catch (error) {
    if (isAbortError(error) || (signalAborted(options.signal) && error === options.signal?.reason)) {
      return boundaryFailure(interruptFailure());
    }
    throw error;
  }
}
