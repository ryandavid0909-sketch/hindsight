# What was tested

All browser tests drive headless Google Chrome through the DevTools protocol (`tests/browser.cjs`). They use the real page and the real file inputs, and every check is an explicit assertion. Results below are from 18 December 2026. Each suite was run against a local file, a local HTTP server and the live GitHub Pages site (`APP_URL=https://ryandavid0909-sketch.github.io/second-look/ node tests/<suite>.cjs`), each time in a fresh browser profile.

## Detector
| Check | Result |
|---|---|
| `tests/detector-probes.test.cjs`: 14 synthetic probes (200×113 frames at 10 Hz). Two marks separated by a single clear sample; a dropout inside one stroke; a slow 1.5 s stroke; a 5.1 s hold; a moving 4×4 pointer; compression-like noise; a slide cut during a mark; red held 12 s; a mark where the previous slide had red; a logo that stays across a cut; a cut with no ink. | 14/14 pass |
| Built-in lessons (4 marks each, scripted pen input): every mark found, in order, with no extras | Pass (in `check-ui.cjs`) |
| Generated geometry slide with a red badge that stays on screen: 4/4 marks, badge ignored | Pass (team's working-folder run; the slide is in `samples/`) |

**Known failing cases** (logged by the probes and listed in the app): red that appears partway through a slide and stays hides later marks until it has been there 10 s; a pointer creeping one pixel per sample is reported as a mark.

## External recording
An Excalidraw screen recording, 6.7 s at 1364×768, with no captions. A rectangle on the right is circled and erased, then one on the left. We chose this example ourselves, and it is not included in the repository. It is one example, not a classroom recording, an unbiased evaluation or a user study.

`tests/check-external.cjs` runs it through the real upload form (pass the file's path):

| Expected (written down before the test) | Measured |
|---|---|
| Right rectangle circled ≈ 1.4–2.9 s | Mark 1: 1.5–2.9 s, centre x = 0.63 |
| Left rectangle circled ≈ 3.5–4.9 s | Mark 2: 3.6–5.0 s, centre x = 0.32 |
| No other detections | 2 marks in total |
| Saved frame shows the annotation | Saved frame contains the red circle (over 200 red pixels) |
| Select, return, resume | Pauses after mark 1. Opening the mark and pressing Back returns to the same time. Continue pauses again after mark 2. |

## Player behaviour
| Suite | Checks | Result |
|---|---|---|
| `check-final.cjs` | Latest file selection always wins: a stale "Continue without captions" is withdrawn, and delayed reads are discarded. Home and Back stop playback with no play events behind the cover and focus on Try. Try always opens the 14-second lesson from 0:00. Pause status, counts and list agree when Focus hides marks. 320 px jump-to-marks button. Compare keeps zoom. Timeline numbers never overlap. Pause after every caption group (and off); a seek re-plans the next pause. One time per mark. A broken video reports a failure. Out-of-range captions warn. No leaked frame URLs. One main landmark, titles per view, focus on Forward. The cover shows the real slide before the scan ends. | 9/9 |
| `check-judge.cjs` | One-click cover start, including during a throttled scan. Stop without autoplay. Seeks respected. 4 reading paces × 5 speeds never hide an erased mark. Hide list and full screen. Partial captions. Comparing unnamed marks. Video → sample → bad SRT → VTT. 390/320 scroll. 30 dense marks without label collisions. Reduced motion. No external requests. | 14/14 |
| `check-ui.cjs` | Both chart lessons 4/4 in order. Saved-frame preview and pin, locator, zoom, previous/next, replay and Escape return. Uploads as MP4 and MediaRecorder WebM. SRT conversion. Video only. Bad and mismatched captions. Stop and rescan. Switching lessons mid-scan. 6× CPU throttle. | 13/13 in the repository (the 14th, a hash check of an older reference detector, runs only in the working folder) |
| `check-layout.cjs` | No horizontal overflow, no control under 44 px, text contrast at or above 4.5:1 (3:1 for large text). Checked at 1440, 1366, 1024, 768, 390, 375 and 320 px and at 200% zoom, on the cover, the pause, a saved frame and the open panels. Keyboard-only route. | Pass |

Every suite also asserts that no uncaught exception was thrown, and the network checks assert that no request leaves the page after it loads.

## Not tested
- Real classroom or lecture recordings
- Safari, Firefox, Edge, mobile browsers on physical devices
- Screen readers
- Recordings longer than a few seconds at 1080p or 4K
- Whether students learn more with Second Look; no study was run.
