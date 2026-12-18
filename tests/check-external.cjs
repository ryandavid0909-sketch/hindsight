// External-recording check through the real upload form, no captions. The recording itself is not included in the
// repository (no redistribution rights); pass its path. Expectations were written down before this script existed,
// from an earlier detector run: about 1.4–2.9 s the right rectangle is circled, about 3.5–4.9 s the left one.
// Usage: node check-external.cjs /path/to/SecondLook-Excalidraw.mp4 [page.html]
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { withPage } = require('./browser.cjs');
const where = require('./paths.cjs');
const video = process.argv[2];
if (!video) { console.error('Pass the path of the external recording.'); process.exit(2); }
const url = (process.env.APP_URL || pathToFileURL(path.resolve(process.argv[3] || where.app)).href).replace(/#.*$/, '');
withPage(async ({ command, evaluate, events }) => {
  await command('Network.enable'); await command('DOM.enable');
  const until = async (e, t = 60000) => { const end = Date.now() + t; while (Date.now() < end) { try { if (await evaluate(e)) return; } catch {} await delay(80); } throw new Error('Timed out: ' + e); };
  await command('Emulation.setDeviceMetricsOverride', { width: 1366, height: 800, mobile: false, deviceScaleFactor: 1 });
  await command('Page.navigate', { url: url + '#app' }); await until('typeof scanState !== "undefined" && scanState === "ready"');
  const { root } = await command('DOM.getDocument'); const { nodeId } = await command('DOM.querySelector', { nodeId: root.nodeId, selector: '#video-file' });
  await command('DOM.setFileInputFiles', { nodeId, files: [path.resolve(video)] });
  await evaluate('document.getElementById("caption-file").value = ""; document.getElementById("file-form").requestSubmit()');
  await until('clip.kind === "upload" && completed && scanState === "ready"');
  const marks = await evaluate('results.map(e => ({ start: +e.start.toFixed(2), end: +e.end.toFixed(2), x: +(e.box[0] + e.box[2] / 2).toFixed(3) }))');
  console.log('detected', JSON.stringify(marks));
  assert.equal(marks.length, 2, 'exactly two marks, no extra detections');
  assert.ok(Math.abs(marks[0].start - 1.4) <= 0.4 && Math.abs(marks[0].end - 2.9) <= 0.4, 'first mark near 1.4–2.9 s');
  assert.ok(Math.abs(marks[1].start - 3.5) <= 0.4 && Math.abs(marks[1].end - 4.9) <= 0.4, 'second mark near 3.5–4.9 s');
  assert.ok(marks[0].x > marks[1].x, 'right rectangle first, then left');
  await evaluate('document.getElementById("start").click()');
  await until('lesson.paused && started && !guide && lesson.currentTime > 2.9', 30000);
  assert.equal(await evaluate('strip.querySelectorAll(".card").length'), 1, 'pauses after the first erased mark with it listed');
  await evaluate('strip.querySelector(".card").click()'); await delay(300);
  const view = await evaluate('({ saved: !saved.hidden, label: document.getElementById("saved-label").textContent, red: (() => { const img = document.getElementById("saved-image"), c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight; const g = c.getContext("2d"); g.drawImage(img, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 140 && d[i] - d[i + 1] > 56 && d[i] - d[i + 2] > 45) n++; return n; })() })');
  assert.ok(view.saved && /Mark 1$/.test(view.label) && view.red > 200, `saved frame shows the red annotation: ${JSON.stringify(view)}`);
  const pausedAt = await evaluate('lesson.currentTime');
  await evaluate('document.getElementById("close-frame").click()');
  assert.equal(await evaluate('lesson.currentTime'), pausedAt, 'returns to the paused position');
  await evaluate('playButton.click()');
  await until('lesson.paused && lesson.currentTime > 4.9', 30000);
  assert.equal(await evaluate('strip.querySelectorAll(".card").length'), 2, 'resumes and pauses after the second mark');
  await evaluate('playButton.click()'); await until('lesson.ended || lesson.currentTime > lesson.duration - 0.1', 30000);
  assert.equal(await evaluate('strip.querySelectorAll(".card").length'), 2);
  assert.ok(!events.some(e => e.method === 'Runtime.exceptionThrown'));
  console.log(`Passed external recording check: ${marks.map(m => `${m.start}–${m.end} s`).join(', ')}; right then left; no captions; select, return and resume work.`);
}).catch(e => { console.error(e); process.exitCode = 1; });
