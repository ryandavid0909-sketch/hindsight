# Second Look

**Missed what your teacher circled?** Second Look finds the red pen marks a teacher drew and erased in a lesson recording. It keeps a still of each one, numbered in order, next to the caption that was on screen.

**Live app: https://ryandavid0909-sketch.github.io/second-look/**

![Second Look paused on a lesson: the slide, the caption, and the two erased marks saved as numbered stills beside it](docs/screenshots/pause-desktop.png)

## The problem
A student who follows a recorded lesson through captions reads while the teacher talks. The teacher says "compare this point with this one", circles two places on the slide, and wipes the circles away. By the time the student has finished the sentence and looks up, the explanation is gone. Hearing students catch it, because they can watch while they listen. Students reading captions, whether deaf, hard of hearing or reading in a second language, often can't.

Second Look keeps those disappearing marks, so the student can look at them when they are ready.

## Try it
1. Open the [live app](https://ryandavid0909-sketch.github.io/second-look/) and press **Try the 14-second lesson**.
2. The lesson pauses right after the teacher erases the first two circles. Both are saved under the caption that was showing.
3. Select a saved mark to see it at full size on the slide. Use **Zoom**, **‹ ›** to compare it with the other mark, **Replay moment** to watch it being drawn, and **Back to 0:03.2** to return to where you were.
4. Press **Continue**. The lesson pauses again after each later mark.

![A saved mark open on the player, highlighted, with zoom, previous/next and replay controls](docs/screenshots/saved-desktop.png)

## Use your own recording
Press **Open your own clip**, choose an MP4 or WebM of up to 60 seconds, and optionally its captions (WebVTT or SRT). Without captions, marks are listed by time. The file is read by your browser. Nothing is uploaded, and the page makes no network requests after it loads.

It works best on recordings of still slides with one red pen mark at a time and a moment without marks at the start. Test files: [`samples/practice.mp4`](samples/practice.mp4) with [`practice.vtt`](samples/practice.vtt), and [`samples/geometry.webm`](samples/geometry.webm) with [`geometry.vtt`](samples/geometry.vtt).

## How it works
The video is sampled 10 times a second at 200 px. The detector looks for pen-red pixels and ignores red that belongs to the slide (learned at the start and after every slide change). A mark counts as erased when its red appears, stays between 0.23 and 10 seconds, and disappears. Red that keeps moving, like a pointer, is rejected. For each mark the player saves the frame with the most red, plus a crop, and files it under the caption it overlaps longest. Details: [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md).

## What was tested
See [docs/TESTING.md](docs/TESTING.md) for every check and its result. In short:
- **Built-in samples** (made by the team, scripted pen input, simulated captions): all marks found in order in automated browser tests.
- **One external recording**: an Excalidraw screen recording with two marks circled and erased. Both were found in the right order, with no extra detections. This is a single example the team chose, not an unbiased evaluation, a classroom recording or a user study.
- **Synthetic detector probes** for logos, slide changes, pointers, short gaps and long holds.
- **Layout and accessibility checks** at seven widths and 200% zoom, plus keyboard-only use. See [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md).

Not tested: real classroom recordings, Safari, Firefox, screen readers, physical phones. No study has measured whether Second Look improves learning.

## Limits
- Short recordings (up to 60 s) of still slides, red pen only.
- Red that appears partway through a slide and stays can hide marks drawn meanwhile.
- A slowly creeping red pointer can be listed as a mark. Marks drawn at the same moment merge.
- Very thin strokes in high-resolution recordings can be missed.
- Grouping by caption is by timing only. It does not prove which words a mark illustrates.

Next steps we would like to take: test on real recorded lessons with teachers' permission, support longer recordings and other pen colours, and run a small study with caption users.

## Run and build locally
No dependencies. Python 3.9+ and Node 20+; the browser tests need Google Chrome.

```sh
python3 -m http.server 8000      # then open http://localhost:8000/
python3 src/build.py             # rebuilds index.html from src/ and samples/
node tests/detector-probes.test.cjs
node tests/check-final.cjs       # and check-judge, check-ui, check-layout (headless Chrome)
```

`index.html` is a single self-contained page: the four built-in lessons, the detector (`src/detector.js`) and the player (`src/player.js`) are embedded by `src/build.py` into `src/template.html`. Set `RYZE_BROWSER` to a Chrome or Chromium binary if it is not in the default location.

## Acknowledgments and AI disclosure
Built for Ryze Hacks 2026 (Accessible Education track). The sample lessons, charts, geometry slide, recordings and captions were made for this project. The external test recording is not included, because we have not established the right to redistribute it.

AI assistance: the code, tests and documentation were written with substantial help from AI coding assistants (Anthropic's Claude Code and OpenAI Codex), directed and reviewed by the team. OpenAI's ChatGPT was used for independent reviews of the product.

No licence has been chosen yet, so all rights are reserved by the authors.
