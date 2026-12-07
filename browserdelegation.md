# Browser Delegation Guide: random-theme-gen

## Purpose
- This repo's extension (`random-theme-gen`) is tested in ONE browser only, through the browse relay.

## CLI and relay
- CLI: `/home/bi/.local/bin/browse`
- Relay: `http://127.0.0.1:19988` (starts on demand).
- Check state with `browse status`.
- The extension is connected only when the line `Extension: connected` appears.

## Authorized browser
- Browser id: `chromium-fedora` (Chromium on fedora).
- Profile: ONLY its temp profile.
- Browse extension id: `mfnicocicmmlkpjnaffgihfjhdgjkdjg`.
- The random-theme-gen extension is loaded unpacked from `/home/bi/Code/archive/random-theme-gen/extension` in that temp profile.

## Strict rules
- Use ONLY this Chromium temp profile and this extension.
- Do NOT use any other browser: not Chrome, not the deepai `preview_*` browser, not standalone Playwright or agent-browser.
- Do NOT open, switch to, or read any other profile.
- Do NOT navigate to `chrome://` or `chrome-extension://` URLs. They are denied by the permission system. Do not retry or work around the denial.
- Do NOT close tabs you did not open.
- Open your own tabs with `browse navigate <url>`. Use the returned tab id with `--tab <id>`.
- Close only tabs you opened.

## Commands
- `browse navigate <url>`: opens a tab and prints JSON containing `"tab"`.
- `browse tabs`: list tabs.
- `browse snapshot --tab <id>`: page snapshot with element refs.
- `browse click <ref> --tab <id>`
- `browse fill <ref> <text> --tab <id>`
- `browse execute --tab <id> --code "await page.evaluate(() => JSON.stringify({...}))"`: Playwright-style `page`. Bare `document` is undefined outside `page.evaluate`.
- `browse tabs close --tab <id>`
- Run `browse <tool> --help` for options.

## Known limits
- The side panel and extension pages cannot be reached through navigation, because `chrome://extensions` was denied.
- Tests that need the side panel must report `BLOCKED`, quoting the exact denial or error message verbatim. Do not try other routes.

## Hygiene
- Never write to `/tmp`; it is denied.
- If a scratch script is needed, keep it inside the repo's extension or test folder and say so in your report.
- Do not leave tabs open.
