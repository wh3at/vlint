import { withEnvironments } from "../fixtures/environments";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, test } from "bun:test";
import vlintPackage from "../../package.json";
import type { RunResult } from "../../src/contracts/result";
import {
  isLocalViolation,
  isTabLabelSingleLineViolation,
  isTableHeaderSingleLineViolation,
} from "../../src/contracts/evaluation";
import { startFixtureServer } from "../fixtures/app/server";
import { startAcceptanceServer, type AcceptanceServer } from "./server";
import type { FixtureServer } from "../fixtures/app/server";

/**
 * Compiled-binary acceptance coverage (U6). Every scenario drives the REAL
 * production target at dist/vlint-linux-x64 — no runCli injection, no adapter
 * stubs — against a pinned Playwright Chromium and deterministic loopback
 * fixture pages. Resources are closed in finally/afterEach; no wall-clock
 * sleeps are used (the only real timers live inside the binary under test).
 */

const binary = join(import.meta.dir, "../../dist/vlint-linux-x64");
if (!existsSync(binary)) throw new Error("Compiled vlint binary is missing. Run bun run build:linux-x64 before test:acceptance.");
const pluginFixtureRoot = join(import.meta.dir, "../fixtures/plugins");
const CAT = "/bin/cat";
/** Per-test ceiling for browser-launching checks (launch + navigate + evaluate + close). */
const CHECK_TIMEOUT = 60_000;

const TEST_DEVICE = {
  name: "desktop",
  viewport: { width: 1280, height: 720 },
  screen: { width: 1280, height: 720 },
  deviceScaleFactor: 1,
  isMobile: false,
  hasTouch: false,
} as const;


const MACBOOK_DEVICE = {
  name: "macbook-air-13-m5",
  viewport: { width: 1470, height: 956 },
  screen: { width: 1470, height: 956 },
  deviceScaleFactor: 2,
  isMobile: false,
  hasTouch: false,
} as const;

