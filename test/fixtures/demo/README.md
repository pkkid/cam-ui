# Demo clips

Looping video for the demo cameras. `streamd` plays them in demo mode as if
they were live (docs/architecture/stream-server.md, Demo mode). Every
picture is invented: the flat-shaded scenes from `src/core/demo/scenes.ts`,
no real footage.

## Files

| Camera | Scene | HD | SD | Motion |
| --- | --- | --- | --- | --- |
| Front door | `porch` | `front-door.h264` | `front-door-sd.h264` | pan |
| Driveway | `driveway` | `driveway.h264` | `driveway-sd.h264` | pan, a car passes on the road (2 s to 7 s) |
| Backyard | `backyard` | `backyard.h264` | `backyard-sd.h264` | pan, the tree sways |
| Backyard, night vision on | `backyard`, night look | `backyard-night.h264` | `backyard-night-sd.h264` | pan, the tree sways |
| Nursery | `nursery` | `nursery.h264` | `nursery-sd.h264` | pan |
| Garage | `garage` | `garage.h264` | `garage-sd.h264` | pan |
| Living room | `living` | `living-room.h264` | `living-room-sd.h264` | pan |
| Shed | `shed` | `shed.h264` | `shed-sd.h264` | pan |

## Event clips

`events/<name>.mp4`, one per scene (no night variant): the first 4 s of the
SD clip remuxed into MP4 without re-encoding (60 frames, 640x360, faststart,
no metadata), about 115 KB each. The demo backend's `eventMedia("clip")`
answers the camera's scene clip from here (`clipsDir`, passed by the host),
so the Events player and `event.clip.save` have real video.

## Format

The same for every file, so one player paces them all:

- **Container:** none. Raw H.264 Annex B byte stream (start codes), one
  access unit per frame, each starting with an access unit delimiter.
- **Frame rate: 15 fps, constant.** 150 frames, exactly 10 s. The file has
  no per-frame timestamps (the SPS timing info only says 15 fps:
  `time_scale` 30, `num_units_in_tick` 1), so pace by count: send frame `n`
  at `n / 15` s, 66.7 ms apart (90 kHz RTP clock: 6000 ticks a frame).
- **Profile:** Constrained Baseline (`profile-level-id` 42c01f for HD,
  42c01e for SD), no B-frames, so decode order is display order.
- **Keyframes:** an IDR every 15 frames (every second), closed GOP, with SPS
  and PPS repeated before every IDR. Frame 0 is an IDR, so a viewer can join
  at any second and the loop restarts cleanly.
- **HD:** 1280x720 at about 1 Mbps. **SD:** 640x360 at about 250 kbps.
- **Colour:** yuv420p, BT.709, limited range.
- **Looping:** play to the end, then from byte 0 again. Every motion has a
  10 s period or is out of sight at both ends, so frame 149 runs into
  frame 0 without a jump. Concatenating a file with itself is a valid
  stream.

Total size is about 11 MB, plus 0.8 MB of event clips.

## Regenerating

```sh
pnpm demo:clips                      # every clip, into this folder
pnpm demo:clips --only driveway      # one camera, HD and SD
pnpm demo:clips --out /tmp/clips     # somewhere else, to compare
pnpm demo:clips --events             # only the event clips, from the SD clips here
```

`scripts/demo-clips.mjs` is dev-only. It needs `ffmpeg` with librsvg and
libx264 on the PATH and nothing from the app's runtime. It imports the
scenes, drops their baked-in still grain (moving noise replaces it),
rasterizes each at 2x with ffmpeg, then builds the motion in one ffmpeg
filtergraph and encodes single-threaded with `-bitexact`.

**Byte-for-byte:** two runs on the same machine give identical files. On
another machine the output matches only with the same tool versions,
because librsvg's antialiasing and x264's decisions change between
releases (x264 also writes its version into the stream). The committed
clips were made with ffmpeg 9.0.2, x264 core 165 r3222 and librsvg 2.63.4.
A different version gives clips that look the same but differ in bytes;
commit them only when the scenes change.

If `scenes.ts` changes the Backyard tree's shapes, the script stops with
"scenes.ts changed" rather than render the tree twice; update its `TREE`
fragments to match.
