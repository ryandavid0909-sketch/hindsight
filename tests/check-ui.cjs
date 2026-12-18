// Browser test of the whole player: one-click guided start, all four marks of both chart lessons in order, saved-frame
// preview, zoom, compare and return, uploads (MP4, WebM, SRT, video only, bad captions), scan stop and slow devices.
// Usage: node tests/check-ui.cjs [path-to-html]
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { readFile, writeFile, mkdtemp } = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { withPage } = require('./browser.cjs');
const { parseCaptions, associateCue } = require(require('./paths.cjs').captionHelpers);

const where = require('./paths.cjs');
const clipFolder = where.samples;
const app = process.argv[2] || where.app;
const log = [];
const step = (name, detail = '') => { log.push({ step: name, detail }); console.log(`ok  ${name}${detail ? ` · ${detail}` : ''}`); };

function measure(expected, actual) {
  const matched = new Set();
  const order = [];
  for (const item of actual) {
    const [left, top, width, height] = item.box;
    const center = [left + width / 2, top + height / 2];
    const index = expected.findIndex((reference, index) => !matched.has(index) &&
      Math.abs(reference.start - item.start) <= 0.37 && Math.abs(reference.end - item.end) <= 0.27 &&
      Math.hypot(reference.center[0] - center[0], reference.center[1] - center[1]) <= 0.082);
    if (index < 0) continue;
    matched.add(index);
    order.push(index);
  }
  return { tp: matched.size, fp: actual.length - matched.size, fn: expected.length - matched.size,
    order: order.map(index => expected[index].label), correctOrder: order.every((value, index) => index === 0 || value > order[index - 1]) };
}

