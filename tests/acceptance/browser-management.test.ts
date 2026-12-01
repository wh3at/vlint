import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("compiled browser status probes three engines without installing into an empty cache", async () => {
  const cache = mkdtempSync(join(tmpdir(), "vlint-56-status-"));
  try {
    const proc = Bun.spawn([resolve("dist/vlint-linux-x64"), "browser", "status", "--format", "json"], {
      cwd: cache,
      env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: cache, PLAYWRIGHT_SKIP_BROWSER_GC: "1", PLAYWRIGHT_DOWNLOAD_HOST: "http://127.0.0.1:1" },
      stdout: "pipe", stderr: "pipe",
    });
    const output = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(2);
    const status = JSON.parse(output);
    expect(status.engines.map((engine: { engine: string }) => engine.engine)).toEqual(["chromium", "firefox", "webkit"]);
    expect(status.engines.every((engine: { status: string }) => engine.status === "unavailable")).toBe(true);
    expect(await Array.fromAsync(new Bun.Glob("*").scan(cache))).toEqual([]);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});

function rejectOSInstall(directory: string): NodeJS.ProcessEnv {
  for (const command of ["apt-get", "sudo", "su"]) {
    writeFileSync(join(directory, command), "#!/bin/sh\necho unexpected-os-install >&2\nexit 1\n", { mode: 0o755 });
  }
  return { ...process.env, PATH: `${directory}:${process.env.PATH}`, PLAYWRIGHT_BROWSERS_PATH: join(directory, "cache") };
}

async function runBrowserCommand(args: string[], cwd: string, env: NodeJS.ProcessEnv, prefix: string[] = []) {
  const proc = Bun.spawn([...prefix, resolve("dist/vlint-linux-x64"), "browser", ...args], { cwd, env, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  expect(stdout + stderr).not.toContain("unexpected-os-install");
  return { stdout, stderr, code };
}

test("a failed browser download does not attempt OS package installation", async () => {
  const directory = mkdtempSync(join(tmpdir(), "vlint-76-download-"));
  try {
    const env = { ...rejectOSInstall(directory), PLAYWRIGHT_DOWNLOAD_HOST: "http://127.0.0.1:1" };
    const { stderr, code } = await runBrowserCommand(["install"], directory, env);
    expect(code).toBe(2);
    expect(stderr).toContain("Failed to download");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);

const omarchy = process.env.VLINT_BROWSER_OMARCHY_ACCEPTANCE === "1";

(omarchy ? test : test.skip)("Omarchy prepares all engines unprivileged and reports missing WebKit libraries without invoking APT", async () => {
  const directory = mkdtempSync(join(tmpdir(), "vlint-76-omarchy-"));
  try {
    const env = rejectOSInstall(directory);
    const install = await runBrowserCommand(["install"], directory, env);
    expect(install.code, install.stderr).toBe(0);
    expect(install.stdout).toContain("chromium, firefox, webkit ready");
    const status = await runBrowserCommand(["status", "--format", "json"], directory, env);
    expect(status.code, status.stderr).toBe(0);
    const { engines } = JSON.parse(status.stdout);
    expect(engines.map(({ engine, launch, emptyPage, close }: Record<string, string>) => [engine, launch, emptyPage, close])).toEqual([
      ["chromium", "passed", "passed", "passed"],
      ["firefox", "passed", "passed", "passed"],
      ["webkit", "passed", "passed", "passed"],
    ]);
    const missing = await runBrowserCommand(["install"], directory, env, [
      "bwrap", "--bind", "/", "/", "--dev-bind", "/dev", "/dev", "--ro-bind", "/dev/null", realpathSync("/usr/lib/libenchant-2.so.2"), "--",
    ]);
    expect(missing.code, missing.stderr).toBe(2);
    expect(missing.stderr).toContain("browser-install-failed: webkit: missing system libraries");
    expect(missing.stderr).toContain("pacman -F");
    expect(missing.stderr).not.toMatch(/apt-get|install-deps|required permissions/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 600_000);
