# Build and release

Cam UI ships like Mesh UI (its `docs/platform/build-and-release.md` is the
long form): electron-builder in a GitHub Actions matrix, unsigned builds at
first with checksums, auto-update from GitHub Releases. This page lists what
the stream server adds.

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