withPage(async ({ command, evaluate, key, events }) => {
  if (where.repo) console.log('skip frozen detector hash (the published repository ships only the current detector)');
  else {
    const originalHash = await readFile(path.join(clipFolder, 'frozen-detector.sha256'), 'utf8');
    assert.equal(createHash('sha256').update(await readFile(path.join(__dirname, 'detector.js'))).digest('hex'), originalHash);
    step('frozen detector hash unchanged');
  }
  await command('Network.enable');
  await command('Emulation.setDeviceMetricsOverride', { width: 1366, height: 800, mobile: false, deviceScaleFactor: 1 });
  const base = process.env.APP_URL || pathToFileURL(path.resolve(app)).href;
  await command('Page.navigate', { url: base.includes('#') ? base : `${base}#app` });   // #app opens the player directly (the cover is tested in check-judge.cjs)
  async function until(expression, timeout = 25000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return;
      await delay(80);
    }
    throw new Error(`Timed out: ${expression}. Status: ${await evaluate('document.querySelector("#analysis-status")?.textContent')}`);
  }
  const cards = () => evaluate('[...strip.querySelectorAll(".card")].map(card => card.dataset.mark).join(",")');
  await until('document.readyState === "complete" && typeof completed !== "undefined"');
  await command('DOM.enable');
  async function chooseFiles(pairs) {
    const { root } = await command('DOM.getDocument');
    for (const [selector, file] of pairs) {
      const { nodeId } = await command('DOM.querySelector', { nodeId: root.nodeId, selector });
      await command('DOM.setFileInputFiles', { nodeId, files: file ? [file] : [] });
    }
  }

  // 1. One click: the sample scans on load; the start button plays and pauses on the first pair.
  await until('completed && scanState === "ready"');
  assert.equal(await cards(), '');
  assert.match(await evaluate('document.getElementById("start-label").textContent'), /Watch the 14-second lesson/);
  await evaluate('document.getElementById("start").focus(); document.getElementById("start").click()');
  await until('lesson.paused && lesson.currentTime > 2.8 && !guide', 15000);
  const guided = await evaluate('({ time: lesson.currentTime, cards: [...strip.querySelectorAll(".card")].map(c => c.dataset.mark).join(","), focus: document.activeElement.dataset.mark, status: document.getElementById("analysis-status").textContent, caption: strip.querySelector(".cue-text")?.textContent })');
  assert.ok(guided.time < 3.82, 'paused within the first caption');
  assert.equal(guided.cards, '1,2');
  assert.equal(guided.focus, '1');
  assert.match(guided.status, /Paused: 2 marks were just erased/);
  assert.equal(await evaluate('document.getElementById("play-label").textContent'), 'Continue');
  assert.deepEqual(await evaluate('({ poster: document.getElementById("start").hidden, restart: document.getElementById("restart").disabled })'), { poster: true, restart: false }, 'restart is a secondary transport control');
  assert.equal(await evaluate('lesson.controls'), false, 'no native controls over the slide');
  assert.match(guided.caption, /Compare this point/);
  const ticks = await evaluate(`(() => { const d = lesson.duration; return { nums: [...document.querySelectorAll("#ticks .tick")].map(t => t.textContent).join(","),
    aligned: [...document.querySelectorAll("#ticks .tick")].every((t, i) => Math.abs(parseFloat(t.style.left) - visibleOrder[i].start / d * 100) < 0.01) }; })()`);
  assert.deepEqual(ticks, { nums: '1,2', aligned: true }, 'timeline shows ticks for revealed marks only, at their real start times');
  step('one click plays and pauses with the first ordered pair', `t=${guided.time.toFixed(2)} s`);

  const measurements = [];
  for (const sample of ['transit', 'water']) {
    const expected = JSON.parse(await readFile(path.join(where.fixtures, `${sample}.json`), 'utf8'));
    const started = Date.now();
    await evaluate(`document.querySelector('[data-example=${sample}]').click()`);
    if (sample === 'water') await until('scanState === "scanning"');
    await until('completed && scanState === "ready"');
    const milliseconds = Date.now() - started;
    const captured = await evaluate(`results.map(event => ({
      start: event.start, end: event.end, peak: event.peak, box: event.box,
      cue: matchCue(event).cue?.id, overlaps: matchCue(event).overlaps
    }))`);
    const metrics = measure(expected, captured);
    measurements.push({ sample, ...metrics, milliseconds, actual: captured });
    const precision = metrics.tp / (metrics.tp + metrics.fp);
    const recall = metrics.tp / expected.length;
    assert.ok(precision >= .8 && recall >= .75 && metrics.correctOrder);
    assert.equal(captured.filter(({ cue }) => cue === 1).length, 2);
    assert.equal(captured.filter(({ overlaps }) => overlaps).length, 3);
    if (sample === 'water') assert.equal(await cards(), '', 'switching lessons resets revealed marks');

    await evaluate('lesson.pause(); lesson.currentTime = 3.75');
    await until('strip.querySelectorAll(".card").length === 2');
    if (sample === 'water') {
      // Pace never removes an erased mark by default; only the optional focus filter applies it.
      await evaluate(`pace.value = '300'; pace.dispatchEvent(new Event('change'));`);
      assert.equal(await evaluate('strip.querySelectorAll(".card").length'), 2, 'pace alone never hides an erased mark');
      await evaluate(`focusMode.click()`);
      assert.equal(await evaluate('strip.querySelectorAll(".card").length'), 1, 'focus at 300 wpm keeps one mark');
      await evaluate(`focusMode.click(); pace.value = '180'; pace.dispatchEvent(new Event('change'));`);
      assert.equal(await evaluate('strip.querySelectorAll(".card").length'), 2);
    }
    const crops = await evaluate('[...strip.querySelectorAll(".card img")].map(img => ({ ok: img.complete && img.naturalWidth > 100, ratio: img.naturalWidth / img.naturalHeight }))');
    assert.ok(crops.every(crop => crop.ok && Math.abs(crop.ratio - 4 / 3) < 0.02), 'detail crops decoded at 4:3');
    await evaluate('showAll.click()');
    assert.equal(await evaluate('document.querySelectorAll(".card").length'), 4);
    // Show on the slide: a paused hover previews the saved frame without moving the playhead; hover during playback does nothing.
    const hover = (type, n) => evaluate(`strip.querySelectorAll(".card")[${n}].dispatchEvent(new PointerEvent("${type}", { pointerType: "mouse" }))`);
    await hover('pointerenter', 1);
    assert.deepEqual(await evaluate('({ shown: !saved.hidden, pinned, transport: !transport.hidden, t: Math.round(lesson.currentTime * 100) / 100 })'),
      { shown: true, pinned: false, transport: true, t: 3.75 });
    assert.match(await evaluate('document.getElementById("saved-label").textContent'), /^Erased 0:0\d\.\d · Mark 2 · preview$/);
    await hover('pointerleave', 1);
    assert.equal(await evaluate('saved.hidden'), true);
    await evaluate('lesson.play()');
    await until('!lesson.paused');
    await hover('pointerenter', 0);
    assert.equal(await evaluate('saved.hidden'), true, 'no hover preview during playback');
    await hover('pointerleave', 0);
    await evaluate('lesson.pause(); lesson.currentTime = 3.75');
    await until('lesson.paused && !lesson.seeking && Math.abs(lesson.currentTime - 3.75) < .01');
    // Pinned view by keyboard: same caption bar, saved-frame label, author source, locator tag, playhead untouched.
    await evaluate('document.querySelector(".card").focus()');
    await key('Enter', 'Enter', 13);
    const view = await evaluate(`({ focus: document.activeElement.id, shown: !saved.hidden, pinned, bar: !savedbar.hidden, transport: !transport.hidden && playButton.hidden && !document.getElementById("close-frame").hidden && /^Back to 0:03\.[78]$/.test(document.getElementById("close-label").textContent),
      tick: document.querySelector("#ticks .tick.on .num")?.textContent, state: document.getElementById("clock-state").textContent,
      label: document.getElementById("saved-label").textContent, caption: caption.textContent, desc: savedDesc.textContent,
      tag: document.getElementById("locator-tag").textContent, t: lesson.currentTime, img: document.getElementById("saved-image").naturalWidth,
      pressed: document.querySelector(".card").getAttribute("aria-pressed") })`);
    assert.equal(view.focus, 'saved');
    assert.ok(view.shown && view.pinned && view.bar && view.transport);
    assert.match(view.label, /^Erased 0:0\d\.\d · Mark 1$/);
    assert.equal(view.tick, '1', 'the selected mark is highlighted on the timeline');
    assert.equal(view.state, 'Saved frame', 'the player says it is showing a saved instant');
    assert.match(view.caption, /Compare this point/, 'caption bar keeps the paused position’s caption');
    assert.match(view.desc, /Written by the lesson’s author/);
    assert.match(view.tag, /^1 · Point [A-D]$/);
    assert.equal(view.pressed, 'true');
    assert.ok(Math.abs(view.t - 3.75) < .01, 'opening a saved frame does not move the playhead');
    const loc = await evaluate(`(() => { const box = document.getElementById("frame-box").getBoundingClientRect(), l = document.getElementById("locator").getBoundingClientRect(), [x, y, w, h] = selected.box;
      return { outside: l.left <= box.left + x * box.width && l.top <= box.top + y * box.height && l.right >= box.left + (x + w) * box.width && l.bottom >= box.top + (y + h) * box.height,
        inside: l.left >= box.left - 1 && l.right <= box.right + 1 && l.top >= box.top - 1 && l.bottom <= box.bottom + 1 }; })()`);
    assert.ok(loc.outside && loc.inside, `locator surrounds the mark within the frame ${JSON.stringify(loc)}`);
    await evaluate('document.getElementById("crop").click()');
    assert.equal(await evaluate('saved.classList.contains("zoomed") && document.getElementById("crop").getAttribute("aria-pressed")'), 'true');
    await evaluate('document.getElementById("next").click()');
    assert.match(await evaluate('document.getElementById("saved-label").textContent'), /Mark 2$/);
    assert.equal(await evaluate('saved.classList.contains("zoomed")'), true, 'comparing marks keeps the zoom level (compare in place)');
    await evaluate('document.getElementById("crop").click()');
    await evaluate('saved.focus()');
    await key('ArrowLeft', 'ArrowLeft', 37);
    assert.match(await evaluate('document.getElementById("saved-label").textContent'), /Mark 1$/);
    assert.ok(Math.abs(await evaluate('lesson.currentTime') - 3.75) < .01);
    await evaluate('document.getElementById("replay").click()');
    await until('Boolean(replay)');
    await until('!replay && Math.abs(lesson.currentTime - 3.75) < .05 && lesson.paused');
    assert.equal(await evaluate('document.activeElement.dataset.mark'), '1');
    await evaluate('document.querySelector(".card").click()');
    await evaluate('document.getElementById("crop").click()');
    await key('Escape', 'Escape', 27);
    await until('saved.hidden');
    assert.equal(await evaluate('document.activeElement.dataset.mark'), '1');
    assert.deepEqual(await evaluate('({ zoomed: saved.classList.contains("zoomed"), transport: !transport.hidden && !playButton.hidden, bar: !savedbar.hidden, on: document.querySelectorAll("#ticks .tick.on").length })'), { zoomed: false, transport: true, bar: false, on: 0 }, 'zoom cleared and transport restored');
    assert.ok(Math.abs(await evaluate('lesson.currentTime') - 3.75) < .01, 'Escape returns to the exact paused position');
    await evaluate('showAll.click()');
    step(`${sample}: 4/4 matched in order, pair under caption 1, pace filter, saved-frame preview/pin, locator, zoom, prev/next, replay and Escape return`, `${metrics.order.slice(0, 2).join(' then ')} · ${milliseconds} ms`);
  }

  // Full playback lists all four detections by default; the optional focus filter (180 wpm) keeps three.
  await evaluate('lesson.currentTime = 13.9');
  await until('strip.querySelectorAll(".card").length === 4');
  await evaluate('focusMode.click()');
  assert.equal(await evaluate('strip.querySelectorAll(".card").length'), 3);
  assert.match(await evaluate('document.getElementById("strip-note").textContent'), /1 erased mark hidden by Focus/);
  await evaluate('focusMode.click()');
  assert.equal(await evaluate('strip.querySelectorAll(".card").length'), 4);
  step('full playback lists all 4 marks by default; optional focus filter keeps 3');

  await evaluate('lesson.currentTime = 0; hold.checked = true;');
  await until('!lesson.seeking && lesson.currentTime === 0');
  await evaluate('lesson.play()');
  // "Pause after marks are erased" (on by default) stops right after the last erase of the first caption group.
  await until('lesson.paused && lesson.currentTime > 1');
  const stop = await evaluate('(() => { const cue = matchCue(results.slice().sort((a, b) => a.end - b.end)[0]).cue; const end = Math.max(...results.filter(e => matchCue(e).cue === cue).map(e => e.end)); return { t: lesson.currentTime, end }; })()');
  assert.ok(stop.t >= stop.end && stop.t - stop.end < 0.4, `paused just after the first group: ${JSON.stringify(stop)}`);
  await evaluate('hold.checked = true');   // back to the default (on)
  await evaluate('document.getElementById("toggle").click()');
  assert.equal(await evaluate('document.getElementById("mark-results").hidden'), true);
  assert.equal(await evaluate('document.getElementById("toggle").getAttribute("aria-expanded")'), 'false');
  await evaluate('document.getElementById("toggle").click()');
  step('pause at recovered mark and hide/show marks');

  // Uploads: the Practice clip through the real file inputs, MP4 and MediaRecorder WebM.
  const practice = JSON.parse(await readFile(path.join(where.fixtures, 'practice.json'), 'utf8'));
  for (const file of ['practice.mp4', 'practice.webm']) {
    await chooseFiles([['#video-file', path.join(clipFolder, file)], ['#caption-file', path.join(clipFolder, 'practice.vtt')]]);
    await evaluate('document.getElementById("file-form").requestSubmit()');
    await until('document.getElementById("lesson-label").textContent === "Your clip" && scanState === "scanning"');
    await until('completed && scanState === "ready"');
    const detected = await evaluate('results.map(event => ({ start: event.start, end: event.end, box: event.box, cue: matchCue(event).cue?.id }))');
    const metrics = measure(practice, detected);
    assert.equal(metrics.tp, 4);
    assert.equal(metrics.fp, 0);
    assert.deepEqual(metrics.order.slice(0, 2), ['C', 'B']);
    assert.equal(detected.filter(({ cue }) => cue === 1).length, 2);
    await evaluate('lesson.currentTime = 3.6');
    await until('strip.querySelectorAll(".card").length === 2');
    const label = await evaluate('strip.querySelector(".card").getAttribute("aria-label") + " " + strip.textContent');
    assert.match(label, /Mark \d+, (Top|Middle|Bottom|Center)/);
    assert.doesNotMatch(label, /point [A-D]|author/i);
    await evaluate('strip.querySelector(".card").click()');
    const uploadDesc = await evaluate('savedDesc.textContent + " " + document.getElementById("locator-tag").textContent');
    assert.match(uploadDesc, /Red mark in the .* of the frame.*Position and timing only/);
    assert.doesNotMatch(uploadDesc, /point [A-D]|author/i);
    assert.equal(await evaluate('document.getElementById("locator-tag").textContent'), '1');
    await key('Escape', 'Escape', 27);
    await until('saved.hidden');
    step(`upload ${file}: 4/4, C then B under the first caption, position-only descriptions`);
  }

  // Recovery states: missing file, bad WebVTT then a valid retry, a caption file that misses the video.
  const scratch = await mkdtemp(path.join(process.env.RYZE_TEST_TEMP || os.tmpdir(), 'ui-files-'));
  // Local SRT: the same Practice captions converted to SubRip give the same cues and the same 4/4 result.
  const vtt = await readFile(path.join(clipFolder, 'practice.vtt'), 'utf8');
  const srt = vtt.replace(/^WEBVTT[^\n]*\n+/, '').split(/\n{2,}/).filter(Boolean).map((block, i) => `${i + 1}\n${block.replace(/(\d\d):(\d\d)\.(\d{3})/g, (m, a, b, c) => `00:${a}:${b},${c}`)}`).join('\n\n') + '\n';
  const srtFile = path.join(scratch, 'practice.srt');
  await writeFile(srtFile, srt);
  const vttCues = await evaluate(`JSON.stringify(parseCaptions(${JSON.stringify(vtt)}).map(c => [c.start, c.end, c.text]))`);
  await chooseFiles([['#video-file', path.join(clipFolder, 'practice.mp4')], ['#caption-file', srtFile]]);
  await evaluate('document.getElementById("file-form").requestSubmit()');
  await until('document.getElementById("lesson-label").textContent === "Your clip" && scanState === "scanning"');
  await until('completed && scanState === "ready"');
  assert.equal(await evaluate('JSON.stringify(clip.cues.map(c => [c.start, c.end, c.text]))'), vttCues, 'SRT cues equal the WebVTT cues');
  assert.equal(measure(practice, await evaluate('results.map(event => ({ start: event.start, end: event.end, box: event.box, cue: matchCue(event).cue?.id }))')).tp, 4);
  step('local SRT captions convert to the same cues and the same 4/4 result');
  const bad = path.join(scratch, 'bad.vtt'), late = path.join(scratch, 'late.vtt');
  await writeFile(bad, 'Not captions\n\n00:01.000 --> 00:02.000\nHello');
  await writeFile(late, 'WEBVTT\n\n01:00.000 --> 01:05.000\nThese captions start after the clip ends.');
  // No caption file: the video opens for timeline review (marks by time). A broken caption file asks first and keeps the lesson.
  await chooseFiles([['#video-file', path.join(clipFolder, 'practice.mp4')]]);
  await evaluate('document.getElementById("caption-file").value = ""');
  await evaluate('document.getElementById("file-form").requestSubmit()');
  await until('completed && scanState === "ready" && clip.cues.length === 0');
  assert.equal(await evaluate('document.getElementById("file-error").textContent'), '');
  assert.equal(await evaluate('document.getElementById("focus-row").hidden'), true, 'reading controls hidden without captions');
  await chooseFiles([['#video-file', path.join(clipFolder, 'practice.mp4')], ['#caption-file', bad]]);
  await evaluate('document.getElementById("file-form").requestSubmit()');
  await until('/WebVTT \\(\\.vtt\\) or SRT/.test(document.getElementById("file-error").textContent)');
  assert.equal(await evaluate('document.getElementById("continue-without").hidden'), false, 'offers to continue without captions');
  assert.equal(await evaluate('results.length'), 4, 'a bad caption file leaves the current lesson intact');
  await chooseFiles([['#video-file', path.join(clipFolder, 'practice.mp4')], ['#caption-file', late]]);
  await evaluate('document.getElementById("file-form").requestSubmit()');
  await until('completed && scanState === "ready" && clip.cues.length === 1');
  assert.equal(await evaluate('document.getElementById("file-error").textContent'), '');
  await evaluate('lesson.currentTime = 13.9');
  await until('strip.querySelectorAll(".card").length === 4');
  assert.match(await evaluate('strip.textContent'), /No matching caption/, 'marks without a matching caption are listed by time, never hidden');
  assert.equal(await evaluate('strip.querySelectorAll(".group").length'), 4, 'uncued marks are not merged');
  step('video without captions, bad caption file with continue option, mismatched captions list marks by time');

  // Interrupt and rescan; switch lessons mid-scan without stale frames.
  await evaluate(`document.querySelector('[data-example=transit]').click()`);
  await until('scanState === "scanning" && progress.value > 5');
  await evaluate('document.getElementById("cancel").click()');
  await until('scanState === "stopped"');
  assert.match(await evaluate('document.getElementById("analysis-status").textContent'), /Scan stopped/);
  assert.equal(await evaluate('analyzeButton.hidden'), false);
  await evaluate('analyzeButton.click()');
  await until('completed && scanState === "ready"');
  await evaluate('analyzeButton.click(); document.querySelector("[data-example=water]").click()');
  await until('completed && scanState === "ready"');
  const switched = await evaluate('results.map(event => ({ start: event.start, end: event.end, box: event.box }))');
  const water = JSON.parse(await readFile(path.join(where.fixtures, 'water.json'), 'utf8'));
  assert.equal(measure(water, switched).tp, 4, 'only frames from the newly selected lesson');
  step('stop scan, scan again and switch lessons mid-scan');

  // Slow device: throttle the CPU, confirm honest progress and no premature success.
  await command('Emulation.setCPUThrottlingRate', { rate: 6 });
  await evaluate(`document.querySelector('[data-example=transit]').click()`);
  await evaluate('document.getElementById("start").click()');
  await until('scanState === "scanning" && progress.value > 20', 60000);
  assert.equal(await evaluate('playButton.getAttribute("aria-busy")'), 'true');
  assert.match(await evaluate('document.getElementById("play-label").textContent'), /^Scanning \d+%$/);
  assert.equal(await evaluate('lesson.paused && strip.querySelectorAll(".card").length === 0'), true);
  await until('lesson.paused && lesson.currentTime > 2.8 && completed && !guide', 90000);
  assert.equal(await cards(), '1,2');
  await command('Emulation.setCPUThrottlingRate', { rate: 1 });
  step('6x CPU throttle: start waits for the real scan, then pauses on the pair');

  // Narrow layouts: no horizontal overflow; at 390×844 the pair and the video share the screen.
  for (const [width, height] of [[1366, 800], [768, 1024], [390, 844], [360, 800], [320, 640]]) {
    await command('Emulation.setDeviceMetricsOverride', { width, height, mobile: width < 700, deviceScaleFactor: 1 });
    await delay(250);
    const viewport = await evaluate('({ width: innerWidth, documentWidth: document.documentElement.scrollWidth })');
    assert.equal(viewport.width, width);
    assert.ok(viewport.documentWidth <= width, `no horizontal overflow at ${width}`);
  }
  await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, mobile: true, deviceScaleFactor: 1 });
  await evaluate('scrollTo(0, 0); document.getElementById("start").focus(); document.getElementById("start").click()');
  await until('lesson.paused && lesson.currentTime > 2.8 && !guide');
  await delay(700);
  const fold = await evaluate(`(() => { const c = strip.querySelector(".cards").getBoundingClientRect(), v = lesson.getBoundingClientRect(); return { cardsBottom: c.bottom, videoBottom: v.bottom, h: innerHeight }; })()`);
  assert.ok(fold.cardsBottom <= fold.h && fold.videoBottom > 0, `pair and video share the 390×844 screen ${JSON.stringify(fold)}`);
  step('widths 1366/768/390/360/320 without overflow; pair visible with video at 390×844');

  assert.ok(!events.some(event => event.method === 'Runtime.exceptionThrown'), 'no uncaught exceptions');
  const external = events.filter(event => event.method === 'Network.requestWillBeSent' && /^https?:/.test(event.params.request.url) && !/^https?:\/\/127\.0\.0\.1/.test(event.params.request.url));
  assert.equal(external.length, 0);
  step('no uncaught exceptions and no external requests');
  assert.throws(() => parseCaptions('Wrong format'), /WebVTT/);
  const cues = parseCaptions('WEBVTT\n\n00:00:00.000 --> 00:00:06.000\nOne two three four five six seven eight.');
  assert.equal(associateCue({ start: 1.2, end: 2.2 }, cues, 180, 1).overlaps, true);
  assert.equal(associateCue({ start: 2.1, end: 3.2 }, cues, 180, 1).overlaps, false);
  await require('node:fs/promises').mkdir(where.logs('logs-ui'), { recursive: true });
  await writeFile(path.join(where.logs('logs-ui'), 'test-results-ui.json'), JSON.stringify({ app: path.basename(app), when: new Date().toISOString(), steps: log, measurements }, null, 2));
  console.log(`Passed ${log.length} UI checks.`);
}).catch(error => { console.error(error); process.exitCode = 1; });
