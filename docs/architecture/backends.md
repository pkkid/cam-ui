# Backends

The engine talks to cameras and accounts through backends, one per brand
([brands.md](brands.md)), plus `demo`. Several brand backends can be active
at once (a Wyze account and, one day, a few RTSP cameras); demo mode
replaces them all. The stream server sits beside the backends: a backend
tells the engine what to stream, the stream server streams it.

```ts
type BrandId = string; // "wyze", "demo", later "rtsp", "ring", ...

interface Backend {
  brand: BrandId;
  label: string;                                        // "Wyze"
  setup: SetupSpec;                                     // how a person connects this brand
  capabilities: readonly Capability[];                  // every capability any of its cameras can have

  // Required: every brand
  login(fields: Record<string, string>): Promise<LoginResult>; // may ask for a code
  verify?(code: string): Promise<void>;
  logout(): Promise<void>;
  status(): Promise<BrandStatus>;                       // signed in, account label
  cameras(): Promise<Camera[]>;                         // model.ts types, never raw responses
  sources(): Promise<StreamSource[]>;                   // secret: stream server only

  // Optional: only what the brand really supports, matched by capabilities
  setProperty?(id: CameraId, prop: CameraProperty, value: unknown): Promise<void>;
  runAction?(id: CameraId, action: CameraAction): Promise<void>;
  events?(query: EventQuery): Promise<CameraEvent[]>;
  eventMedia?(id: EventId, kind: "thumbnail" | "clip"): Promise<Uint8Array>;
  deleteEvents?(ids: EventId[]): Promise<void>;
}

type SetupSpec =
  | { kind: "account"; fields: SetupField[]; secondFactor: boolean } // sign in once, cameras listed for you
  | { kind: "per_camera"; fields: SetupField[] };                    // add each camera by hand

type SetupField = { name: string; label: string; secret: boolean; hint?: string };
```

- The engine never calls an optional method on a camera that lacks the
  matching capability; it answers `not_supported` first. A brand that
  declares a capability (in `capabilities`) must implement the method
  behind it (`CAPABILITY_METHODS` in `backend.ts`: settings through
  `setProperty`, restart, siren, pan and tilt through `runAction`, events
  through `events`, `eventMedia` and `deleteEvents`; quality, talk,
  snapshots and stream paths come from the stream server), and
  `brands.test.ts` checks that for every registered backend and demo.
- `src/core/brands/index.ts` registers each brand as
  `{ brand, label, create(deps) }`. The host passes `deps`: the brand's own
  section of the `SecretStore` and, in tests, a fake `fetch`.
- The engine takes a list of backends and asks every signed-in one for its
  cameras; a command reaches the backend that listed a camera with
  `ctx.backendFor(id)`. Demo cameras carry the brand they imitate, so the
  engine never routes by `camera.brand`.
- `StreamSource` (a go2rtc source URL with its credentials) is the one
  secret type. Only `session.ts` and the stream server client touch it; no
  command returns it, and a test fails if a command's result schema
  includes any of its fields.
- Wyze has a polished sign-in page ([../ux/pages/sign-in.md](../ux/pages/sign-in.md)).
  Other brands get a generic form built from `SetupSpec` in Settings.

## `wyze`

The live Wyze backend, in `src/core/brands/wyze/`, over the Wyze client
([wyze-client.md](wyze-client.md)). Account setup with a second factor.
Every capability a model supports, and `wyze://` sources (TUTK on the LAN;
the WebRTC path waits on [M0](../m0-proof-of-concept.md)).

## `demo`

In-memory invented cameras that behave: turning one off shows Camera off,
the siren "sounds" for 30s, Pan cameras move (the demo clip pans its crop),
events appear every few minutes. Writes apply to the fixtures. Every command
works in demo mode, and fixtures stay in step with the model.

Demo cameras carry the brand they imitate, so the UI shows the same
controls it would for real ones. One is a video-only camera, so hiding
unsupported controls is tested too.

| Name | Brand | Model | Path | State |
| --- | --- | --- | --- | --- |
| Front door | wyze | Video Doorbell v2 | TUTK, LAN | Live, frequent motion |
| Driveway | wyze | Cam v4 | WebRTC (fallback) | Live |
| Backyard | wyze | Cam v3 | TUTK, LAN | Live, night vision |
| Nursery | wyze | Cam Pan v3 | TUTK, LAN | Live, pan and tilt |
| Garage | wyze | Cam v3 Pro | TUTK | Offline |
| Living room | wyze | Cam OG | WebRTC | Camera off |
| Shed | rtsp | Generic RTSP | RTSP | Live, video only |

Video comes from bundled clips we render ourselves (no real footage), looped
by the stream server.

## Fakes

Each brand that calls a cloud API has a fake in `test/fake-<brand>/`.
`test/fake-wyze/` answers like the Wyze cloud for the endpoints we use, with
state, so the real client code (sign-in, the second factor, token refresh,
rate limits, property writes, events) is tested without touching Wyze.
Shapes come from [../wyze-api/endpoints.md](../wyze-api/endpoints.md) and
redacted captures the maintainer provides. `pnpm dev:fake` runs the app
against it with the demo clips for video.
