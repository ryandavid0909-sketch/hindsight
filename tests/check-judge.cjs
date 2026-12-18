// Regression tests from an independent product review. Each block reproduces one reported failure.
// Usage: node tests/check-judge.cjs [path-to-html]   (APP_URL overrides the file path)
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { readFile, writeFile, mkdtemp } = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { withPage } = require('./browser.cjs');

const where = require('./paths.cjs');
const clips = where.samples;
const app = process.argv[2] || where.app;
const base = (process.env.APP_URL || pathToFileURL(path.resolve(app)).href).replace(/#.*$/, '');
const log = [];
const step = (name, detail = '') => { log.push({ step: name, detail }); console.log(`ok  ${name}${detail ? ` · ${detail}` : ''}`); };

withPage(async ({ command, evaluate, events }) => {
  await command('Network.enable');
  await command('DOM.enable');
  const until = async (expression, timeout = 30000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { try { if (await evaluate(expression)) return; } catch {} await delay(60); }
    throw new Error(`Timed out: ${expression}. Status: ${await evaluate('document.getElementById("analysis-status")?.textContent')}`);
  };
  const size = (width, height) => command('Emulation.setDeviceMetricsOverride', { width, height, mobile: width < 700, deviceScaleFactor: 1 });
  const load = async url => { await command('Page.navigate', { url: 'about:blank' }); await delay(50); await command('Page.navigate', { url }); };
  const open = async (hash = '') => { await load(base + hash); await until('document.readyState === "complete" && typeof scanState !== "undefined"'); };
  const cards = () => evaluate('[...strip.querySelectorAll(".card")].map(c => c.dataset.mark).join(",")');
  const names = () => evaluate('[...strip.querySelectorAll(".card .card-name")].map(n => n.textContent).join(",")');
  const choose = async pairs => {
    const { root } = await command('DOM.getDocument');
    for (const [selector, file] of pairs) {
      const { nodeId } = await command('DOM.querySelector', { nodeId: root.nodeId, selector });
      await command('DOM.setFileInputFiles', { nodeId, files: file ? [file] : [] });
    }
  };
  const scratch = await mkdtemp(path.join(process.env.RYZE_TEST_TEMP || os.tmpdir(), 'judge-'));

  // 0. Cover: one click from the first screen reaches the real player; no scroll needed.
  for (const [w, h] of [[1366, 768], [390, 844]]) {
    await size(w, h);
    await open();
    const cta = await evaluate('(() => { const b = document.querySelector(".cta [data-go=lesson]").getBoundingClientRect(); return { view: document.body.dataset.view, bottom: b.bottom, h: innerHeight, app: getComputedStyle(document.getElementById("main")).display }; })()');
    assert.equal(cta.view, 'cover');
    assert.ok(cta.bottom <= cta.h, `primary action visible without scrolling at ${w}×${h}`);
    assert.equal(cta.app, 'none');
  }
  await evaluate('document.querySelector(".cta [data-go=lesson]").click()');
  await until('document.body.dataset.view === "app" && (pendingStart || !lesson.paused)');
  await until('lesson.paused && started && !guide && lesson.currentTime > 2.8');
  assert.equal(await cards(), '1,2');
  assert.match(await evaluate('document.querySelector(".scene-cap").textContent'), /real result.*scanned in this tab/);   // the cover shows the sample's real scan, labelled as such
  step('cover action opens the player and runs the guided lesson in one click', 'visible at 1366×768 and 390×844');

  // 1. Play pressed about 200 ms into a cold scan queues the same guided start (no run past the pair). A second press does not start twice.
  await size(1366, 800);
  await command('Emulation.setCPUThrottlingRate', { rate: 4 });
  await load(base + '#app');
  await until('typeof scanState !== "undefined" && scanState === "scanning"', 20000);
  await evaluate('playButton.click(); playButton.click()');
  assert.equal(await evaluate('pendingStart && lesson.paused'), true, 'queued, not playing before the scan finishes');
  await until('lesson.paused && started && !guide && lesson.currentTime > 2.8', 40000);
  const early = await evaluate('({ t: lesson.currentTime, cards: [...strip.querySelectorAll(".card")].map(c => c.dataset.mark).join(",") })');
  assert.ok(early.t < 3.6, `paused at the pair, not at ${early.t}`);
  assert.equal(early.cards, '1,2');
  step('Play during a cold scan (4× CPU throttle) queues the guided start once', `paused at ${early.t.toFixed(2)} s`);
  // Queue then stop: no late autoplay.
  await load(base + '#app');
  await until('typeof scanState !== "undefined" && scanState === "scanning"', 20000);
  await evaluate('playButton.click()');
  await evaluate('document.getElementById("cancel").click()');
  await until('scanState === "stopped"');
  await delay(1500);
  assert.equal(await evaluate('lesson.paused && lesson.currentTime === 0 && !pendingStart'), true, 'no late autoplay after Stop');
  await evaluate('playButton.click()');
  await until('!lesson.paused');
  assert.match(await evaluate('statusLine.textContent'), /without saved marks/);
  await evaluate('lesson.pause()');
  await command('Emulation.setCPUThrottlingRate', { rate: 1 });
  step('Stop after queuing never autoplays; Play then plays normally without marks');
  // A seek before the first start is respected, not forced back to 0.
  await open('#app');
  await until('scanState === "ready"');
  await evaluate('lesson.currentTime = 5');
  await until('!lesson.seeking && Math.abs(lesson.currentTime - 5) < .05');
  await evaluate('playButton.click()');
  await until('!lesson.paused');
  assert.ok(await evaluate('lesson.currentTime >= 4.9'), 'intentional seek kept');
  assert.equal(await cards(), '1,2', 'marks already erased before the seek point are listed');
  await evaluate('lesson.pause()');
  step('an intentional seek before starting is respected');

  // 2. Pace and speed never take an erased mark away. All 4 paces × 5 speeds, both samples, at the logic level.
  const expectations = { transit: 'Point A,Point D', water: 'Point B,Point A' };
  for (const sample of ['transit', 'water']) {
    await evaluate(`document.querySelector('[data-example=${sample}]').click()`);
    await until('completed && scanState === "ready"');
    for (const wpm of ['120', '180', '240', '300']) for (const rate of ['0.5', '0.75', '1', '1.25', '1.5']) {
      const outcome = await evaluate(`(() => {
        pace.value = '${wpm}'; pace.dispatchEvent(new Event('change'));
        lesson.playbackRate = ${rate};
        const stop = firstStop(0);
        revealed = stop.at; const pair = groupsFor();
        revealed = 14; const all = groupsFor();
        revealed = 0;
        const label = e => noteFor(e)?.label;
        return { count: stop.count, at: stop.at, pair: pair.groups.flatMap(g => g.marks.map(label)).join(','), all: all.groups.flatMap(g => g.marks).length };
      })()`);
      assert.equal(outcome.count, 2, `${sample} ${wpm}/${rate}: pause after both marks`);
      assert.equal(outcome.pair, expectations[sample], `${sample} ${wpm}/${rate}: pair order`);
      assert.equal(outcome.all, 4, `${sample} ${wpm}/${rate}: all four after playback`);
    }
  }
  step('4 paces × 5 speeds: pause after both marks, A→D and B→A kept, 4 marks after playback');
  // Representative real playback: 0.5×/180 and 1×/300.
  for (const [rate, wpm] of [['0.5', '180'], ['1', '300']]) {
    await evaluate(`document.querySelector('[data-example=transit]').click()`);
    await until('completed && scanState === "ready"');
    await evaluate(`speed.value = '${rate}'; speed.dispatchEvent(new Event('change')); pace.value = '${wpm}'; pace.dispatchEvent(new Event('change')); document.getElementById('restart').disabled = false; startLesson(true)`);
    await until('lesson.paused && started && !guide && lesson.currentTime > 2.8', 30000);
    assert.equal(await names(), 'Point A,Point D', `${rate}×/${wpm}: both marks at the pause`);
    await evaluate(`lesson.pause(); speed.value = '1'; speed.dispatchEvent(new Event('change')); pace.value = '180'; pace.dispatchEvent(new Event('change'))`);
  }
  step('real playback at 0.5×/180 and 1×/300 pauses with A and D');

  // 3. Hidden list: playback continues, the count says saved (not shown), one action reveals the list.
  await evaluate(`document.querySelector('[data-example=transit]').click()`);
  await until('completed && scanState === "ready"');
  await evaluate('document.getElementById("toggle").click(); startLesson()');
  await until('lesson.currentTime > 4.2', 20000);
  const hidden = await evaluate('({ playing: !lesson.paused, counts: counts.textContent, reveal: document.getElementById("show-saved").textContent, visible: !document.getElementById("show-saved").hidden, focusHidden: Boolean(document.activeElement.closest("[hidden]")) })');
  assert.equal(hidden.playing, true, 'no automatic pause while the list is hidden');
  assert.match(hidden.counts, /^2 saved/);
  assert.doesNotMatch(hidden.counts, /shown/);
  assert.equal(hidden.visible, true);
  assert.match(hidden.reveal, /Show 2 saved marks/);
  assert.equal(hidden.focusHidden, false, 'focus never sits inside the hidden list');
  await evaluate('lesson.pause(); document.getElementById("show-saved").click()');
  assert.equal(await evaluate('!document.getElementById("mark-results").hidden && document.activeElement.dataset.mark'), '1');
  // Full screen takes the player and the list together.
  await evaluate('window.__fs = null; Element.prototype.requestFullscreen = function () { window.__fs = this.id; return Promise.resolve(); }; document.getElementById("fullscreen").click()');
  assert.equal(await evaluate('window.__fs'), 'lesson-area');
  step('Hide keeps playing, says "2 saved", offers Show saved marks; full screen includes the list');

  // 4. A caption that matches only some marks: the matched pair is grouped, the rest listed by time; no reading-time language.
  const here = path.join(scratch, 'here.vtt');
  await writeFile(here, 'WEBVTT\n\n00:00:00.300 --> 00:00:03.800\nHere.\n');
  await choose([['#video-file', path.join(clips, 'practice.mp4')], ['#caption-file', here]]);
  await evaluate('document.getElementById("file-form").requestSubmit()');
  await until('clip.kind === "upload" && completed && scanState === "ready"');
  await evaluate('lesson.currentTime = 13.9');
  await until('strip.querySelectorAll(".card").length === 4');
  const herePage = await evaluate(`({ groups: [...strip.querySelectorAll(".group")].map(g => g.querySelectorAll(".card").length + ":" + (g.querySelector(".cue-text")?.textContent ?? g.querySelector(".cue-time").textContent)),
    text: document.getElementById("side-text") ? "" : document.querySelector(".side").textContent })`);
  assert.equal(herePage.groups[0], '2:Here.');
  assert.ok(herePage.groups.slice(1).every(g => /^1:.*No matching caption/.test(g)), JSON.stringify(herePage.groups));
  assert.doesNotMatch(herePage.text, /reading time|after reading|probably read/i);
  assert.doesNotMatch(await evaluate('document.querySelector("meta[name=description]").content'), /every pen mark/i);
  step('partial captions: 2 marks under "Here.", 2 listed by time, no reading-time wording', herePage.groups.join(' | '));

  // Compare workflow on the unlabelled Practice upload: crop → saved frame → arrow to the other → playhead kept.
  await evaluate('lesson.currentTime = 3.6');
  await until('!lesson.seeking && strip.querySelectorAll(".card").length === 4');   // seeking back keeps marks already reached
  await evaluate('strip.querySelector(".card").click()');
  const first = await evaluate('({ src: document.getElementById("saved-image").src, label: document.getElementById("saved-label").textContent, status: statusLine.textContent, viewing: strip.classList.contains("viewing") })');
  await evaluate('saved.focus()');
  await evaluate('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))');
  const second = await evaluate('({ src: document.getElementById("saved-image").src, label: document.getElementById("saved-label").textContent, t: lesson.currentTime })');
  assert.match(first.label, /Mark 1$/);
  assert.match(second.label, /Mark 2$/);
  assert.notEqual(first.src, second.src, 'each mark shows its own original frame');
  assert.ok(Math.abs(second.t - 3.6) < .05, 'playhead kept');
  assert.doesNotMatch(first.status, /Continue/, 'saved mode never suggests Continue');
  assert.equal(first.viewing, true);
  await evaluate('document.getElementById("close-frame").click()');
  step('compare two unlabelled marks: crop, arrow, original frames, playhead kept, no Continue in saved mode');

  // Video only → captioned sample → bad SRT → valid VTT.
  await choose([['#video-file', path.join(clips, 'practice.mp4')]]);
  await evaluate('document.getElementById("caption-file").value = ""; document.getElementById("file-form").requestSubmit()');
  await until('clip.kind === "upload" && clip.cues.length === 0 && completed && scanState === "ready"');
  await evaluate('lesson.currentTime = 13.9');
  await until('strip.querySelectorAll(".card").length === 4');
  assert.equal(await evaluate('document.getElementById("focus-row").hidden && strip.querySelectorAll(".cue-text").length === 0'), true);
  await evaluate(`document.querySelector('[data-example=water]').click()`);
  await until('clip.kind === "sample" && completed && scanState === "ready"');
  assert.equal(await evaluate('document.getElementById("focus-row").hidden'), false);
  const badSrt = path.join(scratch, 'bad.srt');
  await writeFile(badSrt, '1\nnot a timestamp\nHello\n');
  await choose([['#video-file', path.join(clips, 'practice.mp4')], ['#caption-file', badSrt]]);
  await evaluate('document.getElementById("file-form").requestSubmit()');
  await until('document.getElementById("file-error").textContent.length > 0');
  assert.match(await evaluate('document.getElementById("file-error").textContent'), /SRT/);
  assert.equal(await evaluate('clip.kind'), 'sample', 'a bad caption file does not replace the open lesson');
  await choose([['#video-file', path.join(clips, 'practice.mp4')], ['#caption-file', path.join(clips, 'practice.vtt')]]);
  await evaluate('document.getElementById("file-form").requestSubmit()');
  await until('clip.kind === "upload" && clip.cues.length > 1 && completed && scanState === "ready"');
  assert.equal(await evaluate('results.length'), 4);
  step('video only → sample → bad SRT (kept lesson) → valid VTT');

  // 5. Mobile: the guided pause never scrolls the slide away.
  for (const [w, h] of [[390, 844], [320, 640]]) {
    await size(w, h);
    await open('#app');
    await until('scanState === "ready"');
    await evaluate('scrollTo(0, 0); document.getElementById("start").click()');
    await until('lesson.paused && started && !guide && lesson.currentTime > 2.8');
    await delay(800);
    const fold = await evaluate('(() => { const v = lesson.getBoundingClientRect(), c = strip.querySelector(".cards").getBoundingClientRect(); return { videoTop: v.top, cardsTop: c.top, h: innerHeight }; })()');
    assert.ok(fold.videoTop >= -1, `video not scrolled away at ${w}: ${JSON.stringify(fold)}`);
    if (w === 390) assert.ok(fold.cardsTop < fold.h, 'pair starts on screen at 390×844');
  }
  step('guided pause keeps the slide in view at 390×844 and 320×640');

  // Dense timelines: a 30-mark list never shows overlapping tick numbers.
  await size(1366, 800);
  await open('#app');
  await until('scanState === "ready"');
  const overlap = await evaluate(`(() => {
    const base = results[0];
    results = Array.from({ length: 30 }, (_, i) => ({ ...base, number: i + 1, start: 0.4 + i * 0.42, end: 0.7 + i * 0.42, peak: 0.6 + i * 0.42 }));
    showAll.checked = true; renderKey = ''; renderMarks();
    const nums = [...document.querySelectorAll('#ticks .tick:not(.crowded) .num')].map(n => n.getBoundingClientRect());
    let collisions = 0; for (let i = 1; i < nums.length; i++) if (nums[i].left < nums[i - 1].right - 1) collisions++;
    return { shown: nums.length, total: document.querySelectorAll('#ticks .tick').length, collisions };
  })()`);
  assert.equal(overlap.total, 30);
  assert.equal(overlap.collisions, 0, JSON.stringify(overlap));
  step('30 dense ticks: every mark drawn, numbers thinned without collisions', `${overlap.shown} of ${overlap.total} numbered`);

  // Reduced motion: the cover shows its final state at once; no arrival animation class.
  await command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await open();
  await until('document.getElementById("scene").classList.contains("lines")', 20000);
  assert.equal(await evaluate('document.getElementById("scene").classList.contains("lines") && !document.getElementById("sheet-mark").getAttribute("src")'), true);
  await command('Emulation.setEmulatedMedia', { features: [] });
  step('reduced motion: illustration shows its final state immediately');

  assert.ok(!events.some(event => event.method === 'Runtime.exceptionThrown'), 'no uncaught exceptions');
  const external = events.filter(event => event.method === 'Network.requestWillBeSent' && /^https?:/.test(event.params.request.url) && !/^https?:\/\/127\.0\.0\.1/.test(event.params.request.url));
  assert.equal(external.length, 0);
  step('no uncaught exceptions and no external requests');
  await writeFile(path.join(where.logs('logs-judge'), 'check-judge-result.json'), JSON.stringify({ app: path.basename(app), when: new Date().toISOString(), steps: log }, null, 2));
  console.log(`Passed ${log.length} review regression checks.`);
}).catch(error => { console.error(error); process.exitCode = 1; });
