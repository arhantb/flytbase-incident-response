# Independent browser test results

Counts below cover the checks in each run. Durations come from the report’s elapsed time or its start and end timestamps. Run IDs identify the original reports. Browser traces and session data stay outside this repository.

## Broader suites

| Run | Passed | Failed | Duration | Observation |
| --- | ---: | ---: | ---: | --- |
| baseline-native | 1 | 0 | 7.920 s | Inconclusive after a frontend cold-start timeout. |
| baseline-native-retry | 5 | 0 | 5.065 s | Passed after the app was ready. |
| expanded-baseline | 8 | 3 | 32.401 s | Harness assumptions about annotation text, guest closure text and reviewer entry needed correction. |
| expanded-baseline-retry | 11 | 0 | 19.711 s | The corrected assertions passed. |
| expanded-audience-baseline | 11 | 2 | 30.460 s | Invite refresh and drone selector checks needed correction. |
| expanded-audience-retry | 14 | 0 | 18.307 s | The corrected checks passed. |
| expanded-recovery-baseline | 15 | 0 | 23.901 s | Clean baseline before the heading defect. |
| expanded-recovery-confirm | 15 | 0 | 23.075 s | Second clean baseline. |
| challenge-a | 14 | 1 | 30.673 s | L2 defect. The Drone 2 heading failed to appear after selection. |
| post-challenge | 15 | 0 | 23.041 s | Heading check passed after restoration. |
| extended-fault-baseline | 20 | 0 | 71.503 s | Report records a healthy verdict for the exercised assertions. |
| extended-fault-retry | 20 | 0 | 52.388 s | Video became Stale and recovered to Live with advancing frames. Telemetry showed Disconnected during simulator outage and recovered. Drone 2’s displayed coordinates matched simulator state. |

The agent log also records a fault attempt interrupted by an unbounded request. The tester cleared faults and added a timeout before retrying.

## Focused three-check suite

The same checks looked for private-message visibility, exactly one visible entry per participant, message and point, and freeze and recovery.

| Run | Passed | Failed | Duration | Observation |
| --- | ---: | ---: | ---: | --- |
| general-1798724169069 | 2 | 1 | 40.161 s | Clean app. The label showed Stale, but the picture delta was 0.370 during freeze. Recovery was not evaluated in this run. |
| general-1798724239786 | 3 | 0 | 47.274 s | Clean repeat with the same picture-change threshold. Delta was 0 during freeze, with Disconnected shown. The picture changed again after recovery. |
| eval-clean-a | 3 | 0 | 53.384 s | Clean before the video defect. |
| eval-run-1 | 2 | 1 | 52.219 s | L2 defect. Video still showed Live during freeze. The automated picture-stop assertion failed with a delta of 0.372. |
| eval-clean-b | 3 | 0 | 44.262 s | Clean after restoration and before the privacy defect. |
| eval-run-2 | 2 | 1 | 43.867 s | L3 defect. The excluded guest saw the targeted message. |
| eval-final | 3 | 0 | 46.652 s | Final clean run after both defects were removed. |

In `eval-run-1`, the sampled picture changed according to the pixel comparison, but the two retained-frame screenshots looked alike. The report directly records the Live label during the injected freeze. The image measurement remains unresolved. No L1 defect was injected.

The browser runs exercised one Chrome configuration with isolated contexts. They do not establish clip identity, calibrated map placement, telemetry ordering, complete history coverage or media-session termination. The standalone clip comparison was suggestive and its matching threshold was uncalibrated. Token use and API cost were not measured.
