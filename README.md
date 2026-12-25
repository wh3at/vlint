# vlint

vlint checks web pages for layout problems in Chromium, Firefox, and WebKit.
It measures rendered elements rather than comparing screenshots, and tells you
which page, environment, and element to fix.

The built-in rules catch horizontal page overflow, wrapped tab labels and table
headers, overlapping text in table cells, and clipped SVG text.

## Install

The Linux x64 installer includes browser setup. You don't need Node.js or Bun.
Playwright may ask for permission to install system packages.

```sh
TAG="$(curl -fsSL -o /dev/null -w '%{url_effective}' https://github.com/wh3at/vlint/releases/latest)"
TAG="${TAG##*/}"
base="https://github.com/wh3at/vlint/releases/download/$TAG"
curl -fsSLO "$base/install-$TAG.sh"
sh "install-$TAG.sh"
export PATH="${VLINT_INSTALL_DIR:-$HOME/.local/bin}:$PATH"
```

Run the same installer to update. For CI, set `TAG` to a specific release tag
instead of looking up the latest release.

## Check a page

Start your app, then run these commands from your project directory:

```sh
vlint init
vlint check --url http://localhost:3000/
```

Choose the platforms and browsers to check, then enter `done`. `vlint init`
creates `vlint.config.json` without overwriting an existing file. The selected
devices are emulated in Playwright, not tested on physical hardware.

For a non-interactive setup, specify the environments instead of using the
prompts. Run `vlint init --help` for the available combinations.

```sh
vlint init --environment windows:chromium --environment iphone:webkit
```

## Check multiple pages

vlint only visits the URLs you give it. To save a list of pages, add a
top-level `provider` to the generated config. Use this object as its value:

```json
{
  "type": "static",
  "targets": [
    { "name": "home", "url": "http://localhost:3000/" },
    { "name": "settings", "url": "http://localhost:3000/settings" }
  ]
}
```

Run `vlint check` to check every listed page. Use `--url` to check just one
page instead, with the same environments and rules.

- **Async content:** Set `readyCondition` on a target, for example
  `{ "selector": "#settings-form", "state": "visible" }`, so vlint waits for
  the content you want to check.
- **Login:** Set `browserState` to the path of a Playwright storage-state file
  relative to the config. vlint doesn't sign in for you.
- **Redirects:** If a page intentionally redirects, list the full destination
  URL in the target's `allowedUrls` array.

## Customize checks

Edit `rules` in `vlint.config.json`. Set `"enabled": false` on a rule to turn
it off. If you expect matching elements, set `minimumInspected` on the rule
so a missing element can't silently pass. This doesn't apply to the page-wide
`page-horizontal-overflow` rule.

For custom TypeScript rules, run `vlint help custom-rule-schema`.

## Read results

| Exit code | Meaning | What to do |
| --- | --- | --- |
| `0` | Clean | No violations were found in the configured checks. |
| `1` | Violations or invalid command | Fix the reported layout issues or correct the command. |
| `2` | Incomplete | Resolve the reported failure and rerun, even if violations are also listed. |

For CI, run `vlint check --format json` and use the exit code to gate the build.
Both terminal and JSON summaries include `reportPath`, the location of the full
temporary report. See [Saving reports in CI](docs/operations/reports.md).

**Keep credentials out of URLs.** Reports and terminal output can include full
URLs and page content. Protect reports and browser state files. Only run command
providers and local rules you trust.

## Troubleshooting

- If a browser won't start, run `vlint browser status` to identify the failing
  engine. Install any missing system libraries, then run
  `vlint browser install --force` to repair the browsers.
- If a page times out, check that the app is running, the ready selector
  matches, and web fonts can load. For slow pages, adjust `timeoutMs` on the
  target or in `defaults`.
