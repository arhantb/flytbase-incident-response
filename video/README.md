# video — MediaMTX stream server

One container plus four bundled clips in `samples/`. The backend creates one MediaMTX
path per drone (name = drone id, e.g. `drone-1`) through the MediaMTX API. Each
path runs an `ffmpeg` process on init that loops the bundled aerial clip
(`samples/sample-N.mp4`, 30 s each, 1280x720, 25 fps, H.264, no audio; drone-1 gets sample-1, drone-2 sample-2, and so on, wrapping after the last clip) to `rtsp://localhost:8554/<drone-id>`
inside the container. The browser plays it over WebRTC using WHEP.

```
backend ── POST /v3/config/paths/add/drone-1 ──▶ MediaMTX :9997 (internal)
                                                  │ runOnInit: ffmpeg -stream_loop -1 /samples/sample-1.mp4 → rtsp://localhost:8554/drone-1
browser ── POST http://localhost:8889/drone-1/whep (SDP offer) ──▶ MediaMTX :8889
        ◀── SDP answer, ICE candidate 127.0.0.1:8189 ──
        ◀══ RTP video over UDP/TCP 8189 ══
```

## Watch a stream

- **Browser**: open the cockpit at http://localhost:4010; the video tile plays `http://localhost:8889/<drone-id>/whep`.
  MediaMTX also serves a built-in player at `http://localhost:8889/<drone-id>/`.
- **VLC / ffplay**: `rtsp://localhost:8554/drone-1` (TCP transport).
  `ffplay -rtsp_transport tcp rtsp://localhost:8554/drone-1`

## Start / stop a stream

Through the backend (no auth):

```bash
curl -X POST http://localhost:4000/api/control/video \
  -H "content-type: application/json" \
  -d '{"action":"stop","deviceId":"drone-1"}'      # or "start"; omit deviceId for all drones
```

The backend also auto-starts a stream for every drone at boot (`VIDEO_AUTOSTART=true`).

## Add another path by hand

Compose publishes API port 9997 on host loopback. From inside the container network:

```bash
docker compose exec backend wget -qO- --post-data \
  '{"runOnInit":"ffmpeg -re -stream_loop -1 -i /samples/sample-1.mp4 -an -c:v copy -f rtsp -rtsp_transport tcp rtsp://localhost:$RTSP_PORT/$MTX_PATH","runOnInitRestart":true}' \
  --header 'content-type: application/json' http://video:9997/v3/config/paths/add/my-camera
```

Then play `http://localhost:8889/my-camera/whep`. To feed a real file instead of a
clip, drop it into `video/samples/` and list it in `VIDEO_SAMPLE_FILES` (comma-separated container paths, backend env). Encode it as H.264, no B-frames, keyframe every 2 s: `ffmpeg -i in.mp4 -an -vf scale=1280:720,fps=25 -c:v libx264 -profile:v main -bf 0 -g 50 -pix_fmt yuv420p sample-5.mp4`.

## Why these WebRTC settings

`webrtcIPsFromInterfaces: no` + `webrtcAdditionalHosts: [127.0.0.1]` make MediaMTX
advertise the Docker host's loopback address as the ICE candidate, on port 8189
(published for both UDP and TCP). Without this the browser receives the container's
private IP, which is unreachable from Docker Desktop on macOS and Windows, and the
video stays black even though the WHEP handshake succeeds.

If you open the frontend from another machine, add that machine-facing IP of the
Docker host to `webrtcAdditionalHosts` and set `WHEP_URL` accordingly.

## Native Windows

Node.js 22 or newer meets the minimum declared by the locked Cesium packages.
The stack was exercised on Windows x64 with Node 20.17.0, MediaMTX 1.21.0
and FFmpeg 9.1. Map tiles require an internet connection.

