# Live Incident Response

When an incident is unfolding, people need to know what is happening and how
current their information is. I built this local prototype on the FlytBase
Cockpit starter to explore that problem. It brings a shared map, simulated
drone video and telemetry, messages, and a record of the incident into one
place. The operator still uses the existing simulator and control panel.

## How I approached it

![A hand-drawn overview of the approach, from understanding the incident to testing and reporting gaps.](docs/approach.svg)

I started with the people responding to an incident and the information they
would need. I reused the starter's simulator, map and video, then added a shared
incident room. An independent browser tester checked what participants could
see against simulator data. I also introduced controlled defects to see
whether the tester caught them, then restored the app and ran it again.

The diagram is available as an [editable Excalidraw file](docs/approach.excalidraw).

## What the prototype does

- Start an incident, choose drones, and invite guests or a reviewer. Guests
  join with a name. After the owner closes the incident, the owner or reviewer
  can open its saved record.
- See simulated drones, participant locations, telemetry and video on a shared
  picture. Video and telemetry show their freshness separately.
- Share points, lines, areas, messages and small photos. Send messages to
  everyone or selected participants and acknowledge them.

## Run on Windows

The native setup uses Node.js, standalone MediaMTX and FFmpeg. Docker and WSL
are not needed. The stack was exercised on Windows x64 with Node 20.17.0,
MediaMTX 1.21.0 and FFmpeg 9.1. The currently locked Cesium packages declare a
Node 22 minimum, so Node 22 or later is the compatible choice for a new setup.
Map tiles require an internet connection.

1. Clone this repository and enter it.
2. Install dependencies with `npm.cmd ci`.
3. Install or extract MediaMTX and FFmpeg as described in the
   [native video setup](video/README.md#native-windows).
4. Start the stack from Command Prompt:

   ```bat
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File video\start-native.ps1
   ```

The script prints the cockpit URL. With the default ports, the pages are:

| Page | Address | Purpose |
| --- | --- | --- |
| Incident response | http://localhost:5173/incidents | Create or join an incident |
| Cockpit | http://localhost:5173/ | View the simulator and drone feeds |
| Control panel | http://localhost:4000/dashboard | Take off, land, change video and inject faults |

To stop the managed processes:

```bat
powershell.exe -NoProfile -ExecutionPolicy Bypass -File video\stop-native.ps1
```

The setup uses ports 4000, 4100, 5173, 8554, 8889, 9997 and 8189 (TCP and
UDP). Vite may choose another frontend port if 5173 is busy. Use the address
printed at startup. See the [video guide](video/README.md#native-windows) for
executable paths, logs and video troubleshooting.

## Try an incident

1. Open the incident response page. The startup script creates a local operator
   key in `.native-video/incident-owner.key`. Read that file and enter its
   value in the **Operator key** field. Keep the key private.
2. Enter an owner name and incident name, choose the drones, and create the
   incident.
3. Create a guest invitation and open the link in another browser profile or
   private window. Join with a name. A separate reviewer invitation can be
   used after the incident closes.
4. Share a location, add an annotation or send a message. Use the control
   panel to change drone state or inject a video freeze.
5. Close the incident as owner. The owner and an invited reviewer can open the
   read-only record.

The native setup binds the backend and media services to loopback, and guest
links use the address in the browser. This supports separate browser sessions
on the same machine. Access from another device requires additional network
and security configuration.

## Tests and current limits

Run the existing unit tests and TypeScript checks from the repository root:

```bat
npm.cmd test
npm.cmd run typecheck
```

During implementation, the existing test suite passed 36 tests. An independent
browser run passed 20 assertions. Those checks included video freeze and
recovery, simulator disconnection and recovery, and a selected drone's
coordinates against simulator state. A smaller three-check suite detected
separately injected video-freshness and private-message visibility defects.
The tester and its evidence are kept outside this repository.

**This is a prototype, not a secure deployment.** The MediaMTX listener is
directly accessible on loopback. That can bypass incident-scoped video access,
and active-stream revocation has not been established. Clip identity, rendered
map-position accuracy, out-of-order telemetry handling and complete incident
history also need further verification.

## Project layout

| Directory | Contents |
| --- | --- |
| `frontend/` | React interface, incident rooms, Cesium map and video player |
| `backend/` | Express API, Socket.IO, incident permissions and local event journal |
| `simulator/` | Deterministic simulated drones and docks |
| `protocol/` | Types shared by the frontend, backend and simulator |
| `video/` | MediaMTX configuration, bundled clips and Windows scripts |
| `docs/reference.md` | Starter control API, fault injection and socket protocol |

The original starter repository is
[FlytBaseAILabs/flytbase-ahc-swe-qa-hackathon](https://github.com/FlytBaseAILabs/flytbase-ahc-swe-qa-hackathon).
