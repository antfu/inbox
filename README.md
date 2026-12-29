# Inbox

A desktop manager for GitHub Notifications powered by [`forges`](https://forges.link/), with auto noise-reduction rules adapted from [`antfu/refined-github-notifications`](https://github.com/antfu/refined-github-notifications).

![Inbox Screenshot](./.github/screenshots/preview.png)

Instead of rebuilding the GitHub UI, **Inbox** pairs a focused, keyboard-first notification sidebar (default ~1:3 resizable split) with an embedded native Chromium `WebContentsView` for `github.com`.

## Features

- **Side-by-side GitHub browser**: Persistent `github.com` login inside Electron `WebContentsView` with resizable 1:3 split pane, collapsible browser view, and zero CSP issues.
- **Auto-dismiss noise engine**:
  - Closed / merged issues & PRs (when already read or `subscribed`)
  - Renovate / Dependabot / bot dependency PRs (when not participating)
  - New commits pushed to subscribed PRs
  - Cancelled & outdated CI workflow runs
  - Stale `review_requested`, `ci_activity`, and resolved approval notifications
  - Older semver releases when a newer release exists
  - Custom user rules (repo glob, reason, author/bot, title regex, state, age → `markDone`, `markRead`, or `unsubscribe`)
  - Persistent **Dismissed Log** and **Dry-Run** preview mode
  - Local **Pin / Save** toggle that always bypasses auto-dismiss
- **Batched GraphQL enrichment via `forges`**: Enriches thread state (`open`/`closed`/`merged`/`draft`), bot authors, human avatars, hover summaries, and notable reactions (≥3) cached in SQLite (`node:sqlite`).
- **Built-in GitHub enhancements**: Optional per-feature toggles ported from [`antfu/refined-github-userscript`](https://github.com/antfu/refined-github-userscript) (Image Lightbox, Last Read Indicator, Refined Notifications).
- **Keyboard-first triage**: `j`/`k` navigate, `⌥X` (`Alt+X`) mark done & advance (works even while focused inside GitHub), `m` unsubscribe & done, `s` pin, `r` refresh, `/` search.

## Installation

Choose an installer for your CPU (`x64` or `arm64`) from [GitHub Releases](https://github.com/antfu/inbox/releases).

| Platform | Installation |
| --- | --- |
| macOS | Open the DMG and drag Inbox into Applications. Choose arm64 for Apple Silicon or x64 for Intel. |
| Windows | Run the EXE for your CPU architecture. |
| Linux | Make the AppImage executable, or install the DEB or RPM with your distribution's package manager. |

Windows EXE, Linux AppImage and signed macOS ZIP updates support differential downloads when possible. DEB and RPM updates download the full package and may require administrator privileges.

> [!NOTE]
> If a release is built without an Apple Developer ID certificate (ad-hoc signed, not notarized), macOS Gatekeeper may block opening **Inbox** after downloading from a browser. Remove the quarantine attribute once after copying it to `/Applications`:
>
> ```bash
> xattr -cr /Applications/Inbox.app
> ```
>
> Windows `.exe` installers are currently unsigned, so Windows Defender SmartScreen may display a warning when running the installer (select **More info** → **Run anyway**).

## Authentication

GitHub's Notifications API requires a **classic token** (`gho_` or `ghp_` with `notifications` / `repo` scope). Inbox resolves credentials in this order:

1. Manual classic token saved in Settings (encrypted with Electron `safeStorage`)
2. `FORGES_GITHUB_TOKEN` or `GITHUB_TOKEN` environment variable
3. Automatic detection from `gh auth token` (GitHub CLI)

## Local Data & Cache

Both `pnpm dev` and packaged builds share the same local data and cache directory at `~/.antfu-inbox` (SQLite database `antfu-inbox.sqlite`, settings, custom rules, pins, enrichment cache, and embedded GitHub browser session/cookies). Set `ANTFU_INBOX_DATA_DIR` to override this location.

## Development

```bash
pnpm install
pnpm dev
```

### Quality Gates & Packaging

```bash
pnpm ci         # lint, typecheck, knip, unit tests, and production build
pnpm dist:mac   # macOS DMG and ZIP (also pnpm dist)
pnpm dist:win   # Windows EXE
pnpm dist:linux # Linux AppImage, DEB and RPM (requires rpm)
```

## Release

Releases are triggered automatically when a version tag (`v*`) is pushed. To cut a new release:

```bash
pnpm release
```

This runs [`bumpp`](https://github.com/antfu-collective/bumpp) to bump `package.json`, commit the release, create the `v*` git tag, and push to GitHub.

### macOS Signing & Notarization

Without signing secrets, GitHub Actions produces valid **ad-hoc signed** builds (`codesign --verify --deep --strict` passes, but browser downloads still require `xattr -cr /Applications/Inbox.app` due to macOS Gatekeeper).

To enable automatic Apple Developer ID signing and notarization (zero Gatekeeper warnings on Chrome/Safari downloads), configure these repository secrets in GitHub Actions:

- **Signing certificate**:
  - `CSC_LINK`: base64-encoded `.p12` Developer ID Application certificate
  - `CSC_KEY_PASSWORD`: password for the `.p12` certificate
- **Notarization** (App Store Connect API key is recommended, or Apple ID):
  - App Store Connect API key: `APPLE_API_KEY` (`.p8` private key content, raw PEM or base64), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`
  - Or Apple ID: `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`

## License

[MIT](./LICENSE.md) License © Anthony Fu