Use the [standalone MediaMTX v1.21.0 Windows x64 release](https://github.com/bluenviron/mediamtx/releases/tag/v1.21.0)
and an [FFmpeg Windows essentials build](https://www.gyan.dev/ffmpeg/builds/).
Put the executables on `PATH`, pass their paths as `-MediaMtx` and `-FFmpeg`,
or extract the archives into `.native-video/mediamtx` and `.native-video/ffmpeg`
in the repo. The launcher searches those directories for `mediamtx.exe` and
`ffmpeg.exe`, including nested folders. Keep them outside Git.

After starting, the script creates the operator key in
`.native-video/incident-owner.key`. In Command Prompt, run the following
from the repository root, then enter the displayed value in the incident
page's **Operator key** field:

```bat
type .native-video\incident-owner.key
```

Keep this key private. Create an incident with an owner name and incident
name, then use **Create guest invite** to get a link for another browser
profile. Create a reviewer invite before closing the incident, and use it
after closure to view the record.

From the repository root in Command Prompt, stop any existing dev run with
**Ctrl+C**, then run:

```bat
npm.cmd ci
powershell.exe -NoProfile -ExecutionPolicy Bypass -File video\start-native.ps1
```

Run `npm.cmd ci` once per checkout or after the lockfile changes. The launcher
starts the app in the background, waits for the simulator and its video
publishers, and prints the cockpit URL (normally `http://localhost:5173`).
The control panel is at `http://localhost:4000/dashboard`. To shut down the
managed app and video processes:

```bat
powershell.exe -NoProfile -ExecutionPolicy Bypass -File video\stop-native.ps1
```

The stack uses ports 4000, 4100, 5173, 8554, 8889, 9997 and 8189 (TCP and
UDP). If Vite chooses a different frontend port because 5173 is busy, use the
URL printed at startup. If another required port is occupied, stop the
existing process before starting. The native backend and media services bind
to loopback, so use separate browser sessions on the same machine. Another
device requires additional network and security configuration.

If video is unavailable, check `.native-video/app.log`,
`.native-video/mediamtx.log` and their corresponding `*.err.log` files.
Confirm both executables are available and use the control panel to start the
feed. If the map is blank, check the internet connection for map tiles.

MediaMTX loads the same `mediamtx.yml` as the container. On Windows its listeners
bind to loopback, including API port 9997, RTSP port 8554, WHEP port 8889, and
WebRTC media port 8189 (UDP and TCP). The launcher disables MoQ and runs MediaMTX
from `video/` so its FFmpeg hooks can open the relative `samples/sample-N.mp4` paths. The backend hands
FFmpeg the configured RTSP address and selects TCP for publishing. Drone streams
still use the same per-drone WHEP URLs and the same backend controls for video
on/off and fault injection. The cockpit retains a recent decoded image during a
reconnect and returns to live when fresh frames arrive. Startup logs are in `.native-video/app.log` and
`.native-video/mediamtx.log`, with separate `*.err.log` files.

### Browser verification

With Chrome installed and the native stack running, run this from the repo
root. Pass the cockpit URL printed by the launcher. To use Edge, first run
`set "PLAYWRIGHT_BROWSER_CHANNEL=msedge"` in Command Prompt.

```bat
npm.cmd --prefix .native-video install --no-package-lock --no-audit --no-fund playwright-core@1.66.1
node video\verify-native.cjs http://localhost:5173/
```

The check runs the cockpit in a headless browser, switches among all four drones,
injects a 12-second freeze on Drone 1, waits for automatic recovery, and toggles
that feed off and back on. Each playback assertion checks the expected WHEP
response, advancing frame timestamps, presented frame count, and decoded image
changes.
Screenshots and measured values are saved in `.native-video/evidence/`.

### Windows test results

Verified on Windows x64 with Node 20.17.0, MediaMTX 1.21.0, FFmpeg 9.1
essentials, and headless Chrome 159.0.8154.113. FFprobe reported that all four
bundled clips contain a single 30-second H.264 video stream at 1280×720 and
25 fps.

| Check | Observed result |
| --- | --- |
| Playback and switching | Drone 1 → 2 → 3 → 4 → 1. Each matching WHEP POST returned HTTP 201, and Chrome presented advancing 1280×720 frames with changing pixels. |
| Freeze | The 12-second fault stopped Drone 1's publisher. The reconnecting tile held a visible aerial image with an identical pixel hash across the 1.1-second observation window. |
| Automatic recovery | Fresh video was verified 19.6 seconds after triggering the fault, including the 12-second fault and the WHEP reconnect. The tile returned to live without a refresh. |
| Video on/off | The tile showed off and removed its video element, then resumed presenting Drone 1 frames after video was turned back on. |
| Shutdown and restart | The stop script removed the managed app, MediaMTX, and FFmpeg processes, freed their listening ports, and a clean start brought all four publishers back. |

The repository checks `npm.cmd run typecheck` and `npm.cmd test` passed,
including all 36 unit tests. The reference run saved `browser-results.json` and screenshots for all four drones,
the freeze, recovery, and video off under `.native-video/evidence/`.
