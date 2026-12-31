# Live Incident Response

## What I built

Imagine a warehouse fire. The drone operator can see the roof and access roads, while the crew on the ground can flag a blocked entrance. I built a local incident room so the owner can bring both groups into the same map, and a reviewer can see what they shared after the incident closes. A clear picture from a frozen feed could send someone toward a route that is no longer safe. An old drone position can cause the same kind of mistake.

## How it works

1. The owner starts an incident, sets its center and chooses which simulated drones to share.
2. Guests open an invitation in a separate browser session and join with a name.
3. Selecting a drone changes the displayed details, including position and telemetry. Video plays through the incident’s WHEP route, which sets up a WebRTC stream.
4. Participants can share a location, mark a point, line or area, and send a message to everyone or to selected people.
5. The room shows the connection state. On reconnect it loads the current room snapshot. Video tries to reconnect separately and uses frame progress to judge freshness.
6. The owner closes the incident. Guests lose access to the incident API. The owner and an invited reviewer can open the saved, read-only record.

Browser checks exercised guest revocation, identity after refresh and review after restart. Direct access to the media server remains open, and ending a stream that is already playing remains unverified.

![Incident lifecycle and access changes after closure](docs/diagrams/lifecycle.png)

## Architecture

![Simulator, operator cockpit, incident backend, local journal and separate video path](docs/diagrams/architecture.png)

- I reused the React and Cesium frontend and the Express and Socket.IO backend. The simulator publishes telemetry over Socket.IO. The existing cockpit uses the control API, while the incident module handles permissions and sends room snapshots and telemetry to participants. This kept the number of services down. A backend failure affects every room, and Cesium adds work for phones.
- I kept incident events in a local append-only journal. The server can rebuild the record on restart. This avoids a database dependency for the demo, but replay costs grow with the log.
- I ran MediaMTX and FFmpeg directly on Windows to use the local setup without spending time configuring Docker or WSL. FFmpeg loops clips into MediaMTX over RTSP. The backend manages the stream paths and proxies incident WHEP setup. MediaMTX sends video over WebRTC. The launcher depends on locally installed executables. The demo uses four simulated drones and mocked participant locations.

## How I used AI agents

I mapped the requirements and set acceptance checks for the incident lifecycle, shared map, media, collaboration, history and testing. The implementation agent made the changes. I kept the browser tester separate. It had the requirements and the running app, while the maintainer applied one deliberate defect at a time. I used opaque run IDs so the tester could save its verdict before learning which defect was active.

Running the app exposed two integration issues. Valid create requests failed when the proxy rewrote the host, and video could be missing when its announcement arrived before the drone list. The implementation agent fixed both. I used Codex (gpt-6.1-terra for the assignment work) to guide implementation and test investigation, and Playwright for the browser checks.

![My decisions, the implementation agent, the independent tester and the blind test sequence](docs/diagrams/agent-testing.png)

## How the tester decides what is correct

The requirements define what users should be able to do. Simulator state gives the tester an outside reference for drone readings. Its actions provide known inputs, such as the selected drone and a message’s intended recipient. It then checks what each browser displays, including what an excluded guest can see. A passing run supports those observations for the cases exercised. For instance, matching coordinates does not establish that the map marker is drawn in the right place.

![Separate telemetry and video freshness rules with recovery paths](docs/diagrams/freshness.png)

## Independent testing results

| Level | Examples exercised |
| --- | --- |
| L1 | Create, join, leave and close an incident. Check duplicate joins and identity after refresh. |
| L2 | Switch drones, compare Drone 2’s displayed coordinates with simulator state, and observe video frame progress and recovery after a freeze. |
| L3 | Use two guest sessions to check private messages and shared points. Exercise reconnect, read-only review and restart. |

| Deliberate defect | What the tester observed |
| --- | --- |
| L2 · Wrong selected-drone heading | Selecting Drone 2 still showed the Drone 1 heading. |
| L2 · Frozen video labelled Live | The status still said Live during the injected freeze. Pixel sampling and screenshots disagreed. |
| L3 · Private message leak | A targeted message appeared in the excluded guest’s browser. |

The tester caught all three injected defects. No L1 mutation was tested. The **extended retry passed 20 assertions**. The **final focused suite passed 3 checks in 46.652 seconds** after the original code was restored. An earlier clean freeze run failed, and its repeat passed at the same picture-change threshold. TypeScript checks and 36 existing unit tests passed during implementation. Token use and API cost were not measured. See [run counts, timings, failures and retries](docs/review-evidence.md).

## Known limitations

Direct access to the local MediaMTX endpoint can bypass incident authorization. Termination of already-playing media sessions remains unverified. I used this as a local prototype. Clip identity after switching, calibrated map placement, out-of-order telemetry and complete incident history still need verification. The freeze test also produced inconsistent pixel measurements. Broader responsive, performance, long-running and accessibility checks remain open.

## Running locally

Use Windows Command Prompt with Git, Node.js 22+, MediaMTX and FFmpeg. Follow the [native video setup guide](video/README.md#native-windows) for executable setup, troubleshooting and the locally generated operator credential.

```bat
git clone https://github.com/arhantb/flytbase-incident-response.git
cd flytbase-incident-response
npm.cmd ci
powershell.exe -NoProfile -ExecutionPolicy Bypass -File video\start-native.ps1
```

| Page | Default address |
| --- | --- |
| Incident response | http://localhost:5173/incidents |
| Drone cockpit | http://localhost:5173/ |
| Simulator controls | http://localhost:4000/dashboard |

Create an incident and open its invitation in a separate browser profile. Switch drones, share a map point or send a private message. Select that drone in the control panel and inject a video freeze. Watch the status and recovery, then close the incident and review its history.

```bat
npm.cmd test
npm.cmd run typecheck
powershell.exe -NoProfile -ExecutionPolicy Bypass -File video\stop-native.ps1
```

## Two-week improvement plan

1. Protect MediaMTX and verify that closing an incident ends active streams.
2. Make video freeze and recovery checks repeatable, and verify clip identity.
3. Calibrate the map against known positions.
4. Test delayed and out-of-order telemetry across reconnects.
5. Check the full journal against a known sequence of actions.
6. Extend independent coverage, including L1 mutations.

## Design document

[Live Incident Response · Design document](https://docs.google.com/document/d/11zoAnDMGa0AqveEkpYVhqOjqyvzw1CYgeWPyjbLA85c/edit)

The four diagrams have editable [Excalidraw sources](docs/diagrams).
