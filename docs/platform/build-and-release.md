# Build and release

Cam UI ships like Mesh UI (its `docs/platform/build-and-release.md` is the
long form): electron-builder in a GitHub Actions matrix, unsigned builds at
first with checksums, auto-update from GitHub Releases. This page lists what
the stream server adds.

## Local builds

```sh
pnpm dist               # packages for this OS (unsigned), --publish never
pnpm dist:dir           # only the unpacked app in dist/<os>-unpacked
pnpm dist:smoke         # launch the dist:dir app with --demo and check CLI and window
pnpm test:keychainless  # Linux: built app with --password-store=basic writes no session.json
```

`pnpm dist` and `pnpm dist:dir` run `pnpm build`, then a pinned
electron-builder through `pnpm dlx`, which reads `electron-builder.yml`
(app id `io.github.pkkid.camui`, never changed after the first release).
`pnpm dist:smoke` and `pnpm test:keychainless` run `scripts/dist-smoke.mjs`
with a throwaway user data dir and `XDG_CONFIG_HOME` and the demo backend.
The smoke window always renders offscreen (`CAM_UI_HEADLESS=1`), and on
Linux every step runs on headless ozone with no `DISPLAY`, so it never shows
on the desktop. `resources/bin/` ships as `<resources>/bin/` through
`extraResources`; it is empty (a `.gitkeep`) until `streamd` lands in M2.
Icons, CLI launchers, publishing and auto-update come with the release work.

## CI

`.github/workflows/ci.yml` is one smoke job per OS (Ubuntu, macOS, Windows)
on pull requests to `main` and `milestone/**` and on manual runs: install,
typecheck, test, build. A newer push cancels the running smoke for the same
PR. No secrets, no packaging, UI or keychain-less jobs; those run locally.

## Artifacts

| OS | Packages | Stream server binary |
| --- | --- | --- |
| macOS | universal dmg and zip | `cam-ui-streamd` universal (lipo of arm64 and amd64) |
| Windows | NSIS (x64, arm64), portable zip | `cam-ui-streamd.exe` per arch |
| Linux | AppImage, deb, rpm (x64, arm64) | `cam-ui-streamd` per arch |

## Building the stream server

- `pnpm streamd` builds for the host into `resources/bin/`, and `pnpm dev`
  runs it if missing.
- `pnpm streamd:all` cross-compiles every target (`CGO_ENABLED=0`, Go
  pinned in `streamd/go.mod`).
- The release workflow builds all binaries once, uploads them as an
  artifact, and each packaging job pulls its own into `extraResources`.
- macOS: the binary is signed with the app (hardened runtime, no extra
  entitlements beyond network client and server on loopback). Windows: the
  same signing step covers it once signing is added.

## Network permissions

- macOS asks for local network access the first time the stream server
  reaches a camera on the LAN; the app's `Info.plist` carries
  `NSLocalNetworkUsageDescription` ("Cam UI connects directly to your
  cameras on your network.").
- Windows Firewall may ask on first run because TUTK listens on UDP. The
  installer does not add firewall rules; Settings explains the prompt.
- Linux needs nothing extra.
