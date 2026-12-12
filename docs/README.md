# Cam UI docs

How Cam UI works and how it should be built. [AGENTS.md](../AGENTS.md) holds
the short rules every change must follow; these docs hold the detail behind
them. The approved screens live in [mockups/](mockups/index.html).

Cam UI is a sibling of Mesh UI (`~/Projects/mesh-ui`) and inherits its
architecture, UX rules and design system. Where a doc here says "as Mesh
UI", the matching Mesh UI doc is the long form.

Open questions from every doc are gathered in [open-questions.md](open-questions.md).
The plan is in [roadmap.md](roadmap.md); the M0 runbook is
[m0-proof-of-concept.md](m0-proof-of-concept.md).

The [M7 streaming plan](wyze-streaming.md) covers Wyze playback, fault tests and the replacement of the go2rtc module.

The [proposed M8 camera settings plan](camera-settings.md) covers per-camera controls, device verification and parallel stories for the [interactive mockup](mockups/08-camera-settings.html).

The [camera reliability investigation](reviews/reliability.md) covers connection timing, recovery, sound and remaining hardware checks.

## Reading order

1. [architecture/overview.md](architecture/overview.md): the layers, where video flows.
2. [architecture/commands.md](architecture/commands.md): the command spec and catalogue.
3. [ux/overview.md](ux/overview.md): the shell and patterns shared by every view.
4. The page doc for whatever you are building, under [ux/pages/](ux/pages/).

## Architecture

| Doc | What it covers |
| --- | --- |
| [overview.md](architecture/overview.md) | Layers, processes and hosts, `src/` layout, config files, licensing, scope |
| [commands.md](architecture/commands.md) | Command spec, effects for cameras, confirmation, error codes, every command |
| [stream-server.md](architecture/stream-server.md) | Go worker, private pipe protocol, camera paths, local viewer and builds |
| [tutk-paths.md](architecture/tutk-paths.md) | The M6.3 spike: LAN search, master-assisted P2P and relay for TUTK cameras off the LAN, with the recommendation |
| [wyze-client.md](architecture/wyze-client.md) | The Wyze HTTP client: sign-in, tokens, camera keys, controls, events, rate limits |
| [brands.md](architecture/brands.md) | Archived proposal for other brands |
| [backends.md](architecture/backends.md) | The `Backend` interface, `wyze` and `demo`, demo cameras, the fake Wyze server |
| [data-model.md](architecture/data-model.md) | Cam UI's own types |
| [security.md](architecture/security.md) | Assets, threat model, secret storage, process boundaries, access levels, images |
| [cli-and-mcp.md](architecture/cli-and-mcp.md) | The `cam-ui` CLI and MCP server |

## Platform, testing and design

| Doc | What it covers |
| --- | --- |
| [platform/build-and-release.md](platform/build-and-release.md) | Artifacts, building the stream server, network permissions |
| [testing.md](testing.md) | The sandbox rule (read, never change, never look), test layers, screenshots, manual checks |
| [design/design-system.md](design/design-system.md) | Principles, themes, tokens, camera states, video tiles, components, modals, copy |

## UX

| Doc | View |
| --- | --- |
| [ux/overview.md](ux/overview.md) | Shell, topbar, navigation, palette, shortcuts, confirmations, camera states |
| [ux/pages/wall.md](ux/pages/wall.md) | Wall (home) |
| [ux/pages/camera.md](ux/pages/camera.md) | Camera |
| [ux/pages/events.md](ux/pages/events.md) | Events |
| [ux/pages/settings.md](ux/pages/settings.md) | Settings |
| [ux/pages/sign-in.md](ux/pages/sign-in.md) | Sign in |
| [ux/pages/command-palette.md](ux/pages/command-palette.md) | Command palette |

## Wyze API reference

Unofficial, compiled from open source clients and not yet checked against
the live API by us.

| Doc | What it covers |
| --- | --- |
| [wyze-api/endpoints.md](wyze-api/endpoints.md) | Hosts, sign-in, devices, property ids, events, streaming protocols |