const IPHONE_DEVICE = {
  name: "iphone-17",
  viewport: { width: 402, height: 681 },
  screen: { width: 402, height: 874 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
} as const;

const STANDARD_DEVICES = [MACBOOK_DEVICE, IPHONE_DEVICE] as const;

const temporaryDirectories: string[] = [];

interface ProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function execBinary(args: readonly string[], cwd: string, timeout = 0): Promise<ProcessResult> {
  const proc = Bun.spawn([binary, ...args], { cwd, stdout: "pipe", stderr: "pipe", timeout });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

async function readReport(stdout: string): Promise<RunResult> {
  const summary = JSON.parse(stdout);
  expect(summary.cases).toBeUndefined();
  expect(summary.execution).toBeUndefined();
  const report = JSON.parse(await readFile(summary.reportPath, "utf8")) as RunResult;
  expect(report.status).toBe(summary.status);
  expect(report.summary).toEqual(summary.summary);
  return report;
}

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vlint-accept-"));
  temporaryDirectories.push(dir);
  return dir;
}

async function writeConfig(directory: string, value: unknown): Promise<void> {
  const content = typeof value === "string"
    ? value
    : JSON.stringify(withEnvironments({ devices: [TEST_DEVICE], ...(value as Record<string, unknown>) }));
  await writeFile(join(directory, "vlint.config.json"), content);
}

async function readConfigFile(directory: string): Promise<Record<string, unknown>> {
  const content = await readFile(join(directory, "vlint.config.json"), "utf8");
  return JSON.parse(content) as Record<string, unknown>;
}

function deviceFor(result: RunResult, index: number) {
  return result.execution.devices.find((device) => device.name === result.cases[index]?.device.name)!;
}

function firstFailure(result: RunResult): RunResult["failures"][number] | undefined {
  return result.failures[0]
    ?? result.cases.find((item) => item.failures.length > 0)?.failures[0]
    ?? result.cases.flatMap((item) => item.rules).find((item) => item.failure !== null)?.failure
    ?? result.ruleFinalizations.find((item) => item.failure !== null)?.failure
    ?? undefined;
}

describe("compiled vlint binary acceptance", () => {
    let acceptance: AcceptanceServer;
    let fixture: FixtureServer;

    beforeAll(() => {
      acceptance = startAcceptanceServer();
      fixture = startFixtureServer();
    });

    beforeEach(() => {
      acceptance.setSettingsWrapped(true);
    });

    afterAll(async () => {
      await acceptance.close().catch(() => undefined);
      await fixture.close().catch(() => undefined);
    });

    afterEach(async () => {
      await Promise.all(
        temporaryDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
      );
    });

    // ------------------------------------------------------------------ version

    test("--version prints tool version on stdout, exits 0, empty stderr", async () => {
      const cwd = await tempDir();
      const result = await execBinary(["--version"], cwd);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toBe(`vlint ${vlintPackage.version}\n`);
      expect(result.stderr).toBe("");
    });

    // ----------------------------------------------------- clean Static (exit 0)

    test("clean Static run completes with exit 0 and valid JSON schema", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        provider: { type: "static", targets: [{ name: "clean", url: `${acceptance.url}/clean` }] },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout.endsWith("\n")).toBe(true);
      expect(result.stdout.split("\n")).toHaveLength(2);

      const parsed = await readReport(result.stdout);
      expect(parsed.status).toBe("clean");
      expect(parsed.tool).toEqual({ name: "vlint", version: vlintPackage.version });
      expect(parsed.execution.host).toMatchObject({ platform: "linux", architecture: "x64" });
      expect(typeof parsed.execution.engines[0]?.obtainedVersion).toBe("string");
      expect(parsed.execution.engines[0]!.obtainedVersion!.length).toBeGreaterThan(0);
      expect(parsed.summary.cases).toMatchObject({ resolved: 1, complete: 1, failed: 0, notExecuted: 0 });
      expect(parsed.summary.violations).toBe(0);
      expect(parsed.summary.elementsInspected).toBe(2);
      expect(parsed.cases[0]).toMatchObject({ target: { name: "clean" }, status: "complete" });
      expect(parsed.cases[0]!.rules[0]).toMatchObject({ status: "clean", elementsInspected: 2 });
      expect(parsed.cases[0]!.rules[0]!.violations).toHaveLength(0);
      expect(parsed.ruleFinalizations[0]).toMatchObject({ status: "passed", elementsInspected: 2 });
      expect(firstFailure(parsed)).toBeUndefined();
    }, CHECK_TIMEOUT);

    // ----------------------------------------- wrapped-tabs violations (exit 1)

    test("wrapped-tabs violations exit 1 with schema/context/locator fields", async () => {
      const cwd = await tempDir();
      const targetUrl = `${acceptance.url}/settings`;
      await writeConfig(cwd, {
        provider: { type: "static", targets: [{ name: "settings", url: targetUrl }] },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(1);
      expect(result.stderr).toBe("");

      const parsed = await readReport(result.stdout);
      expect(parsed.status).toBe("violations");
      expect(parsed.summary.violations).toBe(1);
      expect(parsed.summary.elementsInspected).toBe(1);

      const auditCase = parsed.cases[0]!;
      expect(auditCase.target.name).toBe("settings");
      expect(auditCase.target.url).toBe(targetUrl);
      expect(deviceFor(parsed, 0).viewport).toEqual({ width: 1280, height: 720 });
      expect(deviceFor(parsed, 0).deviceScaleFactor).toBe(1);
      expect(auditCase.status).toBe("complete");

      const rule = auditCase.rules[0]!;
      expect(rule.name).toBe("tab-label-single-line");
      expect(rule.status).toBe("violations");
      expect(rule.elementsInspected).toBe(1);

      const violation = rule.violations[0]!;
      if (!isTabLabelSingleLineViolation(violation)) throw new Error("expected tab-label violation");
      expect(violation.text).toBe("Account Settings");
      expect(violation.lineCount).toBe(2);
      expect(violation.locator).toBe('[data-testid="settings"]');
      expect(violation.geometry.x).toBeTypeOf("number");
      expect(violation.geometry.y).toBeTypeOf("number");
      expect(violation.geometry.width).toBeGreaterThan(0);
      expect(violation.geometry.height).toBeGreaterThan(0);
    }, CHECK_TIMEOUT);

    // -------------- mixed violation + navigation failure: collect-all (exit 2)

    test("mixed violation and navigation failure exits 2 incomplete, collects all cases", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        provider: {
          type: "static",
          targets: [
            { name: "violations", url: `${acceptance.url}/settings` },
            { name: "broken", url: `${fixture.url}/status?code=500` },
            { name: "pending", url: `${acceptance.url}/clean` },
          ],
        },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(2);
      expect(result.stderr).toBe("");

      const parsed = await readReport(result.stdout);
      expect(parsed.status).toBe("incomplete");

      // Collect-all: prior violations survive alongside the failing target.
      expect(parsed.summary.violations).toBeGreaterThanOrEqual(1);
      expect(parsed.cases[0]!.status).toBe("complete");
      expect(parsed.cases[0]!.rules[0]!.violations.length).toBeGreaterThanOrEqual(1);

      // Failing target.
      expect(parsed.cases[1]!.status).toBe("failed");

      // Remaining target completes despite the individual navigation failure.
      expect(parsed.cases[2]!.status).toBe("complete");
      expect(parsed.cases[2]!.rules[0]!.status).toBe("clean");

      // Authoritative failure points at the navigation target.
      expect(firstFailure(parsed)).toMatchObject({
        stage: "navigation",
        code: "navigation-http-status",
        target: "broken",
      });

      // Finalizations not evaluated because at least one case failed.
      for (const fin of parsed.ruleFinalizations) {
        expect(fin.status).toBe("not-executed");
      }
    }, CHECK_TIMEOUT);

    // ------------------------- authenticated state: valid and invalid (R42-R45)

    test("valid authenticated browser state reaches clean tabs behind auth gate (exit 0)", async () => {
      const cwd = await tempDir();
      const statePath = join(cwd, "state.json");
      // Generated in a temp file — never persisted in shared fixtures.
      await writeFile(statePath, JSON.stringify({
        cookies: [{
          name: "session",
          value: "authenticated",
          domain: "127.0.0.1",
          path: "/",
          expires: -1,
          httpOnly: false,
          secure: false,
          sameSite: "Lax",
        }],
        origins: [],
      }));
      await writeConfig(cwd, {
        provider: {
          type: "static",
          targets: [{ name: "secure", url: `${acceptance.url}/secure`, browserState: statePath }],
        },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toBe("");

      const parsed = await readReport(result.stdout);
      expect(parsed.status).toBe("clean");
      expect(parsed.summary.elementsInspected).toBe(2);
      expect(parsed.cases[0]!.status).toBe("complete");
      expect(firstFailure(parsed)).toBeUndefined();
    }, CHECK_TIMEOUT);

    test("invalid browser state fails at authentication stage (exit 2)", async () => {
      const cwd = await tempDir();
      const statePath = join(cwd, "bad-state.json");
      await writeFile(statePath, JSON.stringify({ cookies: "not-an-array", origins: 42 }));
      await writeConfig(cwd, {
        provider: {
          type: "static",
          targets: [{ name: "secure", url: `${acceptance.url}/secure`, browserState: statePath }],
        },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(2);

      const parsed = await readReport(result.stdout);
      expect(firstFailure(parsed)).toMatchObject({ stage: "authentication", code: "state-invalid", target: "secure" });
      expect(parsed.cases[0]!.status).toBe("failed");
    }, CHECK_TIMEOUT);

    // ----------------------------------- typed execution failures (navigation/font/ready)

    test("navigation HTTP failure classifies navigation-http-status (exit 2)", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        provider: { type: "static", targets: [{ name: "http500", url: `${fixture.url}/status?code=500` }] },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(2);
      const parsed = await readReport(result.stdout);
      expect(firstFailure(parsed)).toMatchObject({ stage: "navigation", code: "navigation-http-status", target: "http500" });
    }, CHECK_TIMEOUT);

    test("web-font load failure classifies font-load-failed (exit 2)", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        provider: { type: "static", targets: [{ name: "font", url: `${fixture.url}/font-error.html` }] },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(2);
      const parsed = await readReport(result.stdout);
      expect(firstFailure(parsed)).toMatchObject({ stage: "web-font", code: "font-load-failed", target: "font" });
      const fonts = [{ family: "BrokenFont", weight: "normal" }];
      expect(firstFailure(parsed)?.failedFonts).toEqual(fonts);
      expect(JSON.parse(result.stdout).diagnostics[0].failures[0].failedFonts).toEqual(fonts);
    }, CHECK_TIMEOUT);

    test("JSON and report retain distinct font wait and boundary exceptions", async () => {
      const cwd = await tempDir();
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(`
        <main id="ready"></main>
        <script>
          let reads = 0;
          document.fonts.forEach = () => {
            if (location.pathname !== "/") throw new Error("initial " + location.pathname);
            if (++reads === 2) throw new Error("wait failed at /private/test/wait.js");
            if (reads === 3) throw new Error("boundary failed at /private/test/boundary.js");
          };
        </script>`, { headers: { "content-type": "text/html" } }) });
      try {
        await writeConfig(cwd, {
          provider: { type: "static", targets: [
            { name: "page", url: server.url.href, readyCondition: { selector: "#ready", state: "attached" } },
            { name: "first", url: new URL("/first", server.url).href },
            { name: "second", url: new URL("/second", server.url).href },
          ] },
          rules: [{ name: "tabs", type: "tab-label-single-line" }],
        });
        const result = await execBinary(["check", "--format", "json"], cwd);
        expect(result.exitCode, result.stderr).toBe(2);
        expect(result.stderr).toBe("");
        const report = await readReport(result.stdout);
        expect(report.summary.executionFailures).toBe(3);
        const { diagnostics } = JSON.parse(result.stdout);
        for (const cases of [diagnostics, report.cases]) {
          const failure = cases[0].rules[0].failure;
          expect(failure.code).toBe("ready-lost");
          expect(failure.message).toContain("ready state could not be verified");
          expect(failure.causeMessage).toContain("boundary failed");
          expect(failure.relatedFailure.code).toBe("font-load-failed");
          expect(failure.relatedFailure.causeMessage).toContain("wait failed");
          for (const [index, name] of ["first", "second"].entries()) {
            const initial = cases[index + 1].failures[0];
            expect(initial.code).toBe("font-load-failed");
            expect(initial.message).toBe("web font readiness check failed");
            expect(initial.causeMessage).toContain(`initial /${name}`);
          }
        }
        expect(result.stdout).not.toContain("/private/test/");
        const failure = report.cases[0]?.rules[0]?.failure;
        expect(failure?.causeMessage).toContain("/private/test/boundary.js");
        expect(failure?.relatedFailure?.causeMessage).toContain("/private/test/wait.js");
      } finally {
        server.stop(true);
      }
    }, CHECK_TIMEOUT);

    test("invalid ready selector classifies ready-invalid-selector (exit 2)", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        provider: {
          type: "static",
          targets: [{
            name: "ready",
            url: `${fixture.url}/index.html`,
            readyCondition: { selector: ":::invalid", state: "attached" },
          }],
        },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(2);
      const parsed = await readReport(result.stdout);
      expect(firstFailure(parsed)).toMatchObject({ stage: "ready-condition", code: "ready-invalid-selector", target: "ready" });
    }, CHECK_TIMEOUT);

    // --------------- ad hoc URL bypasses a deliberately failing provider (R21)

    test("ad hoc --url bypasses failing command provider and applies config defaults/global rules", async () => {
      const cwd = await tempDir();
      // Deliberately failing provider: cat of a non-existent path exits nonzero.
      await writeConfig(cwd, {
        provider: { type: "command", executable: CAT, args: [join(cwd, "missing.json")] },
        devices: [{ ...TEST_DEVICE, viewport: { width: 800, height: 600 }, screen: { width: 800, height: 600 } }],
        rules: [{ name: "custom-tabs", type: "tab-label-single-line" }],
      });
      const adhocUrl = `${acceptance.url}/clean`;
      const result = await execBinary(["check", "--url", adhocUrl, "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toBe("");

      const parsed = await readReport(result.stdout);
      expect(parsed.status).toBe("clean");
      expect(firstFailure(parsed)).toBeUndefined();
      // Ad hoc target name and exact URL.
      expect(parsed.cases[0]!.target.name).toBe("adhoc");
      expect(parsed.cases[0]!.target.url).toBe(adhocUrl);
      // Config device applied.
      expect(deviceFor(parsed, 0).viewport).toEqual({ width: 800, height: 600 });
      // Global rule from config applied.
      expect(parsed.cases[0]!.rules[0]!.name).toBe("custom-tabs");
      expect(parsed.cases[0]!.rules[0]!.status).toBe("clean");
    }, CHECK_TIMEOUT);

    // ------------------------- Command Provider parity and failure (R17-R20)

    test("Command Provider returns same verdict as Static for identical targets", async () => {
      const targetUrl = `${acceptance.url}/clean`;

      const staticCwd = await tempDir();
      await writeConfig(staticCwd, {
        provider: { type: "static", targets: [{ name: "cmd-parity", url: targetUrl }] },
      });
      const staticResult = await execBinary(["check", "--format", "json"], staticCwd);

      const cmdCwd = await tempDir();
      const targetsFile = join(cmdCwd, "targets.json");
      await writeFile(targetsFile, JSON.stringify({ targets: [{ name: "cmd-parity", url: targetUrl }] }));
      await writeConfig(cmdCwd, {
        provider: { type: "command", executable: CAT, args: [targetsFile] },
      });
      const cmdResult = await execBinary(["check", "--format", "json"], cmdCwd);

      expect(cmdResult.exitCode).toBe(staticResult.exitCode);
      const cmdParsed = await readReport(cmdResult.stdout);
      const staticParsed = await readReport(staticResult.stdout);
      expect(cmdParsed.status).toBe(staticParsed.status);
      expect(cmdParsed.summary.violations).toBe(staticParsed.summary.violations);
      expect(cmdParsed.summary.elementsInspected).toBe(staticParsed.summary.elementsInspected);
      expect(cmdParsed.cases[0]!.target.name).toBe("cmd-parity");
      expect(cmdParsed.cases[0]!.rules[0]!.status).toBe("clean");
    }, CHECK_TIMEOUT);

    test("a clean check exits before the command provider deadline", async () => {
      const cwd = await tempDir();
      const targetsFile = join(cwd, "targets.json");
      await writeFile(targetsFile, JSON.stringify({ targets: [{ name: "page", url: `${acceptance.url}/clean` }] }));
      await writeConfig(cwd, {
        rules: [{ name: "page-horizontal-overflow", type: "page-horizontal-overflow" }],
        provider: { type: "command", executable: CAT, args: [targetsFile], timeoutMs: 10_000 },
      });

      const result = await execBinary(["check", "--format", "json"], cwd, 8_000);
      expect(JSON.parse(result.stdout).status).toBe("clean");
      expect(result.exitCode).toBe(0);
    }, CHECK_TIMEOUT);

    test("Command Provider accepts same-URL history replacement during readiness", async () => {
      const cwd = await tempDir();
      const url = `${acceptance.url}/same-url-history`;
      const before = acceptance.sameUrlHistoryRequests();
      const targetsFile = join(cwd, "targets.json");
      await writeFile(targetsFile, JSON.stringify({ targets: [{ name: "hydration", url, readyCondition: { selector: "#ready" } }] }));
      await writeConfig(cwd, { provider: { type: "command", executable: CAT, args: [targetsFile] } });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(0);
      const parsed = await readReport(result.stdout);
      expect(parsed.status).toBe("clean");
      expect(parsed.cases[0]).toMatchObject({ target: { name: "hydration", url }, status: "complete" });
      expect(parsed.cases[0]!.rules[0]!.status).toBe("clean");
      expect(acceptance.sameUrlHistoryRequests() - before).toBe(1);
    }, CHECK_TIMEOUT);

    test("Command Provider nonzero exit classifies provider-exit-nonzero (exit 2)", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        provider: { type: "command", executable: CAT, args: [join(cwd, "nonexistent")] },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(2);
      const parsed = await readReport(result.stdout);
      expect(firstFailure(parsed)).toMatchObject({ stage: "provider", code: "provider-exit-nonzero" });
    }, CHECK_TIMEOUT);

    test("Command Provider invalid JSON classifies provider-output-invalid (exit 2)", async () => {
      const cwd = await tempDir();
      const badFile = join(cwd, "bad.json");
      await writeFile(badFile, "definitely not json");
      await writeConfig(cwd, {
        provider: { type: "command", executable: CAT, args: [badFile] },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(2);
      const parsed = await readReport(result.stdout);
      expect(firstFailure(parsed)).toMatchObject({ stage: "provider", code: "provider-output-invalid" });
    }, CHECK_TIMEOUT);

    test("terminal and JSON show raw URLs while escaping controls", async () => {
      const cwd = await tempDir();
      const secret = "S3CR3T-VALUE-9k2";
      const controlName = "t\u0001ab\u202e";
      const secretUrl = `${acceptance.url}/clean?token=${secret}#section`;
      await writeConfig(cwd, {
        provider: { type: "static", targets: [{ name: controlName, url: secretUrl }] },
      });

      const termResult = await execBinary(["check", "--format", "terminal"], cwd);
      expect(termResult.exitCode, termResult.stderr).toBe(0);
      expect(termResult.stderr).toBe("");

      expect(termResult.stdout).not.toContain(secretUrl);
      expect(termResult.stdout).toContain("reportPath:");
      expect(termResult.stdout).not.toContain("\u0001");
      expect(termResult.stdout).not.toContain("\u202e");

      const jsonResult = await execBinary(["check", "--format", "json"], cwd);
      expect(jsonResult.exitCode, jsonResult.stderr).toBe(0);
      const parsed = await readReport(jsonResult.stdout);
      expect(parsed.cases[0]!.target.url).toBe(secretUrl);
      expect(parsed.cases[0]!.actualUrl).toBe(secretUrl);
      expect(parsed.cases[0]!.target.name).toBe(controlName);
    }, CHECK_TIMEOUT);

    // --------------------------------------- deterministic repeated JSON (R51, KTD11)

    test("repeated identical checks preserve complete evidence in distinct reports", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        provider: { type: "static", targets: [{ name: "det", url: `${acceptance.url}/settings` }] },
      });
      const first = await execBinary(["check", "--format", "json"], cwd);
      const second = await execBinary(["check", "--format", "json"], cwd);
      expect(first.exitCode).toBe(1);
      expect(second.exitCode).toBe(1);
      expect(JSON.parse(first.stdout).reportPath).not.toBe(JSON.parse(second.stdout).reportPath);
      expect(await readReport(first.stdout)).toEqual(await readReport(second.stdout));
    }, CHECK_TIMEOUT);

    // ---------------------- concurrent check processes with no vlint lock (R47)

    test("two concurrent check processes both complete without interference", async () => {
      const cwdA = await tempDir();
      const cwdB = await tempDir();
      await writeConfig(cwdA, {
        provider: { type: "static", targets: [{ name: "conc-a", url: `${acceptance.url}/clean` }] },
      });
      await writeConfig(cwdB, {
        provider: { type: "static", targets: [{ name: "conc-b", url: `${acceptance.url}/clean` }] },
      });
      const [a, b] = await Promise.all([
        execBinary(["check", "--format", "json"], cwdA),
        execBinary(["check", "--format", "json"], cwdB),
      ]);
      expect(a.exitCode, a.stderr).toBe(0);
      expect(b.exitCode, b.stderr).toBe(0);
      expect(a.stderr).toBe("");
      expect(b.stderr).toBe("");
      const pa = await readReport(a.stdout);
      const pb = await readReport(b.stdout);
      expect(pa.status).toBe("clean");
      expect(pb.status).toBe("clean");
      expect(pa.cases[0]!.target.name).toBe("conc-a");
      expect(pb.cases[0]!.target.name).toBe("conc-b");
    }, CHECK_TIMEOUT);

    // --------------------- agent fix-and-rerun: exit 1 then corrected exit 0

    test("agent fix-and-rerun: wrapped page exit 1, corrected page exit 0", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        provider: { type: "static", targets: [{ name: "fix", url: `${acceptance.url}/settings` }] },
      });

      // Before fix: tab wraps → violation.
      acceptance.setSettingsWrapped(true);
      const before = await execBinary(["check", "--format", "json"], cwd);
      expect(before.exitCode, before.stderr).toBe(1);
      const beforeParsed = await readReport(before.stdout);
      expect(beforeParsed.status).toBe("violations");
      expect(beforeParsed.summary.violations).toBe(1);

      // Agent widens the tab → no wrap.
      acceptance.setSettingsWrapped(false);
      const after = await execBinary(["check", "--format", "json"], cwd);
      expect(after.exitCode, after.stderr).toBe(0);
      const afterParsed = await readReport(after.stdout);
      expect(afterParsed.status).toBe("clean");
      expect(afterParsed.summary.violations).toBe(0);
    }, CHECK_TIMEOUT);


    // -------------------------------------------------- AE1: new initialization

    test("AE1 explicit init generates selected desktop and phone profiles without a provider", async () => {
      const cwd = await tempDir();
      const result = await execBinary(["init", "--environment", "windows:chromium", "--environment", "iphone:webkit"], cwd);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toBe("vlint init: created vlint.config.json\n");
      expect(result.stderr).toBe("");

      const config = await readConfigFile(cwd);
      expect(config).not.toHaveProperty("provider");

      const devices = config.devices as readonly Record<string, unknown>[];
      expect(devices).toHaveLength(2);

      expect(devices[0]).toMatchObject({
        name: "windows-chromium",
        viewport: { width: 1280, height: 720 },
        screen: { width: 1920, height: 1080 },
        deviceScaleFactor: 1,
        isMobile: false,
        hasTouch: false,
      });
      expect(devices[0]).not.toHaveProperty("userAgent");

      // iPhone 17: exact profile from Playwright 1.61.1 registry.
      expect(devices[1]).toMatchObject({
        name: "iphone-webkit",
        viewport: { width: 402, height: 681 },
        screen: { width: 402, height: 874 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      });
      expect(devices[1]).not.toHaveProperty("userAgent");

      // Standard rules pinned into the config.
      const rules = config.rules as readonly Record<string, unknown>[];
      expect(rules).toEqual([
        { name: "tab-label-single-line", type: "tab-label-single-line" },
        { name: "page-horizontal-overflow", type: "page-horizontal-overflow" },
        { name: "table-header-single-line", type: "table-header-single-line" },
        { name: "table-cell-text-overlap", type: "table-cell-text-overlap" },
        { name: "svg-text-clipping", type: "svg-text-clipping" },
      ]);
    });

    // ------------------------------------------- AE2: existing config protected

    test("AE2 init refuses to overwrite an existing config and preserves bytes", async () => {
      const cwd = await tempDir();
      const original = JSON.stringify({
        devices: [MACBOOK_DEVICE],
        rules: [{ name: "custom", type: "tab-label-single-line" }],
      });
      await writeFile(join(cwd, "vlint.config.json"), original);

      const result = await execBinary(["init", "--environment", "windows:chromium"], cwd);
      expect(result.exitCode, result.stderr).toBe(2);
      expect(result.stderr).toContain("config-already-exists");
      expect(result.stdout).toBe("");

      // File bytes are unchanged.
      const after = await readFile(join(cwd, "vlint.config.json"), "utf8");
      expect(after).toBe(original);
    });

    // --------------------- AE3: init → check --url audits both devices (exit 0)

    test("AE3 selected init then check --url audits the same URL in both environments", async () => {
      const cwd = await tempDir();
      await execBinary(["init", "--environment", "windows:chromium", "--environment", "iphone:webkit"], cwd);

      const targetUrl = `${acceptance.url}/clean`;
      const result = await execBinary(["check", "--url", targetUrl, "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toBe("");

      const parsed = await readReport(result.stdout);
      expect(parsed.status).toBe("clean");
      expect(parsed.summary.cases).toMatchObject({ resolved: 2, complete: 2, failed: 0, notExecuted: 0 });
      expect(parsed.summary.targets.resolved).toBe(1);

      expect(parsed.cases).toHaveLength(2);
      expect(parsed.cases[0]!.target).toEqual({ name: "adhoc", url: targetUrl });
      expect(parsed.cases[0]!.device.name).toBe("windows-chromium");
      expect(deviceFor(parsed, 0).viewport).toEqual({ width: 1280, height: 720 });
      expect(deviceFor(parsed, 0).deviceScaleFactor).toBe(1);
      expect(parsed.cases[1]!.target).toEqual({ name: "adhoc", url: targetUrl });
      expect(parsed.cases[1]!.device.name).toBe("iphone-webkit");
      expect(deviceFor(parsed, 1).viewport).toEqual({ width: 402, height: 681 });
      expect(deviceFor(parsed, 1).isMobile).toBe(true);
      expect(parsed.execution.environments[0]!.userAgent).toContain("Windows");
      expect(firstFailure(parsed)).toBeUndefined();
    }, CHECK_TIMEOUT);

    // ------------------- AE4: device-only no --url fails targets-empty (exit 2)

    test("AE4 device-only config without --url fails targets-empty before browser launch", async () => {
      const cwd = await tempDir();
      await execBinary(["init", "--environment", "windows:chromium"], cwd);

      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(2);

      const parsed = await readReport(result.stdout);
      expect(parsed.status).toBe("incomplete");
      expect(parsed.summary.cases).toMatchObject({ resolved: 0, complete: 0, failed: 0, notExecuted: 0 });
      expect(firstFailure(parsed)).toMatchObject({ stage: "config", code: "targets-empty" });
    });

    // -------- AE5: 2 targets × 2 devices → 4 ordered cases with device viewports

    test("AE5 two targets and two devices produce four ordered cases with device-specific viewports", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        devices: STANDARD_DEVICES,
        provider: {
          type: "static",
          targets: [
            { name: "alpha", url: `${acceptance.url}/clean` },
            { name: "beta", url: `${acceptance.url}/clean` },
          ],
        },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(0);

      const parsed = await readReport(result.stdout);
      expect(parsed.summary.targets.resolved).toBe(2);
      expect(parsed.summary.cases).toMatchObject({ resolved: 4, complete: 4, failed: 0, notExecuted: 0 });
      expect(parsed.cases).toHaveLength(4);

      // Target-major / device-minor order, regardless of completion timing.
      const expected = [
        { target: "alpha", device: "macbook-air-13-m5" },
        { target: "alpha", device: "iphone-17" },
        { target: "beta", device: "macbook-air-13-m5" },
        { target: "beta", device: "iphone-17" },
      ];
      for (let i = 0; i < 4; i += 1) {
        expect(parsed.cases[i]!.target.name).toBe(expected[i]!.target);
        expect(parsed.cases[i]!.device.name).toBe(expected[i]!.device);
      }

      // Device-specific viewport confirmed for each case.
      expect(deviceFor(parsed, 0).viewport).toEqual({ width: 1470, height: 956 });
      expect(deviceFor(parsed, 1).viewport).toEqual({ width: 402, height: 681 });
      expect(deviceFor(parsed, 2).viewport).toEqual({ width: 1470, height: 956 });
      expect(deviceFor(parsed, 3).viewport).toEqual({ width: 402, height: 681 });
    }, CHECK_TIMEOUT);

    // -------- AE6: one navigation failure, remaining multi-device cases complete

    test("AE6 navigation failure on one target still completes remaining target×device cases", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        devices: STANDARD_DEVICES,
        provider: {
          type: "static",
          targets: [
            { name: "good-a", url: `${acceptance.url}/clean` },
            { name: "broken", url: `${fixture.url}/status?code=500` },
            { name: "good-b", url: `${acceptance.url}/clean` },
          ],
        },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(2);

      const parsed = await readReport(result.stdout);
      expect(parsed.status).toBe("incomplete");
      expect(parsed.summary.cases).toMatchObject({ resolved: 6, complete: 4, failed: 2, notExecuted: 0 });

      // Ordered: good-a×mac, good-a×iphone, broken×mac, broken×iphone, good-b×mac, good-b×iphone.
      expect(parsed.cases[0]!.target.name).toBe("good-a");
      expect(parsed.cases[0]!.device.name).toBe("macbook-air-13-m5");
      expect(parsed.cases[0]!.status).toBe("complete");

      expect(parsed.cases[1]!.target.name).toBe("good-a");
      expect(parsed.cases[1]!.device.name).toBe("iphone-17");
      expect(parsed.cases[1]!.status).toBe("complete");

      // The broken target fails on both devices, but other cases still ran.
      expect(parsed.cases[2]!.target.name).toBe("broken");
      expect(parsed.cases[2]!.status).toBe("failed");
      expect(parsed.cases[3]!.target.name).toBe("broken");
      expect(parsed.cases[3]!.status).toBe("failed");

      expect(parsed.cases[4]!.target.name).toBe("good-b");
      expect(parsed.cases[4]!.device.name).toBe("macbook-air-13-m5");
      expect(parsed.cases[4]!.status).toBe("complete");
      expect(parsed.cases[5]!.target.name).toBe("good-b");
      expect(parsed.cases[5]!.device.name).toBe("iphone-17");
      expect(parsed.cases[5]!.status).toBe("complete");

      expect(firstFailure(parsed)).toMatchObject({
        stage: "navigation",
        code: "navigation-http-status",
        target: "broken",
      });
    }, CHECK_TIMEOUT);

    // ------------------------------------- AE7: single-device config → 1 case

    test("AE7 editing devices to one produces exactly one case per target", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        devices: [IPHONE_DEVICE],
        provider: {
          type: "static",
          targets: [
            { name: "only", url: `${acceptance.url}/clean` },
          ],
        },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(0);

      const parsed = await readReport(result.stdout);
      expect(parsed.summary.targets.resolved).toBe(1);
      expect(parsed.summary.cases.resolved).toBe(1);
      expect(parsed.cases).toHaveLength(1);
      expect(parsed.cases[0]!.device.name).toBe("iphone-17");
      expect(deviceFor(parsed, 0).viewport).toEqual({ width: 402, height: 681 });
    }, CHECK_TIMEOUT);

    // ----------------------- AE8: no config file → check rejected pre-browser

    test("AE8 missing config rejects check with or without --url before browser launch", async () => {
      const cwd = await tempDir();

      // With --url: still requires a config (R8, no implicit fallback).
      const withUrl = await execBinary(["check", "--url", `${acceptance.url}/clean`, "--format", "json"], cwd);
      expect(withUrl.exitCode, withUrl.stderr).toBe(2);
      const withUrlParsed = await readReport(withUrl.stdout);
      expect(firstFailure(withUrlParsed)).toMatchObject({ stage: "config", code: "config-not-found" });

      // Without --url: same config-not-found (no browser launched in either path).
      const noUrl = await execBinary(["check", "--format", "json"], cwd);
      expect(noUrl.exitCode, noUrl.stderr).toBe(2);
      const noUrlParsed = await readReport(noUrl.stdout);
      expect(firstFailure(noUrlParsed)).toMatchObject({ stage: "config", code: "config-not-found" });
    });

    // ---- mobile-only regression: desktop clean, iPhone violation (real browser)

    test("mobile-only regression: MacBook clean, iPhone detects wrapped label that desktop misses", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        devices: STANDARD_DEVICES,
        provider: {
          type: "static",
          targets: [{ name: "responsive", url: `${acceptance.url}/mobile-only` }],
        },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(1);

      const parsed = await readReport(result.stdout);
      expect(parsed.status).toBe("violations");
      expect(parsed.cases).toHaveLength(2);

      // MacBook case: the wide label fits on one line → clean.
      const macbook = parsed.cases[0]!;
      expect(macbook.device.name).toBe("macbook-air-13-m5");
      expect(deviceFor(parsed, 0).viewport).toEqual({ width: 1470, height: 956 });
      expect(macbook.status).toBe("complete");
      expect(macbook.rules[0]!.status).toBe("clean");
      expect(macbook.rules[0]!.violations).toHaveLength(0);

      // iPhone case: same label wraps at 402px → violation detected.
      const iphone = parsed.cases[1]!;
      expect(iphone.device.name).toBe("iphone-17");
      expect(deviceFor(parsed, 1).viewport).toEqual({ width: 402, height: 681 });
      expect(iphone.status).toBe("complete");
      expect(iphone.rules[0]!.status).toBe("violations");
      expect(iphone.rules[0]!.violations.length).toBeGreaterThanOrEqual(1);
      const mobileViolation = iphone.rules[0]!.violations[0]!;
      if (!isTabLabelSingleLineViolation(mobileViolation)) throw new Error("expected tab-label violation");
      expect(mobileViolation.lineCount).toBeGreaterThanOrEqual(2);
    }, CHECK_TIMEOUT);

    test("table header wraps only on iPhone and publishes the same evidence", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        devices: STANDARD_DEVICES,
        rules: [{
          name: "tab-label-single-line",
          type: "tab-label-single-line",
        }],
        provider: {
          type: "static",
          targets: [{ name: "responsive-table", url: `${fixture.url}/table-headers.html` }],
        },
      });
      const jsonResult = await execBinary(["check", "--format", "json"], cwd);
      expect(jsonResult.exitCode, jsonResult.stderr).toBe(1);
      const parsed = await readReport(jsonResult.stdout);
      const desktop = parsed.cases[0]?.rules.find((rule) => rule.type === "table-header-single-line");
      const iphone = parsed.cases[1]?.rules.find((rule) => rule.type === "table-header-single-line");
      expect(desktop).toMatchObject({ status: "clean", elementsInspected: 2, violations: [] });
      expect(iphone?.status).toBe("violations");
      expect(iphone?.elementsInspected).toBe(2);
      const violation = iphone?.violations[0];
      if (violation === undefined || !isTableHeaderSingleLineViolation(violation)) {
        throw new Error("expected table-header violation");
      }
      expect(violation).toMatchObject({
        candidateSource: "native",
        text: "Review score",
        lineCount: 2,
        lineTopTolerancePx: 1,
        locator: "#responsive-header",
      });
      expect(violation.lineTops).toHaveLength(2);

      const terminalResult = await execBinary(["check", "--format", "terminal"], cwd);
      expect(terminalResult.exitCode, terminalResult.stderr).toBe(1);
      expect(terminalResult.stdout).toContain(
        `lines=${violation.lineCount} tops=${violation.lineTops.join(",")} tolerance=${violation.lineTopTolerancePx}px source=${violation.candidateSource} locator=${violation.locator}`,
      );
    }, CHECK_TIMEOUT);

    test("compiled CLI reports responsive page overflow only on the iPhone case", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        devices: STANDARD_DEVICES,
        provider: {
          type: "static",
          targets: [{ name: "responsive-overflow", url: `${acceptance.url}/responsive-overflow` }],
        },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(1);

      const parsed = await readReport(result.stdout);
      const desktopRule = parsed.cases[0]?.rules.find((rule) => rule.type === "page-horizontal-overflow");
      const mobileRule = parsed.cases[1]?.rules.find((rule) => rule.type === "page-horizontal-overflow");
      expect(desktopRule).toMatchObject({ status: "clean", elementsInspected: 0, violations: [] });
      expect(mobileRule?.status).toBe("violations");
      expect(mobileRule?.violations).toHaveLength(1);
      const violation = mobileRule?.violations[0];
      if (violation?.type !== "page-horizontal-overflow") throw new Error("expected overflow violation");
      expect(violation).toMatchObject({
        overflowPx: 298,
        locator: '[data-testid="wide-panel"]',
        geometry: { x: 0, width: 700 },
      });
      expect(Object.keys(violation)).toEqual([
        "type",
        "overflowPx",
        "geometry",
        "locator",
        "computedStyle",
      ]);
      expect(Object.keys(violation.computedStyle)).toEqual([
        "display",
        "position",
        "boxSizing",
        "width",
        "minWidth",
        "maxWidth",
        "whiteSpace",
        "overflowX",
        "flex",
        "flexBasis",
        "flexGrow",
        "flexShrink",
        "gridTemplateColumns",
        "gridAutoColumns",
      ]);
      expect(result.stdout).not.toContain('"labelsInspected"');
      expect(result.stdout).not.toContain('"matchedElements"');
      expect(result.stdout).not.toContain('"text"');
      expect(result.stdout).not.toContain('"html"');
    }, CHECK_TIMEOUT);

    // ============================================================= Local rules (U5)

    async function writeLocalSpacingConfig(
      directory: string,
      targetUrl: string,
      page: "spacing-violation" | "spacing-clean" = "spacing-violation",
    ): Promise<void> {
      const ruleFile = "duplicate-spacing-rule.ts";
      await copyFile(join(pluginFixtureRoot, ruleFile), join(directory, ruleFile));
      await writeConfig(directory, {
        devices: [TEST_DEVICE],
        rules: [{
          name: "duplicate-spacing",
          type: "local",
          path: ruleFile,
          settings: {
            shellSelector: "#app-shell",
            contentSelector: "#content",
          },
        }],
        provider: {
          type: "static",
          targets: [{
            name: "layout",
            url: `${targetUrl}/${page}`,
            ruleOverrides: {
              "tab-label-single-line": { enabled: false },
              "page-horizontal-overflow": { enabled: false },
            },
          }],
        },
      });
    }

    test("a clean check exits before the local rule loader deadline", async () => {
      const cwd = await tempDir();
      const ruleFile = "finalize-noop-rule.ts";
      await copyFile(join(pluginFixtureRoot, ruleFile), join(cwd, ruleFile));
      await writeConfig(cwd, {
        rules: [{ name: "finalize-noop", type: "local", path: ruleFile }],
      });

      const result = await execBinary(["check", "--format", "json", "--url", `${acceptance.url}/clean`], cwd, 8_000);
      expect(JSON.parse(result.stdout).status).toBe("clean");
      expect(result.exitCode).toBe(0);
    }, CHECK_TIMEOUT);

    test("local rule violation exposes actionable terminal and JSON diagnostics (AE1/AE9)", async () => {
      const cwd = await tempDir();
      await writeLocalSpacingConfig(cwd, acceptance.url);
      const jsonResult = await execBinary(["check", "--format", "json"], cwd);
      expect(jsonResult.exitCode, jsonResult.stderr).toBe(1);
      expect(jsonResult.stderr).toBe("");

      const parsed = await readReport(jsonResult.stdout);
      const localRule = parsed.cases[0]?.rules.find((rule) => rule.type === "local");
      const violation = localRule?.violations[0];
      if (!violation || !isLocalViolation(violation)) throw new Error("expected local violation");
      expect(violation.message).toContain("duplicate horizontal spacing");
      expect(violation.locator).toBe("#content");
      expect(violation.geometry.width).toBeGreaterThan(0);

      const termResult = await execBinary(["check", "--format", "terminal"], cwd);
      expect(termResult.exitCode, termResult.stderr).toBe(1);
      expect(termResult.stdout).toContain("duplicate horizontal spacing");
      expect(termResult.stdout).toContain("locator=#content");
      expect(termResult.stdout).not.toContain("shellPaddingPx");
    }, CHECK_TIMEOUT * 2);

    test("mixed built-in and local violations aggregate in declaration order with exit 1", async () => {
      const cwd = await tempDir();
      const ruleFile = "duplicate-spacing-rule.ts";
      await copyFile(join(pluginFixtureRoot, ruleFile), join(cwd, ruleFile));
      await writeConfig(cwd, {
        devices: [TEST_DEVICE],
        rules: [
          { name: "tab-label-single-line", type: "tab-label-single-line" },
          {
            name: "duplicate-spacing",
            type: "local",
            path: ruleFile,
            settings: { shellSelector: "#app-shell", contentSelector: "#content" },
          },
        ],
        provider: {
          type: "static",
          targets: [
            { name: "tabs", url: `${acceptance.url}/settings` },
            { name: "spacing", url: `${acceptance.url}/spacing-violation` },
          ],
        },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(1);
      const parsed = await readReport(result.stdout);
      expect(parsed.summary.violations).toBeGreaterThanOrEqual(2);
      for (const auditCase of parsed.cases) {
        const ruleNames = auditCase.rules.map((rule) => rule.name);
        expect(ruleNames.indexOf("tab-label-single-line")).toBeLessThan(ruleNames.indexOf("duplicate-spacing"));
      }
    }, CHECK_TIMEOUT);

    test("local execution failure plus observed violation preserves evidence and exits 2", async () => {
      const cwd = await tempDir();
      const ruleFile = "eval-throwing-rule.ts";
      await copyFile(join(pluginFixtureRoot, ruleFile), join(cwd, ruleFile));
      await writeConfig(cwd, {
        devices: [TEST_DEVICE],
        rules: [
          { name: "tab-label-single-line", type: "tab-label-single-line" },
          {
            name: "throwing-local",
            type: "local",
            path: ruleFile,
            settings: {},
          },
        ],
        provider: {
          type: "static",
          targets: [{ name: "mixed", url: `${acceptance.url}/settings` }],
        },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode, result.stderr).toBe(2);
      const parsed = await readReport(result.stdout);
      expect(parsed.status).toBe("incomplete");
      expect(parsed.summary.violations).toBeGreaterThanOrEqual(1);
      const localRule = parsed.cases[0]?.rules.find((rule) => rule.name === "throwing-local");
      expect(localRule?.failure?.code).toBe("plugin-evaluator-invalid");
      expect(result.stdout).not.toContain("throw new Error");
    }, CHECK_TIMEOUT);
    test("redirects require an exact allowlist even through --url", async () => {
      const cwd = await tempDir();
      const url = `${fixture.url}/redirect?to=${encodeURIComponent(`${acceptance.url}/clean`)}`;
      await writeConfig(cwd, { provider: { type: "static", targets: [{ name: "redirect", url }] } });
      const denied = await execBinary(["check", "--url", url, "--format", "json"], cwd);
      expect(denied.exitCode).toBe(2);
      const failed = await readReport(denied.stdout);
      expect(failed.cases[0]?.failures[0]).toMatchObject({ code: "url-mismatch", actualUrl: `${acceptance.url}/clean`, target: "adhoc", device: "desktop" });
      expect(failed.cases[0]?.actualUrl).toBe(`${acceptance.url}/clean`);
      await writeConfig(cwd, { provider: { type: "static", targets: [{ name: "redirect", url, allowedUrls: [`${acceptance.url}/clean`] }] } });
      const allowed = await execBinary(["check", "--format", "json"], cwd);
      expect(allowed.exitCode).toBe(0);
      const passed = await readReport(allowed.stdout);
      expect(passed.cases[0]?.target.url).toBe(url);
      expect(passed.cases[0]?.actualUrl).toBe(`${acceptance.url}/clean`);
      const providerOutput = join(cwd, "targets.json");
      await writeFile(providerOutput, JSON.stringify({ targets: [{ name: "command-redirect", url, allowedUrls: [`${acceptance.url}/clean`] }] }));
      await writeConfig(cwd, { provider: { type: "command", executable: CAT, args: [providerOutput] } });
      const command = await execBinary(["check", "--format", "json"], cwd);
      expect(command.exitCode).toBe(0);
      expect((await readReport(command.stdout)).cases[0]?.actualUrl).toBe(`${acceptance.url}/clean`);
    }, CHECK_TIMEOUT);

    test("device-specific minimum reports only the short device as incomplete", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {
        devices: [{ ...MACBOOK_DEVICE, ruleMinimums: { tabs: 2 } }, { ...IPHONE_DEVICE, ruleMinimums: { tabs: 3 } }],
        rules: [{ name: "tabs", type: "tab-label-single-line", minimumInspected: 1 }],
        provider: { type: "static", targets: [{ name: "tabs", url: `${acceptance.url}/clean` }] },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      expect(result.exitCode).toBe(2);
      const parsed = await readReport(result.stdout);
      expect(parsed.cases[0]?.rules.find((rule) => rule.name === "tabs")?.status).toBe("clean");
      expect(parsed.cases[1]?.rules.find((rule) => rule.name === "tabs")?.failure).toMatchObject({ code: "minimum-inspected-unmet", target: "tabs", device: "iphone-17", rule: "tabs" });
    }, CHECK_TIMEOUT);

    test.each(["url", "ready", "url-persistent", "ready-persistent"])("checks local evaluator boundaries for %s changes", async (mode) => {
      const cwd = await tempDir();
      const filename = "transient-state-rule.ts";
      await copyFile(join(pluginFixtureRoot, filename), join(cwd, filename));
      const url = `${fixture.url}/`;
      await writeConfig(cwd, {
        rules: [{ name: "transient-state", type: "local", path: filename, settings: { mode }, minimumInspected: 1 }],
        provider: { type: "static", targets: [{ name: "fixture", url, readyCondition: { selector: "#ready" } }] },
      });
      const result = await execBinary(["check", "--format", "json"], cwd);
      const persistent = mode.endsWith("persistent");
      expect(result.exitCode, result.stderr).toBe(persistent ? 2 : 0);
      const parsed = await readReport(result.stdout);
      expect(parsed.status).toBe(persistent ? "incomplete" : "clean");
      expect(parsed.cases[0]?.actualUrl).toBe(url);
      const measured = parsed.cases[0]?.rules.find((rule) => rule.name === "transient-state");
      if (persistent) {
        expect(measured?.failure).toMatchObject({ code: mode.startsWith("url") ? "url-mismatch" : "ready-lost", target: "fixture", device: "desktop", rule: "transient-state" });
        if (mode.startsWith("url")) expect(measured?.failure?.actualUrl).toContain("/different?token=observed#fragment");
        else {
          const measurement = { phase: "after", reason: "dom-not-ready" } as const;
          expect(measured?.failure?.measurement).toEqual(measurement);
          expect(JSON.parse(result.stdout).diagnostics[0].rules[0].failure.measurement).toEqual(measurement);
        }
      } else {
        expect(measured?.failure).toBeNull();
        expect(measured?.elementsInspected).toBe(1);
      }
    }, CHECK_TIMEOUT);

    test("compiled SVG clipping reports actionable JSON and terminal diagnostics with exit 1", async () => {
      const cwd = await tempDir();
      await writeConfig(cwd, {});
      const url = `${fixture.url}/svg-text-clipping.html`;
      const json = await execBinary(["check", "--url", url, "--format", "json"], cwd);
      expect(json.exitCode, json.stderr).toBe(1);
      const parsed = await readReport(json.stdout);
      expect(parsed.status).toBe("violations");
      const svg = parsed.cases[0]?.rules.find((rule) => rule.type === "svg-text-clipping");
      expect(svg).toMatchObject({ status: "violations", elementsInspected: 2, failure: null });
      expect(svg?.violations).toEqual([expect.objectContaining({
        type: "svg-text-clipping", locator: "#label", clipLocator: "#viewport", text: "MMMM",
        directions: ["right"], tolerancePx: 1, geometry: expect.any(Object), clipGeometry: expect.any(Object),
      })]);
      const terminal = await execBinary(["check", "--url", url], cwd);
      expect(terminal.exitCode, terminal.stderr).toBe(1);
      expect(terminal.stdout).toContain("locator=#label clip=#viewport directions=right");
      await writeConfig(cwd, { rules: [{ name: "svg", type: "svg-text-clipping", excludeSelectors: ["svg"], minimumInspected: 1 }] });
      const incomplete = await execBinary(["check", "--url", url, "--format", "json"], cwd);
      expect(incomplete.exitCode, incomplete.stderr).toBe(2);
      expect((await readReport(incomplete.stdout)).status).toBe("incomplete");
    }, CHECK_TIMEOUT);

  },
);
