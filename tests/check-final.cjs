// Regression tests for failures found in an independent walkthrough (a stale upload opening the wrong file, playback
// continuing behind the cover, a pause message asking for hidden marks) and for the pause, status, leak and view behaviour.
// Usage: node tests/check-final.cjs [path-to-html]   (APP_URL overrides)
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { writeFile, mkdtemp, mkdir } = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { withPage } = require('./browser.cjs');

const where = require('./paths.cjs');
const clips = where.samples;
const app = process.argv[2] || where.app;
const base = (process.env.APP_URL || pathToFileURL(path.resolve(app)).href).replace(/#.*$/, '');
const log = [];
const step = (name, detail = '') => { log.push({ step: name, detail }); console.log(`ok  ${name}${detail ? ` · ${detail}` : ''}`); };

withPage(async ({ command, evaluate, key, events }) => {
  await command('Network.enable'); await command('DOM.enable'); await command('Runtime.enable');
  const until = async (expression, timeout = 30000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { try { if (await evaluate(expression)) return; } catch {} await delay(50); }
    throw new Error(`Timed out: ${expression}. Status: ${await evaluate('document.getElementById("analysis-status")?.textContent')}`);
  };
  const size = (w, h) => command('Emulation.setDeviceMetricsOverride', { width: w, height: h, mobile: w < 700, deviceScaleFactor: 1 });
  const open = async (hash = '') => { await command('Page.navigate', { url: 'about:blank' }); await delay(40); await command('Page.navigate', { url: base + hash }); await until('document.readyState === "complete" && typeof scanState !== "undefined"'); };
  const choose = async (selector, file) => {
    const { root } = await command('DOM.getDocument');
    const { nodeId } = await command('DOM.querySelector', { nodeId: root.nodeId, selector });
    await command('DOM.setFileInputFiles', { nodeId, files: file ? [file] : [] });
  };
  const scratch = await mkdtemp(path.join(process.env.RYZE_TEST_TEMP || os.tmpdir(), 'final-'));
  const oops = path.join(scratch, 'test.vtt'); await writeFile(oops, 'oops');
  const fixed = path.join(scratch, 'fixed.vtt'); await writeFile(fixed, 'WEBVTT\n\n00:00:00.300 --> 00:00:03.800\nHere.\n');
  const geometry = where.geometry, practice = path.join(clips, 'practice.mp4');
  await size(1366, 800);

  // 1. Wrong file: practice.mp4 + bad VTT → submit → choose geometry.webm → Continue without captions must not open practice.mp4.
  await open('#app'); await until('scanState === "ready"');
  await choose('#video-file', practice); await choose('#caption-file', oops);
  await evaluate('document.getElementById("file-form").requestSubmit()');
  await until('!document.getElementById("continue-without").hidden');
  await choose('#video-file', geometry);
  const afterChange = await evaluate('({ hidden: document.getElementById("continue-without").hidden, kind: clip.kind })');
  assert.deepEqual(afterChange, { hidden: true, kind: 'sample' }, 'changing the video withdraws the stale fallback');
  await evaluate('document.getElementById("continue-without").onclick?.()');   // a stale click (e.g. queued) must do nothing
  assert.equal(await evaluate('clip.kind'), 'sample');
  await evaluate('document.getElementById("file-form").requestSubmit()');   // geometry.webm + still-bad captions
  await until('!document.getElementById("continue-without").hidden');
  await evaluate('document.getElementById("continue-without").click()');
  await until('clip.kind === "upload" && completed && scanState === "ready"', 60000);
  const loaded = await evaluate('({ file: document.getElementById("lesson-file").textContent, cues: clip.cues.length, frames: results.length, ratio: results[0]?.ratio, width: lesson.videoWidth })');
  assert.match(loaded.file, /geometry\.webm/);
  assert.equal(loaded.cues, 0);
  assert.equal(loaded.frames, 4, 'four geometry marks, not practice marks');
  // Corrected VTT for the same video, then an invalid replacement, then retry: always the latest choice.
  await choose('#video-file', practice); await choose('#caption-file', fixed);
  await evaluate('document.getElementById("file-form").requestSubmit()');
  await until('clip.kind === "upload" && clip.cues.length === 1 && /practice\\.mp4/.test(document.getElementById("lesson-file").textContent) && completed && scanState === "ready"');
  await choose('#caption-file', oops);
  await evaluate('document.getElementById("file-form").requestSubmit()');
  await until('!document.getElementById("continue-without").hidden');
  assert.match(await evaluate('document.getElementById("lesson-file").textContent'), /practice\.mp4/, 'invalid replacement keeps the open lesson');
  await choose('#caption-file', fixed);
  await evaluate('document.getElementById("file-form").requestSubmit()');
  await until('document.getElementById("continue-without").hidden && clip.cues.length === 1 && completed && scanState === "ready"');
  // Delayed old read: a slow caption read for an old selection must not load after the selection changes.
  await evaluate(`(() => { const real = Blob.prototype.text; window.__slow = true; Blob.prototype.text = function () { const r = real.call(this); return window.__slow ? new Promise(ok => setTimeout(() => ok(r), 700)) : r; }; })()`);
  await choose('#video-file', geometry); await choose('#caption-file', fixed);
  await evaluate('document.getElementById("file-form").requestSubmit()');
  await delay(100);
  await choose('#video-file', practice);   // user changes mind while the old read is pending
  await delay(1200);
  assert.doesNotMatch(await evaluate('document.getElementById("lesson-file").textContent'), /geometry/, 'a delayed read for an old selection is discarded');
  await evaluate('window.__slow = false');
  step('wrong file: stale fallback withdrawn, latest selection loads (title, cues, frames), delayed old read discarded');

  // 2. Home during a queued start, during playback, during a saved frame; Back too. Nothing plays behind the cover.
  const playEvents = async () => evaluate('window.__plays');
  const watchPlays = () => evaluate('window.__plays = 0; lesson.addEventListener("play", () => { if (document.body.dataset.view !== "app") window.__plays++; })');
  await command('Emulation.setCPUThrottlingRate', { rate: 4 });
  await open('#app'); await watchPlays();
  await until('scanState === "scanning"');
  await evaluate('playButton.click()');
  await delay(80);
  await evaluate('document.getElementById("home").click()');
  await until('scanState === "ready"', 40000);
  await delay(1500);
  await command('Emulation.setCPUThrottlingRate', { rate: 1 });
  let state = await evaluate('({ view: document.body.dataset.view, t: lesson.currentTime, paused: lesson.paused, pending: pendingStart, focus: document.activeElement.textContent.trim() })');
  assert.equal(state.view, 'cover'); assert.equal(state.paused, true); assert.equal(state.t, 0); assert.equal(state.pending, false);
  assert.equal(await playEvents(), 0, 'no play event behind Home');
  assert.match(state.focus, /Try the 14-second lesson/, 'focus lands on a visible control');
  await evaluate('document.querySelector(".cta [data-go=lesson]").click()');
  await until('document.body.dataset.view === "app" && !lesson.paused');
  await delay(400);
  await evaluate('document.getElementById("home").click()');
  await delay(800);
  state = await evaluate('({ t: lesson.currentTime, paused: lesson.paused })');
  assert.equal(state.paused, true, 'Home during playback pauses');
  const frozen = state.t; await delay(600);
  assert.equal(await evaluate('lesson.currentTime'), frozen, 'time does not advance behind Home');
  await evaluate('document.querySelector(".cta [data-go=lesson]").click()');
  await until('lesson.paused && started && !guide && lesson.currentTime > 2.8');
  await evaluate('strip.querySelector(".card").click()');
  await evaluate('history.back()');
  await until('document.body.dataset.view === "cover"');
  assert.equal(await evaluate('saved.hidden && lesson.paused'), true, 'Back from a saved frame closes it and stays paused');
  // Water levels → Home → Try: the advertised sample from 0:00. Also after a private upload.
  await evaluate('history.forward()'); await until('document.body.dataset.view === "app"');
  await evaluate('document.querySelector("[data-example=water]").click()'); await until('clip.example === "water" && scanState === "ready"');
  await evaluate('document.getElementById("home").click()');
  await evaluate('document.querySelector(".cta [data-go=lesson]").click()');
  await until('clip.example === "transit" && lesson.paused && started && !guide && lesson.currentTime > 2.8', 40000);
  assert.equal(await evaluate('[...strip.querySelectorAll(".card-name")].map(n => n.textContent).join(",")'), 'Point A,Point D');
  await choose('#video-file', practice); await evaluate('document.getElementById("caption-file").value = ""; document.getElementById("file-form").requestSubmit()');
  await until('clip.kind === "upload" && scanState === "ready"');
  await evaluate('document.getElementById("home").click(); document.querySelector(".cta [data-go=lesson]").click()');
  await until('clip.example === "transit" && lesson.paused && started && !guide && lesson.currentTime > 2.8', 40000);
  assert.ok(await evaluate('lesson.currentTime < 3.6'));
  assert.equal(await playEvents(), 0);
  step('Home/Back: queued start cancelled, no play behind the cover, focus on Try; Try = Midday ridership from 0:00 after Water levels and after an upload');

  // 3. Status, counts, empty state and pause come from the same visibility. 0.5×, Focus on, 300 wpm.
  await open('#app'); await until('scanState === "ready"');
  await evaluate(`speed.value = '0.5'; speed.dispatchEvent(new Event('change')); focusMode.click(); pace.value = '300'; pace.dispatchEvent(new Event('change'))`);
  await evaluate('document.getElementById("start").click()');
  await until('lesson.currentTime > 3.4', 20000);
  await delay(300);
  const f = await evaluate('({ status: statusLine.textContent, counts: counts.textContent, cards: strip.querySelectorAll(".card").length, empty: strip.textContent, button: [...strip.querySelectorAll("button")].map(b => b.textContent).join("|") })');
  assert.equal(f.cards, 0);
  assert.doesNotMatch(f.status, /both marks|Select one/, `status never asks for a missing mark: ${f.status}`);
  assert.match(f.counts, /^0 saved · .*2 hidden by Focus$/);
  assert.match(f.empty, /2 erased marks hidden by Focus/);
  assert.doesNotMatch(f.empty, /Nothing erased yet/);
  assert.match(f.button, /Show these 2/);
  await evaluate('lesson.pause()');
  await evaluate('[...strip.querySelectorAll("button")].find(b => /Show these/.test(b.textContent)).focus()');
  await key('Enter', 'Enter', 13);
  await until('strip.querySelectorAll(".card").length === 2');
  assert.equal(await evaluate('document.activeElement.dataset.mark'), '1', 'keyboard activation lands on the first revealed mark');
  assert.doesNotMatch(await evaluate('strip.textContent'), /Point B|Point C/, 'no future marks revealed');
  // One mark visible under Focus: message counts one.
  await open('#app'); await until('scanState === "ready"');
  await evaluate(`focusMode.click(); pace.value = '300'; pace.dispatchEvent(new Event('change')); document.getElementById("start").click()`);
  await until('lesson.paused && started && !guide && lesson.currentTime > 1', 20000);
  const one = await evaluate('({ status: statusLine.textContent, cards: strip.querySelectorAll(".card").length })');
  assert.equal(one.cards, 1); assert.match(one.status, /1 mark was just erased/);
  step('Focus: 0 and 1 visible give matching status, counts and actions; Show these 2 by keyboard reveals only erased marks');

  // 4. Mobile 320×640: the pair is discoverable without shrinking controls; compare in place keeps zoom; tick labels never overlap.
  await size(320, 640); await open('#app'); await until('scanState === "ready"');
  await evaluate('scrollTo(0,0); document.getElementById("start").click()');
  await until('lesson.paused && started && !guide && lesson.currentTime > 2.8'); await delay(900);
  assert.equal(await evaluate('!document.getElementById("jump").hidden'), true, 'jump pill shown when the pair is below the fold');
  const jumpRect = await evaluate('(() => { const r = document.getElementById("jump").getBoundingClientRect(); return { h: r.height, right: r.right }; })()');
  assert.ok(jumpRect.h >= 43.5 && jumpRect.right <= 320);
  await evaluate('document.getElementById("jump").click()'); await delay(900);
  const vis = await evaluate('(() => { const r = strip.querySelector(".cards").getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight, focus: document.activeElement.dataset.mark }; })()');
  assert.ok(vis.bottom <= vis.h + 1 && vis.focus === '1', JSON.stringify(vis));
  await size(1366, 800); await open('#app'); await until('scanState === "ready"');
  await evaluate('document.getElementById("start").click()'); await until('lesson.paused && started && !guide && lesson.currentTime > 2.8');
  await evaluate('strip.querySelector(".card").click(); document.getElementById("crop").click(); document.getElementById("next").click()');
  const cmp = await evaluate('({ zoomed: saved.classList.contains("zoomed"), label: document.getElementById("saved-label").textContent, caption: caption.textContent, back: document.getElementById("close-label").textContent, tick: document.querySelector("#ticks .tick.on .num")?.textContent })');
  assert.deepEqual([cmp.zoomed, /Mark 2$/.test(cmp.label), /Compare this point/.test(cmp.caption), cmp.back, cmp.tick], [true, true, true, 'Back to 0:03.2', '2']);
  const labels = await evaluate('[...document.querySelectorAll("#ticks .tick:not(.crowded) .num")].map(n => { const r = n.getBoundingClientRect(); return [r.left, r.right]; })');
  assert.ok(labels.every((r, i) => i === 0 || r[0] >= labels[i - 1][1] - 0.5), `tick labels do not overlap ${JSON.stringify(labels)}`);
  step('320×640 jump to the pair (44 px, focus on mark 1); compare keeps zoom, caption and return time; tick labels separate');

  // Unnamed uploads get distinct names (practice marks 1 and 2 are both in the centre third).
  await choose('#video-file', practice); await evaluate('document.getElementById("caption-file").value = ""; document.getElementById("file-form").requestSubmit()');
  await until('clip.kind === "upload" && scanState === "ready"');
  await evaluate('lesson.currentTime = 3.5'); await until('strip.querySelectorAll(".card").length === 2');
  const unnamed = await evaluate('[...strip.querySelectorAll(".card-name")].map(n => n.textContent)');
  assert.notEqual(unnamed[0], unnamed[1], JSON.stringify(unnamed));
  assert.ok(unnamed.every(n => !/Point [A-D]/.test(n)));
  step('unnamed upload marks have distinct position names', unnamed.join(' / '));

  // 5. Pause after every caption group by default; the setting turns all automatic pauses off.
  await size(1366, 800); await open('#app'); await until('scanState === "ready"');
  assert.equal(await evaluate('hold.checked'), true, 'pausing after erased marks is on by default');
  await evaluate('document.getElementById("start").click()');
  await until('lesson.paused && started && lesson.currentTime > 2.8');
  assert.match(await evaluate('statusLine.textContent'), /^Paused: 2 marks were just erased/);
  const stops = [];
  for (let i = 0; i < 2; i += 1) {
    const before = await evaluate('lesson.currentTime');
    await evaluate('playButton.click()');
    await until(`lesson.paused && lesson.currentTime > ${before + 0.3}`, 20000);
    stops.push(await evaluate('({ t: +lesson.currentTime.toFixed(2), status: statusLine.textContent, cards: strip.querySelectorAll(".card").length })'));
  }
  const ends = await evaluate('results.map(e => e.end).sort((a, b) => a - b)');
  assert.ok(stops[0].t >= ends[2] && stops[0].t - ends[2] < 0.4 && stops[0].cards === 3, JSON.stringify(stops[0]));
  assert.ok(stops[1].t >= ends[3] && stops[1].t - ends[3] < 0.4 && stops[1].cards === 4, JSON.stringify(stops[1]));
  assert.match(stops[0].status, /^Paused: 1 mark was just erased/);
  // The clock and the label name the mark on screen, with one time per mark (its erase time).
  await evaluate('strip.querySelector(".card").click()');
  const shown = await evaluate('({ clock: document.getElementById("clock-time").textContent, label: document.getElementById("saved-label").textContent, sub: strip.querySelector(".card-sub").textContent })');
  assert.equal(shown.clock, 'Mark 1 of 4');
  assert.equal(shown.label, `Erased ${shown.sub.replace('Erased at ', '')} · Mark 1`);
  await evaluate('document.getElementById("close-frame").click()');
  // Off: a full run with no automatic pause.
  await evaluate('hold.click(); document.getElementById("restart").click()');
  await until('lesson.ended || (lesson.paused && lesson.currentTime > 13)', 30000);
  assert.ok(await evaluate('lesson.currentTime > 13'), 'with the setting off the lesson plays through');
  // A seek forward while playing re-plans the next stop instead of pausing at once.
  await evaluate('hold.click(); lesson.currentTime = 0; playButton.click()');
  await until('!lesson.paused && lesson.currentTime > 0.3');
  await evaluate('lesson.currentTime = 6');
  await delay(900);
  assert.equal(await evaluate('lesson.paused'), false, 'seeking past a planned stop does not pause instantly');
  await until('lesson.paused', 20000);
  assert.ok(Math.abs(await evaluate('lesson.currentTime') - (ends[3] + 0.08)) < 0.35, 'next stop is after the next erased mark');
  step('pauses after each caption group by default (3.0 s, then each later mark), off plays through, seek re-plans; saved view shows one time per mark', stops.map(x => x.t).join(' / '));

  // 6. A broken video says so; out-of-range captions keep their warning; the clean still is released on switch.
  const broken = path.join(scratch, 'broken.mp4'); await writeFile(broken, 'not a video at all');
  await choose('#video-file', broken); await evaluate('document.getElementById("caption-file").value = ""; document.getElementById("file-form").requestSubmit()');
  await until('scanState === "failed" || scanState === "stopped"', 20000);
  const fail = await evaluate('({ state: scanState, status: statusLine.textContent })');
  assert.equal(fail.state, 'failed'); assert.match(fail.status, /could not be opened/);
  const late = path.join(scratch, 'late.vtt'); await writeFile(late, 'WEBVTT\n\n08:20.000 --> 08:30.000\nToo late.\n');
  await choose('#video-file', practice); await choose('#caption-file', late);
  await evaluate('document.getElementById("file-form").requestSubmit()');
  await until('clip.kind === "upload" && completed && scanState === "ready"');
  assert.match(await evaluate('statusLine.textContent'), /captions all fall outside this video’s length/);
  await evaluate(`(() => { window.__made = new Set(); window.__gone = new Set(); const c = URL.createObjectURL, r = URL.revokeObjectURL;
    URL.createObjectURL = b => { const u = c.call(URL, b); __made.add(u); return u; }; URL.revokeObjectURL = u => { __gone.add(u); return r.call(URL, u); }; })()`);
  for (const example of ['water', 'geometry', 'transit']) {
    await evaluate(`document.querySelector('[data-example=${example}]').click()`); await until(`clip.example === "${example}" && scanState === "ready"`, 40000);
  }
  const leak = await evaluate('(() => { const live = new Set([...strip.querySelectorAll("img")].map(i => i.src).concat(results.flatMap(e => [e.image, e.crop]), [results.clean, clip.url])); return [...__made].filter(u => !__gone.has(u) && !live.has(u)).length; })()');
  assert.equal(leak, 0, 'every frame URL from earlier lessons is released');
  step('broken video reports failure; out-of-range captions warn after the scan; no leaked frame URLs across 3 switches');

  // 7. Views: one main landmark per view, titles follow the view, Forward lands on the lesson heading; cover shows the real slide early.
  await open();
  assert.equal(await evaluate('[...document.querySelectorAll("main")].filter(m => m.offsetParent !== null || getComputedStyle(m).display !== "none").length'), 1);
  assert.match(await evaluate('document.title'), /^Second Look/);
  await evaluate('document.querySelector(".cta [data-go=lesson]").click()');
  await until('document.body.dataset.view === "app"');
  assert.equal(await evaluate('document.title'), 'Midday ridership · Second Look');
  await evaluate('history.back()'); await until('document.body.dataset.view === "cover"');
  await evaluate('history.forward()'); await until('document.body.dataset.view === "app"');
  assert.equal(await evaluate('document.activeElement.id'), 'lesson-label');
  await command('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__order = []; for (const n of ["secondlook:first", "secondlook:scanned"]) document.addEventListener(n, () => __order.push(n));' });
  await open();
  await until('__order.includes("secondlook:scanned")', 30000);
  assert.deepEqual(await evaluate('__order'), ['secondlook:first', 'secondlook:scanned'], 'the real slide is shown before the scan finishes');
  assert.match(await evaluate('document.getElementById("scene-note").textContent'), /real result/);
  step('one main landmark, view titles, Forward focuses the lesson heading; cover shows the real slide while scanning');

  assert.ok(!events.some(e => e.method === 'Runtime.exceptionThrown'), 'no uncaught exceptions');
  assert.equal(events.filter(e => e.method === 'Network.requestWillBeSent' && /^https?:/.test(e.params.request.url) && !/^https?:\/\/127\.0\.0\.1/.test(e.params.request.url)).length, 0);
  step('no uncaught exceptions and no external requests');
  await mkdir(where.logs('logs-final'), { recursive: true });
  await writeFile(path.join(where.logs('logs-final'), 'check-final-result.json'), JSON.stringify({ app: path.basename(app), when: new Date().toISOString(), steps: log }, null, 2));
  console.log(`Passed ${log.length} regression checks.`);
}).catch(error => { console.error(error); process.exitCode = 1; });
