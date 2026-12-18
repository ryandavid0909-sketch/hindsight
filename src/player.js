"use strict";

const byId = id => document.getElementById(id);
const lesson = byId("lesson"), caption = byId("caption"), statusLine = byId("analysis-status");
const progress = byId("progress"), strip = byId("strip"), saved = byId("saved");
const analyzeButton = byId("analyze"), cancelButton = byId("cancel"), startButton = byId("start");
const pace = byId("pace"), speed = byId("speed"), showAll = byId("all"), hold = byId("hold"), back = byId("return");
const focusMode = byId("focus");   // optional: list only marks erased while their caption was probably still being read
const note = byId("strip-note"), fileError = byId("file-error"), scanRow = byId("scan-row"), scanActions = byId("scan-actions");
const playButton = byId("play"), seekBar = byId("seek"), muteButton = byId("mute"), fullButton = byId("fullscreen");
const transport = byId("transport"), savedbar = byId("savedbar"), savedDesc = byId("saved-desc"), counts = byId("counts");
const media = JSON.parse(byId("samples").textContent);
const sampleButtons = [...document.querySelectorAll("[data-example]")];
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const maxEvents = 36;
let clip = null;
let activeAnalysis;
let results = [];
let completed = false;
let scanState = "idle"; // idle | scanning | ready | stopped | failed
let revealed = 0;
let lastTime = 0;
let renderKey = "";
let selected;          // mark shown in the saved-frame view
let pinned = false;    // saved view opened by click, tap or Enter (otherwise a hover/focus preview)
let replay;
let guide = null;
let pendingStart = false;
let started = false;
let summary = "";
let transient = false;
let sourceRequest = 0;
let visibleOrder = [];
let jumped = false;   // set by a seek; the next time update re-plans the pause
let groupOrder = [];
let announced = new Set();
let quietFocus = false;
let detectedCount = 0;  // events the detector reported, before the saved-frame cap
let scanInfo = "";

function listHidden() { return byId("mark-results").hidden; }
function hasCaptions() { return Boolean(clip?.cues?.length); }

function say(message, isError = false, temporary = false) {
  transient = temporary;
  if (statusLine.textContent !== message) statusLine.textContent = message;
  statusLine.classList.toggle("error", isError);
}

// Replace a moment-specific message (a pause or blocked playback) with the scan summary once playback moves on.
function settleStatus() {
  if (transient && summary && scanState === "ready") say(summary);
}

function formatTime(seconds) {
  const tenths = Math.round(seconds * 10);
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, "0")}.${tenths % 10}`;
}

// Local SRT files become WebVTT text (comma decimals to dots, header added); the same strict parser then validates them.
function toWebVTT(text, name = "") {
  const clean = text.replace(/^\uFEFF/, "");
  if (/^WEBVTT/.test(clean.trimStart()) || !(/\.srt$/i.test(name) || /^\s*\d+\s*\r?\n\d\d:\d\d:\d\d,\d{3}\s*-->/.test(clean))) return clean;
  return "WEBVTT\n\n" + clean.replace(/\r\n?/g, "\n").replace(/(\d\d:\d\d:\d\d),(\d{3})/g, "$1.$2");
}

function plural(count, word) { return `${count} ${word}${count === 1 ? "" : "s"}`; }

function waitFor(target, name, signal) {
  return new Promise((resolve, reject) => {
    const done = () => finish();
    const fail = () => finish(new Error("This browser could not decode the recording. Try an MP4 (H.264) or WebM file."));
    const aborted = () => finish(signal.reason);
    const timer = setTimeout(() => finish(new Error("Decoding took too long. Try a shorter or smaller MP4.")), 6500);
    function finish(error) {
      clearTimeout(timer);
      target.removeEventListener(name, done);
      target.removeEventListener("error", fail);
      signal.removeEventListener("abort", aborted);
      if (error) reject(error);
      else resolve();
    }
    target.addEventListener(name, done, { once: true });
    target.addEventListener("error", fail, { once: true });
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) aborted();
  });
}

async function seek(decoder, time, signal) {
  signal.throwIfAborted();
  if (Math.abs(time - decoder.currentTime) < 0.002 && !decoder.seeking) return;
  const ready = waitFor(decoder, "seeked", signal);
  decoder.currentTime = time;
  await ready;
}

function disposeFrames() {
  hideSaved(false);
  for (const event of results) if (!event.keep) { URL.revokeObjectURL(event.image); URL.revokeObjectURL(event.crop); }
  if (results.clean && !results.cleanKept) URL.revokeObjectURL(results.clean);
  // The clean still and the first sample's frames stay alive for the cover; they are tiny and created once.
  results = [];
  byId("saved-image").removeAttribute("src");
}

function setScanUI(state) {
  scanState = state;
  scanRow.hidden = state !== "scanning";
  cancelButton.hidden = state !== "scanning";
  analyzeButton.hidden = !(state === "stopped" || state === "failed");
  analyzeButton.disabled = state === "scanning" || !clip;
  scanActions.hidden = cancelButton.hidden && analyzeButton.hidden;
  updateStartButton();
}

function lessonSeconds() {
  return Number.isFinite(lesson.duration) && lesson.duration > 0 ? Math.round(lesson.duration) : null;
}

function updateStartButton() {
  const label = byId("start-label");
  const text = clip?.kind === "upload" ? "Play your clip" : lessonSeconds() ? `Watch the ${lessonSeconds()}-second lesson` : "Watch the lesson";
  if (label.textContent !== text) label.textContent = text;
  startButton.disabled = !clip || scanState === "failed";
}

function loadClip(file, cues, info) {
  activeAnalysis?.abort();
  activeAnalysis = undefined;
  endReplay();
  guide = null;
  pendingStart = false;
  started = false;
  lesson.pause();
  if (clip) URL.revokeObjectURL(clip.url);
  disposeFrames();
  completed = false;
  revealed = 0;
  lastTime = 0;
  renderKey = "";
  progress.value = 0;
  summary = "";
  announced = new Set();
  clip = { url: URL.createObjectURL(file), cues, notes: info.notes ?? null, kind: info.kind, example: info.example ?? null };
  lesson.muted = info.kind === "sample";
  muteButton.hidden = info.kind === "sample";
  updateMute();
  lesson.src = clip.url;
  lesson.load();
  caption.textContent = "";
  byId("lesson-label").textContent = info.label;
  byId("player").classList.toggle("no-cues", !cues.length);   // no caption band when there are no captions
  syncTitle?.();
  byId("lesson-file").textContent = info.file ? ` · ${info.file}` : "";
  for (const button of sampleButtons) button.setAttribute("aria-pressed", String(info.example === button.dataset.example));
  byId("focus-row").hidden = !cues.length;
  byId("lesson-meta").textContent = info.meta ?? (cues.length ? "Your clip · captions on" : "Your clip · no captions, marks listed by time");
  setScanUI("idle");
  updateTransport();
  renderMarks();
  analyzeClip();
}

function loadExample(id) {
  sourceRequest += 1;
  const sample = media[id];
  const bytes = Uint8Array.from(atob(sample.video), character => character.charCodeAt(0));
  fileError.textContent = "";
  loadClip(new Blob([bytes], { type: sample.type ?? "video/mp4" }), parseCaptions(sample.captions), {
    label: sample.title, example: id, kind: "sample", notes: sample.notes,
    meta: sample.meta ?? "Sample · silent recording · simulated captions"
  });
}

function toBlobURL(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(URL.createObjectURL(blob));
    else reject(new Error("A saved frame could not be created."));
  }, "image/webp", 0.92));
}

// A 4:3 detail region around the mark with generous context, clamped to the frame edges.
function cropRegion(box, width, height) {
  const [left, top, boxWidth, boxHeight] = box;
  const centerX = (left + boxWidth / 2) * width, centerY = (top + boxHeight / 2) * height;
  let cropWidth = Math.max(boxWidth * width * 2.2, boxHeight * height * 3.4 * 4 / 3, width * 0.42);
  cropWidth = Math.min(cropWidth, width, height * 4 / 3);
  const cropHeight = cropWidth * 3 / 4;
  const x = Math.min(Math.max(0, centerX - cropWidth / 2), width - cropWidth);
  const y = Math.min(Math.max(0, centerY - cropHeight / 2), height - cropHeight);
  return { x, y, width: cropWidth, height: cropHeight };
}

let firstStillSent = false;
async function analyzeClip() {
  if (!clip || activeAnalysis) return;
  const current = clip;
  const controller = new AbortController();
  const { signal } = controller;
  activeAnalysis = controller;
  progress.value = 0;
  byId("scan-detail").textContent = "";
  detectedCount = 0;
  byId("tech").textContent = "Scanning…";
  disposeFrames();
  completed = false;
  setScanUI("scanning");
  say("Scanning the lesson for erased pen marks…");
  renderMarks();
  const decoder = document.createElement("video");
  decoder.muted = true;
  decoder.preload = "auto";
  const created = [];
  const began = performance.now();
  try {
    const loaded = waitFor(decoder, "loadeddata", signal);
    decoder.src = current.url;
    decoder.load();
    await loaded;
    if (decoder.duration === Infinity) {
      const settled = waitFor(decoder, "durationchange", signal);
      decoder.currentTime = 1e7;
      await settled;
      await seek(decoder, 0, signal);
    }
    if (!Number.isFinite(decoder.duration) || decoder.duration > 60 || decoder.duration < 0.45) {
      throw new Error(`This recording is ${Number.isFinite(decoder.duration) ? `${Math.round(decoder.duration)} seconds` : "of unknown length"}. Choose a clip between half a second and 60 seconds.`);
    }
    const sampleCanvas = document.createElement("canvas");
    const scale = 200 / Math.max(decoder.videoWidth, decoder.videoHeight);
    sampleCanvas.width = Math.max(2, Math.round(decoder.videoWidth * scale));
    sampleCanvas.height = Math.max(2, Math.round(decoder.videoHeight * scale));
    const context = sampleCanvas.getContext("2d", { willReadFrequently: true });
    const detect = makePenDetector(sampleCanvas.width, sampleCanvas.height);
    const frames = Math.ceil(decoder.duration * 10);
    const found = [];
    for (let index = 0; index < frames; index += 1) {
      await seek(decoder, index / 10, signal);
      context.drawImage(decoder, 0, 0, sampleCanvas.width, sampleCanvas.height);
      const event = detect(decoder.currentTime, context.getImageData(0, 0, sampleCanvas.width, sampleCanvas.height).data);
      if (index === 0 && current.example === "transit" && !firstStillSent) {
        firstStillSent = true;
        const first = document.createElement("canvas");
        first.width = decoder.videoWidth; first.height = decoder.videoHeight;
        first.getContext("2d").drawImage(decoder, 0, 0);
        toBlobURL(first).then(url => document.dispatchEvent(new CustomEvent("secondlook:first", { detail: { url } }))).catch(() => {});
      }
      if (event) found.push(event);
      if (index % 6 === 0) {
        progress.value = 88 * index / frames;
        byId("scan-detail").textContent = `Scanning frame ${index + 1} of ${frames}`;
        updateStartButton();
        if (pendingStart) updateTransport();
      }
    }
    const still = document.createElement("canvas");
    const stillScale = Math.min(1, 1920 / decoder.videoWidth, 1080 / decoder.videoHeight);
    still.width = Math.max(1, Math.round(decoder.videoWidth * stillScale));
    still.height = Math.max(1, Math.round(decoder.videoHeight * stillScale));
    const stillContext = still.getContext("2d");
    const detail = document.createElement("canvas");
    for (const [index, event] of found.slice(0, maxEvents).entries()) {
      await seek(decoder, event.peak, signal);
      stillContext.drawImage(decoder, 0, 0, still.width, still.height);
      const image = await toBlobURL(still);
      created.push({ ...event, image, number: index + 1, ratio: still.width / still.height });
      const region = cropRegion(event.box, still.width, still.height);
      detail.width = Math.max(1, Math.round(Math.min(Math.max(region.width, 480), 800)));
      detail.height = Math.max(1, Math.round(detail.width * 3 / 4));
      const detailContext = detail.getContext("2d");
      detailContext.imageSmoothingQuality = "high";
      detailContext.drawImage(still, region.x, region.y, region.width, region.height, 0, 0, detail.width, detail.height);
      created.at(-1).crop = await toBlobURL(detail);
      created.at(-1).region = { x: region.x / still.width, y: region.y / still.height, width: region.width / still.width, height: region.height / still.height };
      progress.value = 88 + 12 * (index + 1) / Math.min(found.length, maxEvents);
    }
    // One clean still (the slide before any mark) for the cover's sheet.
    await seek(decoder, 0, signal);
    stillContext.drawImage(decoder, 0, 0, still.width, still.height);
    const clean = await toBlobURL(still);
    created.clean = clean;
    if (signal.aborted) URL.revokeObjectURL(clean);
    signal.throwIfAborted();
    results = created;
    completed = true;
    revealed = Math.max(revealed, lesson.currentTime);
    lastTime = lesson.currentTime;
    renderKey = "";
    setScanUI("ready");
    const seconds = ((performance.now() - began) / 1000).toFixed(1);
    const limit = found.length > maxEvents ? ` Only the first ${maxEvents} are kept; ${found.length - maxEvents} later ${found.length - maxEvents === 1 ? "mark is" : "marks are"} not listed.` : "";
    detectedCount = found.length;
    scanInfo = `Scanned ${frames} frames (10 per second) of a ${decoder.duration.toFixed(1)} s, ${decoder.videoWidth}×${decoder.videoHeight} video in ${seconds} s. ` +
      `${plural(found.length, "erased mark")} detected, ${results.length} kept with saved frames.${limit}`;
    byId("tech").textContent = scanInfo;
    summary = !results.length ? "Scan finished. No erased red marks were found in this clip."
      : found.length > maxEvents ? `Ready. ${plural(found.length, "erased mark")} detected; the first ${maxEvents} are kept.` : `Ready. ${plural(results.length, "erased mark")} found.`;
    if (hasCaptions() && !current.cues.some(cue => cue.start < decoder.duration && cue.end > 0)) summary += " The captions all fall outside this video’s length, so marks are listed by time.";
    say(summary);
    renderMarks();
    document.dispatchEvent(new CustomEvent("secondlook:scanned", { detail: { marks: results, clean, duration: decoder.duration, example: current.example, cue: results[0] ? matchCue(results[0]).cue : null } }));
    if (pendingStart && inApp()) startLesson();
    else pendingStart = false;
  } catch (error) {
    for (const event of created) { URL.revokeObjectURL(event.image); URL.revokeObjectURL(event.crop); }
    if (activeAnalysis === controller) {
      pendingStart = false;
      if (signal.aborted && lesson.error) { setScanUI("failed"); say("That recording could not be opened. Try an MP4 (H.264) or WebM file in Chrome, Edge or Safari.", true); }
      else if (signal.aborted) { setScanUI("stopped"); say("Scan stopped. Nothing was kept."); }
      else { setScanUI("failed"); say(error.message, true); }
      renderMarks();
    }
  } finally {
    decoder.removeAttribute("src");
    decoder.load();
    if (activeAnalysis === controller) {
      activeAnalysis = undefined;
      if (scanState === "scanning") setScanUI(completed ? "ready" : "stopped");
    }
  }
}

function matchCue(event) {
  if (!hasCaptions()) return { cue: null, overlaps: false };
  return associateCue(event, clip.cues, Number(pace.value), lesson.playbackRate);
}

function noteFor(event) {
  let best = null, bestOverlap = 0.1;
  for (const item of clip?.notes?.marks ?? []) {
    const overlap = Math.min(item.end, event.end) - Math.max(item.start, event.start);
    if (overlap > bestOverlap) { best = item; bestOverlap = overlap; }
  }
  return best;
}

function region(box) {
  const [left, top, width, height] = box;
  const x = left + width / 2, y = top + height / 2;
  const across = x < 1 / 3 ? "left" : x > 2 / 3 ? "right" : "center";
  const down = y < 1 / 3 ? "top" : y > 2 / 3 ? "bottom" : "middle";
  return down === "middle" && across === "center" ? "center" : `${down} ${across}`;
}

// Two unnamed marks in the same third of the frame get a relative word so they never read the same.
function relative(event, place) {
  const twin = visibleOrder.find(other => other !== event && !noteFor(other) && region(other.box) === place);
  if (!twin) return "";
  const c = box => [box[0] + box[2] / 2, box[1] + box[3] / 2];
  const [x, y] = c(event.box), [tx, ty] = c(twin.box);
  return Math.abs(x - tx) >= Math.abs(y - ty) ? (x < tx ? ", further left" : ", further right") : (y < ty ? ", higher" : ", lower");
}

function describe(event) {
  const authored = noteFor(event);
  if (authored) return { name: authored.label ?? null, text: authored.text, authored: true, source: "Written by the lesson’s author." };
  const place = region(event.box);
  const seconds = (event.end - event.start).toFixed(1);
  return { name: place[0].toUpperCase() + place.slice(1) + relative(event, place), text: `Red mark in the ${place} of the frame, visible for ${seconds} seconds.`, authored: false,
    source: "Position and timing only. Second Look does not describe what the mark points to." };
}

// Every mark the teacher has already erased is listed, whatever the reading pace or speed. Later marks stay hidden until
// they are erased, unless the student asks to review the entire clip. The reading estimate is only an optional focus filter.
function groupsFor() {
  const groups = new Map();
  let pending = 0, outside = 0;
  for (const event of results) {
    if (!showAll.checked && event.end > revealed + 1e-3) { pending += 1; continue; }
    const { cue, overlaps } = matchCue(event);
    if (focusMode.checked && hasCaptions() && !overlaps) { outside += 1; continue; }
    const key = cue ? `cue-${cue.id}` : `none-${event.number}`;   // marks without a caption are never merged
    if (!groups.has(key)) groups.set(key, { key, cue, marks: [], at: event.start });
    groups.get(key).marks.push(event);
  }
  const list = [...groups.values()].sort((a, b) => a.at - b.at);
  for (const group of list) group.marks.sort((a, b) => a.start - b.start);
  return { groups: list, pending, outside };
}

function action(label, handler) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn";
  button.textContent = label;
  button.dataset.action = label;
  button.addEventListener("click", handler);
  return button;
}

function emptyState() {
  const box = document.createElement("div");
  box.className = "empty";
  const lines = [];
  const actions = [];
  if (!clip || scanState === "idle" || scanState === "scanning") {
    lines.push(hasCaptions() ? "When the teacher erases a pen mark, a saved copy lands here, numbered in drawing order, under the caption it overlaps most."
      : "When the teacher erases a pen mark, a saved copy lands here, numbered by time.");
  } else if (scanState === "stopped") {
    lines.push("<strong>Scan stopped.</strong> Scan again to find the marks in this lesson.");
  } else if (scanState === "failed") {
    lines.push("<strong>This lesson could not be scanned.</strong> You can still play it. Check the limits under Open my clip, or try a sample lesson.");
    actions.push(["Choose another file", openUpload], ["Try the Midday ridership lesson", () => loadExample("transit")]);
  } else if (!results.length) {
    lines.push("<strong>No erased red marks were found.</strong>");
    lines.push("Second Look looks for a red pen mark that appears on a still slide and then disappears. It can miss marks: a slide change during the mark, several marks at once, or red graphics that appear mid-slide can stop detection.");
    actions.push(["Try the Midday ridership lesson", () => loadExample("transit")]);
  } else {
    const { pending, outside } = groupsFor();
    if (outside) {
      lines.push(`<strong>${plural(outside, "erased mark")} hidden by Focus.</strong> Focus lists only marks erased while their caption was probably still being read.`);
      actions.push([`Show ${outside === 1 ? "this mark" : `these ${outside}`}`, () => { focusMode.checked = false; pace.disabled = true; renderMarks(); strip.querySelector(".card")?.focus(); }]);
    } else if (pending) {
      lines.push(`<strong>Nothing erased yet.</strong> The scan found ${plural(pending, "mark")}. Press ${started ? "Continue" : "Play"}: each one appears here as soon as the teacher erases it.`);
    }
  }
  for (const line of lines) { const p = document.createElement("p"); p.innerHTML = line; box.append(p); }
  if (actions.length) {
    const row = document.createElement("div");
    row.className = "row";
    for (const [label, handler] of actions) row.append(action(label, handler));
    box.append(row);
  }
  return box;
}

function currentGroupKey(groups) {
  const now = lesson.currentTime;
  return groups.find(group => group.cue && group.cue.start <= now && now < group.cue.end)?.key ?? null;
}

function updateCounts(shown, pending, outside) {
  counts.hidden = !(completed && results.length);
  if (counts.hidden) return;
  const parts = [`${shown} saved`];
  if (showAll.checked) parts.push("entire clip shown");
  else if (pending) parts.push(`${pending} still ahead`);
  if (outside) parts.push(`${outside} hidden by Focus`);
  if (listHidden()) parts.push("list hidden");
  const text = parts.join(" · ");
  if (counts.textContent !== text) counts.textContent = text;
  const reveal = byId("show-saved");
  reveal.hidden = !listHidden();
  reveal.textContent = shown ? `Show ${plural(shown, "saved mark")}` : "Show saved marks";
}

function renderMarks() {
  const { groups, pending, outside } = clip ? groupsFor() : { groups: [], pending: 0, outside: 0 };
  const current = currentGroupKey(groups);
  const visible = groups.flatMap(group => group.marks.map(event => event.number));
  updateCounts(visible.length, pending, outside);
  const key = `${clip?.url}:${scanState}:${completed}:${results.length}:${showAll.checked}:${focusMode.checked}:${visible.join(",")}:${current}:${pending}:${outside}:${listHidden()}`;
  if (key === renderKey) return;
  renderKey = key;
  const focused = strip.contains(document.activeElement) ? document.activeElement : null;
  const focusedMark = focused?.dataset.mark, focusedAction = focused?.dataset.action;
  visibleOrder = groups.flatMap(group => group.marks);
  groupOrder = groups;
  if (selected && !visibleOrder.includes(selected)) hideSaved(false);
  const fresh = !showAll.checked && !lesson.paused && !replay ? visibleOrder.filter(event => !announced.has(event.number)) : [];
  for (const event of visibleOrder) announced.add(event.number);
  const arrivals = new Set(fresh.map(event => event.number));
  if (fresh.length && !guide) {
    const event = fresh.at(-1), name = describe(event).name;
    say(listHidden() ? `${plural(visible.length, "mark")} saved. The list is hidden.` : `Mark ${event.number} saved${name ? `: ${name}` : ""}.`, false, true);
  }
  renderTicks(arrivals);
  strip.replaceChildren();
  note.hidden = true;
  if (!visible.length) {
    strip.append(emptyState());
    if (focusedAction) strip.querySelector(`[data-action="${CSS.escape(focusedAction)}"]`)?.focus({ preventScroll: true });
    else if (focused) byId("results-title").focus({ preventScroll: true });
    return;
  }
  let authoredShown = false;
  for (const group of groups) {
    const section = document.createElement("section");
    section.className = `group${group.key === current ? " current" : ""}`;
    section.setAttribute("aria-label", group.cue ? `Caption at ${formatTime(group.cue.start)}` : `Mark erased at ${formatTime(group.marks[0].end)}, no matching caption`);
    const time = document.createElement("p");
    time.className = "cue-time time";
    time.textContent = group.cue ? `${formatTime(group.cue.start)}–${formatTime(group.cue.end)}`
      : `Visible ${formatTime(group.marks[0].start)}–${formatTime(group.marks[0].end)}${hasCaptions() ? " · No matching caption" : ""}`;
    if (group.key === current) { const now = document.createElement("span"); now.className = "now"; now.textContent = " · Now"; time.append(now); }
    section.append(time);
    if (group.cue) {
      const text = document.createElement("p");
      text.className = "cue-text";
      text.textContent = group.cue.text;
      section.append(text);
      if (group.marks.length > 1) section.classList.add("bracketed");
    }
    const list = document.createElement("ol");
    list.className = `cards${group.marks.length === 1 ? " single" : ""}`;
    list.setAttribute("aria-label", `${plural(group.marks.length, "mark")} in drawing order`);
    let authoredHere = false;
    group.marks.forEach(event => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = `card${arrivals.has(event.number) && !reducedMotion.matches ? " arrive" : ""}`;
      button.dataset.mark = event.number;
      button.setAttribute("aria-pressed", String(selected === event && pinned));
      const description = describe(event);
      authoredHere ||= description.authored;
      button.setAttribute("aria-label", `Mark ${event.number}${description.name ? `, ${description.name}${description.authored ? " (author’s label)" : ""}` : ""}, erased at ${formatTime(event.end)}. Show on the slide.`);
      const frame = document.createElement("span");
      frame.className = "crop";
      const image = document.createElement("img");
      image.src = event.crop;
      image.alt = "";
      image.decoding = "async";
      const badge = document.createElement("span");
      badge.className = "seq";
      badge.innerHTML = `<svg class="loop" viewBox="0 0 40 28" aria-hidden="true"><use href="#i-loop"/></svg>`;
      badge.append(String(event.number));
      frame.append(image);
      const name = document.createElement("span");
      name.className = "card-name";
      name.textContent = description.name ?? `Mark ${event.number}`;
      const sub = document.createElement("span");
      sub.className = "card-sub";
      sub.textContent = `Erased at ${formatTime(event.end)}`;
      const state = document.createElement("span");
      state.className = "card-state";
      state.textContent = "Showing";
      button.append(badge, name, frame, sub, state);
      button.addEventListener("click", () => openSaved(event));
      button.addEventListener("pointerenter", pointer => { if (pointer.pointerType === "mouse") previewSaved(event); });
      button.addEventListener("pointerleave", pointer => { if (pointer.pointerType === "mouse") endPreview(); });
      button.addEventListener("focus", () => { if (!quietFocus && button.matches(":focus-visible")) previewSaved(event); });
      button.addEventListener("blur", blur => { if (!blur.relatedTarget?.closest?.(".card")) endPreview(); });
      item.append(button);
      list.append(item);
    });
    section.append(list);
    if (authoredHere && !authoredShown) {
      const authored = document.createElement("p");
      authored.className = "authored";
      authored.textContent = "Point names were written by the lesson’s author.";
      section.append(authored);
      authoredShown = true;
    }
    strip.append(section);
  }
  const notes = [];
  if (outside && visible.length) notes.push(`${plural(outside, "erased mark")} hidden by Focus.`);
  if (notes.length || showAll.checked) {
    note.hidden = false;
    note.replaceChildren(notes.join(" ") + (notes.length ? " " : ""));
    if (pending || showAll.checked) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn text";
      button.dataset.action = "all";
      button.textContent = showAll.checked ? "Hide marks not reached yet" : `Show all marks now (${pending} not reached yet)`;
      button.addEventListener("click", toggleAll);
      note.append(button);
    }
  }
  if (focusedMark) {
    quietFocus = true;
    (strip.querySelector(`[data-mark="${focusedMark}"]`) ?? byId("results-title")).focus({ preventScroll: true });
    quietFocus = false;
  }
  updateSideStatus();
}

// While a saved frame is pinned, the list must not offer Continue or call another frame "now".
function updateSideStatus() {
  strip.classList.toggle("viewing", Boolean(selected && pinned));
  updateJump();
}

// On short screens the saved pair can sit below the fold: a pill says so and jumps to it. Never covers the player controls.
function updateJump() {
  const jump = byId("jump"), first = strip.querySelector(".cards");
  // Never over a focused control (WCAG 2.4.11): hidden while the focused element sits in the strip the button covers.
  const active = document.activeElement;
  const focused = active && active !== document.body && active.matches(":focus-visible") ? active.getBoundingClientRect() : null;
  const covered = focused && focused.bottom > innerHeight - 80 && focused.top < innerHeight - 24;   // a focused control actually on screen
  const below = first && inApp() && !listHidden() && !selected && !covered && first.getBoundingClientRect().top > innerHeight - 40;
  jump.hidden = !below;
  if (below) jump.textContent = `${plural(visibleOrder.length, "saved mark")} below ↓`;
}
addEventListener("scroll", updateJump, { passive: true });
addEventListener("resize", updateJump);
addEventListener("focusin", updateJump);
byId("jump").addEventListener("click", () => {
  strip.querySelector(".cards")?.scrollIntoView({ block: "end", behavior: reducedMotion.matches ? "auto" : "smooth" });
  quietFocus = true;
  strip.querySelector(".card")?.focus({ preventScroll: true });
  quietFocus = false;
});

function toggleAll() {
  showAll.checked = !showAll.checked;
  renderMarks();
  if (!note.hidden) note.querySelector("button")?.focus({ preventScroll: true });
}

function openUpload() {
  if (document.body.dataset.view !== "app") return enterApp(openUpload);
  const panel = byId("upload-panel");
  panel.open = true;
  panel.scrollIntoView({ block: "start", behavior: reducedMotion.matches ? "auto" : "smooth" });
  byId("video-file").focus({ preventScroll: true });
}

/* ---------- Timeline ticks: revealed marks only, at their real times ---------- */

function renderTicks(arrivals = new Set()) {
  const box = byId("ticks");
  const duration = Number.isFinite(lesson.duration) ? lesson.duration : 0;
  const key = `${duration}:${visibleOrder.map(event => event.number).join(",")}:${selected?.number}`;
  if (box.dataset.key === key && !arrivals.size) return;
  box.dataset.key = key;
  if (!duration) return void box.replaceChildren();
  // Number labels dodge right so they never overlap (22 px apart); only when the row is full do extra labels drop out.
  const width = box.getBoundingClientRect().width || 600;
  const order = [...visibleOrder].sort((a, b) => a.start - b.start);
  const slot = new Map();
  let next = -Infinity;
  for (const event of order) {
    const x = Math.max((event.start / duration) * width, next);
    slot.set(event, x <= width - 10 ? x : null);
    if (x <= width - 10) next = x + 22;
  }
  box.replaceChildren(...visibleOrder.map(event => {
    const tick = document.createElement("span");
    const x = (event.start / duration) * width, label = slot.get(event);
    const crowded = label === null && selected !== event;
    tick.className = `tick${selected === event ? " on" : ""}${arrivals.has(event.number) ? " arrive" : ""}${crowded ? " crowded" : ""}`;
    tick.style.setProperty("--shift", `${label === null ? 0 : label - x}px`);
    tick.style.left = `${(event.start / duration) * 100}%`;
    tick.style.width = `${(Math.max(0, event.end - event.start) / duration) * 100}%`;
    const span = document.createElement("span");
    span.className = "span";
    span.style.width = "100%";
    const number = document.createElement("span");
    number.className = "num";
    number.textContent = event.number;
    tick.append(span, number);
    return tick;
  }));
}

/* ---------- Saved frame at player size ("show on the slide") ---------- */

let keepZoom = false;
function showSaved(event, pin) {
  const description = describe(event);
  const position = event.number;
  const changed = selected !== event;
  selected = event;
  pinned = pin;
  const box = byId("frame-box");
  box.style.setProperty("--ratio", event.ratio.toFixed(4));
  const image = byId("saved-image");
  if (image.getAttribute("src") !== event.image) image.src = event.image;
  image.alt = `Saved frame from ${formatTime(event.peak)}. ${description.text}`;
  const [left, top, width, height] = event.box;
  const padX = Math.max(0.02, width * 0.28), padY = Math.max(0.02 * event.ratio, height * 0.28);
  const x0 = Math.max(0, left - padX), y0 = Math.max(0, top - padY);
  const x1 = Math.min(1, left + width + padX), y1 = Math.min(1, top + height + padY);
  const locator = byId("locator");
  Object.assign(locator.style, { left: `${x0 * 100}%`, top: `${y0 * 100}%`, width: `${(x1 - x0) * 100}%`, height: `${(y1 - y0) * 100}%` });
  const tag = byId("locator-tag");
  tag.dataset.full = description.authored && description.name ? `${position} · ${description.name}` : String(position);
  tag.dataset.short = String(position);
  // Zoom pans rather than scaling about the mark: the mark is centred where possible and the frame always fills the player.
  const zoom = Math.min(2.6, Math.max(1.8, 1 / (event.region.width * 1.25)));
  const pan = center => Math.min(0, Math.max(1 - zoom, 0.5 - center * zoom)) * 100;
  box.style.setProperty("--z", zoom.toFixed(2));
  box.style.setProperty("--tx", `${pan(left + width / 2).toFixed(2)}%`);
  box.style.setProperty("--ty", `${pan(top + height / 2).toFixed(2)}%`);
  // The label sits in the corner away from the mark so it never covers the mark or its tag.
  saved.classList.toggle("label-right", left + width / 2 < 0.5);
  saved.classList.toggle("label-bottom", top + height / 2 < 0.5);
  byId("saved-label").textContent = `Erased ${formatTime(event.end)} · Mark ${position}${pin ? "" : " · preview"}`;
  if (changed && !keepZoom) setZoom(false);
  saved.hidden = false;
  fitTag();
  saved.classList.toggle("preview", !pin);
  savedbar.hidden = !pin;
  playButton.hidden = pin;
  byId("close-frame").hidden = !pin;
  byId("close-label").textContent = `Back to ${formatTime(lesson.currentTime)}`;
  byId("player").classList.toggle("is-saved", true);
  renderTicks();
  updateTransport();
  if (pin) {
    say(`Viewing the saved frame of mark ${position}. Back to ${formatTime(lesson.currentTime)} returns to the lesson.`, false, true);
    savedDesc.replaceChildren(description.text + " ");
    const source = document.createElement("span");
    source.className = "src";
    source.textContent = description.source;
    savedDesc.append(source);
    const order = visibleOrder.indexOf(event);
    byId("prev").disabled = order <= 0;
    byId("next").disabled = order < 0 || order >= visibleOrder.length - 1;
  }
  for (const card of strip.querySelectorAll(".card")) card.setAttribute("aria-pressed", String(pin && card.dataset.mark === String(event.number)));
  updateSideStatus();
}

// Keep the number tag inside the visible frame: measured, because its width depends on the label and the screen.
function fitTag() {
  const locator = byId("locator"), tag = byId("locator-tag");
  const zoomed = saved.classList.contains("zoomed");
  if (zoomed) saved.classList.remove("zoomed");
  locator.classList.remove("flip-x", "flip-y");
  const bounds = saved.getBoundingClientRect(), frame = byId("frame-box").getBoundingClientRect();
  tag.textContent = frame.width < 520 ? tag.dataset.short : tag.dataset.full;
  const left = Math.max(bounds.left, frame.left), top = Math.max(bounds.top, frame.top);
  let rect = tag.getBoundingClientRect();
  if (rect.left < left + 2) locator.classList.add("flip-x");
  if (rect.top < top + 2) locator.classList.add("flip-y");
  rect = tag.getBoundingClientRect();
  if (rect.right > Math.min(bounds.right, frame.right) - 2) locator.classList.remove("flip-x");
  if (zoomed) saved.classList.add("zoomed");
}

function previewSaved(event) {
  if (pinned || replay || !lesson.paused || scanState !== "ready") return;
  showSaved(event, false);
}

function endPreview() {
  if (!pinned && selected) hideSaved(false);
}

function openSaved(event) {
  if (replay) endReplay();
  guide = null;
  if (!lesson.paused) lesson.pause();
  showSaved(event, true);
  const player = byId("player").getBoundingClientRect();
  if (player.top < 0 || player.bottom > innerHeight) byId("player").scrollIntoView({ block: "nearest", behavior: reducedMotion.matches ? "auto" : "smooth" });
  saved.focus({ preventScroll: true });
}

function hideSaved(restoreFocus) {
  if (saved.hidden && !selected) return;
  const number = selected?.number;
  const hadFocus = byId("player").contains(document.activeElement);
  saved.hidden = true;
  savedbar.hidden = true;
  playButton.hidden = false;
  byId("close-frame").hidden = true;
  byId("player").classList.remove("is-saved");
  setZoom(false);
  const wasPinned = pinned;
  selected = undefined;
  pinned = false;
  for (const card of strip.querySelectorAll(".card")) card.setAttribute("aria-pressed", "false");
  renderTicks();
  updateTransport();
  updateSideStatus();
  if (wasPinned && summary && scanState === "ready") say(lesson.paused && started ? `Paused at ${formatTime(lesson.currentTime)}. Select a mark, or press Continue.` : summary, false, true);
  if (restoreFocus && wasPinned && number) focusMark(number);
  else if (hadFocus && !byId("player").contains(document.activeElement)) playButton.focus({ preventScroll: true });
}

function setZoom(on) {
  saved.classList.toggle("zoomed", on);
  const button = byId("crop");
  button.setAttribute("aria-pressed", String(on));
  byId("crop-label").textContent = on ? "Full frame" : "Zoom";
  byId("crop-icon").setAttribute("href", on ? "#i-unzoom" : "#i-zoom");
}

function step(offset) {
  const index = visibleOrder.indexOf(selected);
  const target = visibleOrder[index + offset];
  if (index < 0 || !target) return;
  keepZoom = true;   // comparing marks keeps the zoom level, caption and return time
  showSaved(target, true);
  keepZoom = false;
}

function focusMark(number) {
  const target = strip.querySelector(`[data-mark="${number}"]`);
  quietFocus = true;
  (target ?? byId("results-title")).focus({ preventScroll: !target });
  quietFocus = false;
}

/* ---------- Replay a moment and return ---------- */

function endReplay() {
  replay = undefined;
  byId("replay-banner").hidden = true;
}

function restorePosition() {
  if (!replay) return;
  const { position, resume, mark } = replay;
  endReplay();
  lesson.pause();
  lesson.currentTime = position;
  lastTime = position;
  if (resume) playLesson().catch(() => {});
  else if (completed) say(`Paused at ${formatTime(position)}. Select a mark, or press Continue.`, false, true);
  if (mark && (document.activeElement === document.body || document.activeElement === back || byId("player").contains(document.activeElement))) focusMark(mark);
}

function replayMark() {
  if (!selected) return;
  const event = selected;
  const position = replay?.position ?? lesson.currentTime;
  const resume = replay?.resume ?? false;
  guide = null;
  hideSaved(false);
  replay = { position, resume, mark: event.number, limit: Math.min(lesson.duration, event.end + 0.12) };
  byId("replay-text").textContent = `Replaying ${formatTime(event.start)}–${formatTime(event.end)}`;
  back.textContent = `Back to ${formatTime(position)}`;
  byId("replay-banner").hidden = false;
  say(`Replaying mark ${event.number}. The lesson returns to ${formatTime(position)} on its own.`, false, true);
  lesson.currentTime = Math.max(0, event.start - 0.17);
  back.focus({ preventScroll: true });
  playLesson().catch(() => { restorePosition(); });
}

/* ---------- Playback ---------- */

function playLesson() {
  if (!inApp()) return Promise.reject(new Error("The player is not on screen."));
  return lesson.play().catch(error => {
    if (lesson.muted) throw error;
    // The browser refused sound without a fresh click (for example after a long scan): retry muted and say so.
    lesson.muted = true;
    updateMute();
    return lesson.play().then(() => say("Playing without sound because the browser blocked it. Use Unmute below the video.", false, true));
  }).catch(error => {
    say("The browser blocked playback. Press Play below the video.", true, true);
    throw error;
  });
}

// With "Pause after erased marks" on (the default), playback stops after the last erase of each caption group, or after each mark when
// it has no caption, then the next stop is planned when playback resumes. Pace plays no part.
function passesFocus(event) { return !focusMode.checked || !hasCaptions() || matchCue(event).overlaps; }

function firstStop(from = 0) {
  const marks = results.filter(event => event.end > from + 0.05 && passesFocus(event)).sort((a, b) => a.end - b.end);
  if (!marks.length) return null;
  const cue = matchCue(marks[0]).cue;
  const group = cue ? marks.filter(event => matchCue(event).cue === cue) : [marks[0]];   // the same marks the list will show
  const at = Math.max(...group.map(event => event.end)) + 0.08;
  return { at: Number.isFinite(lesson.duration) ? Math.min(lesson.duration - 0.05, at) : at, count: group.length };
}

// The one first-start path for Try, Play, a click on the video and the keyboard. restart: true only for Restart.
function startLesson(restart = false) {
  if (!clip) return;
  if (scanState === "scanning" || scanState === "idle") {
    if (restart && lesson.currentTime > 0) lesson.currentTime = 0;
    if (!pendingStart) say("Starting as soon as the scan finishes…");
    pendingStart = true;
    updateStartButton();
    updateTransport();
    return;
  }
  pendingStart = false;
  hideSaved(false);
  endReplay();
  const from = restart || lesson.ended || lesson.currentTime >= lesson.duration - 0.1 ? 0 : lesson.currentTime;
  guide = completed && !listHidden() && hold.checked ? firstStop(from) : null;
  announced = new Set(results.filter(event => event.end <= from).map(event => event.number));
  revealed = Math.max(from, restart ? 0 : revealed);
  if (restart) revealed = 0;
  lastTime = from;
  started = true;
  lesson.currentTime = from;
  if (!completed) say(scanState === "failed" ? "Playing without saved marks: this clip could not be scanned." : "Playing without saved marks. Scan again to find them.", false, true);
  renderMarks();
  updateStartButton();
  if (summary && scanState === "ready") say(summary);
  playLesson().catch(() => { guide = null; });
}

function planNextStop() {
  if (!guide && completed && hold.checked && !replay && !listHidden() && !lesson.paused) guide = firstStop(lesson.currentTime);
}

function guidePause() {
  const fresh = guide?.count ?? 0;   // the marks of the group that ended here
  guide = null;
  lesson.pause();
  renderMarks();
  // Count what the list actually shows now, so the message never asks for a mark that is not there.
  const { groups, outside } = groupsFor();
  const shown = groups.flatMap(group => group.marks).length;
  if (shown) say(`Paused: ${fresh > 1 ? `${fresh} marks were` : "1 mark was"} just erased. Select a saved mark to see it on the slide, or press Continue.`, false, true);
  else if (outside) say(`Paused: ${plural(outside, "erased mark")} ${outside === 1 ? "is" : "are"} hidden by Focus.`, false, true);
  else say("Paused.", false, true);
  const first = strip.querySelector(".card");
  if (first && (document.activeElement === startButton || document.activeElement === document.body)) {
    quietFocus = true;
    first.focus({ preventScroll: true });
    quietFocus = false;
  }
  const cards = strip.querySelector(".cards");
  if (cards) {
    // Bring the pair into view, but never scroll the slide itself out: the scroll is clamped to the space above the video.
    const overflow = cards.getBoundingClientRect().bottom + 12 - innerHeight;
    const room = Math.max(0, lesson.getBoundingClientRect().top - 8);
    const by = Math.min(overflow, room);
    if (by > 0) scrollBy({ top: by, behavior: reducedMotion.matches ? "auto" : "smooth" });
  }
}

function updateTransport() {
  const duration = Number.isFinite(lesson.duration) ? lesson.duration : 0;
  const time = lesson.currentTime;
  const atStart = time < 0.05, ended = lesson.ended || (duration && time >= duration - 0.05);
  const label = pendingStart ? `Scanning ${Math.round(progress.value)}%` : !lesson.paused ? "Pause" : ended ? "Play again" : atStart ? "Play" : "Continue";
  if (byId("play-label").textContent !== label) byId("play-label").textContent = label;
  byId("play-icon").setAttribute("href", lesson.paused ? "#i-play" : "#i-pause");
  playButton.classList.toggle("go", label === "Continue");
  playButton.disabled = !clip || scanState === "failed" && !duration;   // an early press before metadata queues the start
  playButton.setAttribute("aria-busy", String(pendingStart));
  byId("restart").disabled = !started;
  byId("start").hidden = started || pendingStart || Boolean(selected) || time > 0.05;
  seekBar.disabled = !duration;
  if (duration && String(seekBar.max) !== String(duration)) seekBar.max = duration;
  if (document.activeElement !== seekBar || !lesson.paused) seekBar.value = time;
  seekBar.style.setProperty("--p", `${duration ? (Number(seekBar.value) / duration) * 100 : 0}%`);
  const state = selected ? (pinned ? "Saved frame" : "Preview") : replay ? "Replaying" : pendingStart ? "Scanning" : !lesson.paused ? "Playing" : atStart && !started ? "Ready" : ended ? "Ended" : "Paused";
  if (byId("clock-state").textContent !== state) byId("clock-state").textContent = state;
  byId("player").classList.toggle("is-paused", lesson.paused && !atStart);
  const valueText = `${formatTime(time)} of ${formatTime(duration)}`;
  if (seekBar.getAttribute("aria-valuetext") !== valueText) seekBar.setAttribute("aria-valuetext", valueText);
  const clock = selected ? `Mark ${selected.number} of ${visibleOrder.length || results.length}` : `${formatTime(time)} / ${formatTime(duration).replace(/\.\d$/, "")}`;
  if (byId("clock-time").textContent !== clock) byId("clock-time").textContent = clock;
}

function updateMute() {
  const label = lesson.muted ? "Unmute" : "Mute";
  byId("mute-label").textContent = label;
  muteButton.setAttribute("aria-label", label);
}

function updateTime() {
  if (!clip) return;
  updateTransport();
  const time = lesson.currentTime;
  const text = clip.cues.filter(cue => cue.start <= time && time < cue.end).map(cue => cue.text).join("\n");
  if (caption.textContent !== text) caption.textContent = text;
  if (replay) {
    if (!lesson.seeking && time >= replay.limit) restorePosition();
    return;
  }
  revealed = Math.max(revealed, time);
  if (guide && listHidden()) guide = null;
  if (jumped) { jumped = false; if (guide) { guide = null; planNextStop(); } }   // a seek re-plans before any stop can fire
  if (guide && !lesson.paused && !lesson.seeking && time >= guide.at) { guidePause(); lastTime = time; return; }
  lastTime = time;
  renderMarks();
}

lesson.addEventListener("loadedmetadata", () => {
  const duration = lesson.duration;
  const valid = Number.isFinite(duration) && duration >= 0.45 && duration <= 60;
  if (valid && hasCaptions() && !clip.cues.some(cue => cue.start < duration && cue.end > 0)) {
    say("These captions all fall outside this video’s length, so no mark can be matched to a caption. Marks are listed by time.", true);
  }
  updateStartButton();
  updateTime();
  renderTicks();
});
lesson.addEventListener("durationchange", () => { updateTransport(); renderTicks(); });
lesson.addEventListener("error", () => {
  if (!clip) return;
  activeAnalysis?.abort();
  setScanUI("failed");
  say("That recording could not be opened. Try an MP4 (H.264) or WebM file in Chrome, Edge or Safari.", true);
  renderMarks();
});
lesson.addEventListener("timeupdate", updateTime);
lesson.addEventListener("seeked", () => {
  // A seek re-plans the next stop from the new position, so jumping forward never triggers an instant pause.
  if (lesson.paused && started && !selected && !replay && completed) say(`Paused at ${formatTime(lesson.currentTime)}. Select a mark, or press Continue.`, false, true);
  updateTime();
});
lesson.addEventListener("ended", () => { restorePosition(); updateTransport(); });
lesson.addEventListener("play", () => {
  if (!inApp()) { lesson.pause(); return; }
  // A late play event can arrive after the student already paused by opening a mark: only real playback closes the saved frame.
  if (selected && !lesson.paused) hideSaved(false);
  if (!replay) { guide = null; planNextStop(); }   // always plan from where playback actually starts
  updateTransport();
  if (!guide && !replay && statusLine.textContent.startsWith("Paused")) settleStatus();
});
lesson.addEventListener("pause", () => {
  updateTransport();
  if (guide && !lesson.ended && lesson.currentTime < guide.at - 0.05) guide = null;
});
lesson.addEventListener("seeking", () => { if (!replay) jumped = true; if (!replay && !guide) settleStatus(); });
lesson.addEventListener("volumechange", updateMute);
hold.addEventListener("change", () => { guide = null; planNextStop(); });
lesson.addEventListener("ratechange", () => {
  if (speed.value !== String(lesson.playbackRate)) {
    if (![...speed.options].some(option => option.value === String(lesson.playbackRate))) speed.append(new Option(`${lesson.playbackRate}×`, String(lesson.playbackRate)));
    speed.value = String(lesson.playbackRate);
  }
  renderMarks();
});
lesson.addEventListener("click", () => playButton.click());

playButton.addEventListener("click", () => {
  if (pendingStart) return;   // already queued: a second press never starts twice
  if (!started && lesson.paused) return startLesson();
  if (selected) hideSaved(false);
  if (replay) endReplay();
  if (lesson.paused) { if (lesson.ended) lesson.currentTime = 0; playLesson().catch(() => {}); }
  else lesson.pause();
});
seekBar.addEventListener("input", () => {
  if (selected) hideSaved(false);
  if (replay) endReplay();
  guide = null;
  lesson.currentTime = Number(seekBar.value);
});
muteButton.addEventListener("click", () => { lesson.muted = !lesson.muted; });
if (!document.fullscreenEnabled) fullButton.hidden = true;
// Full screen takes the player and the saved list together, so review stays reachable.
fullButton.addEventListener("click", () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else byId("lesson-area").requestFullscreen?.().catch(() => {});
});
addEventListener("resize", () => { if (selected) fitTag(); });
document.addEventListener("fullscreenchange", () => fullButton.setAttribute("aria-label", document.fullscreenElement ? "Exit full screen" : "Full screen"));

startButton.addEventListener("click", () => startLesson());
byId("restart").addEventListener("click", () => startLesson(true));
for (const button of document.querySelectorAll(".open-clip")) button.addEventListener("click", openUpload);
analyzeButton.addEventListener("click", analyzeClip);
cancelButton.addEventListener("click", () => { pendingStart = false; activeAnalysis?.abort(); updateTransport(); });
for (const button of sampleButtons) button.addEventListener("click", () => {
  if (button.getAttribute("aria-pressed") === "true" && (scanState === "ready" || scanState === "scanning")) return;
  loadExample(button.dataset.example);
});
pace.addEventListener("change", renderMarks);
focusMode.addEventListener("change", () => { pace.disabled = !focusMode.checked; renderMarks(); });
showAll.addEventListener("change", renderMarks);
speed.addEventListener("change", () => { lesson.playbackRate = Number(speed.value); });
byId("crop").addEventListener("click", () => setZoom(byId("crop").getAttribute("aria-pressed") !== "true"));
byId("replay").addEventListener("click", replayMark);
byId("prev").addEventListener("click", () => step(-1));
byId("next").addEventListener("click", () => step(1));
back.addEventListener("click", restorePosition);
byId("close-frame").addEventListener("click", () => hideSaved(true));
document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    if (pinned) { event.preventDefault(); hideSaved(true); }
    else if (selected) hideSaved(false);
    else if (replay) { event.preventDefault(); restorePosition(); }
    return;
  }
  if (!pinned || event.target.closest?.("select, input, textarea")) return;
  if (!(byId("player").contains(event.target) || event.target === document.body)) return;
  if (event.key === "ArrowLeft") { event.preventDefault(); step(-1); }
  if (event.key === "ArrowRight") { event.preventDefault(); step(1); }
});
function setListHidden(hidden) {
  const panel = byId("mark-results"), toggle = byId("toggle");
  panel.hidden = hidden;
  if (hidden) { hideSaved(false); guide = null; }
  toggle.setAttribute("aria-expanded", String(!hidden));
  toggle.textContent = hidden ? "Show list" : "Hide list";
  renderKey = "";
  renderMarks();
}
byId("toggle").addEventListener("click", () => setListHidden(!listHidden()));
byId("show-saved").addEventListener("click", () => { setListHidden(false); (strip.querySelector(".card") ?? byId("results-title")).focus({ preventScroll: false }); });
// Any change to either file input invalidates pending reads and the "Continue without captions" fallback.
function resetUploadState() {
  sourceRequest += 1;
  byId("continue-without").hidden = true;
  fileError.textContent = "";
}
for (const id of ["video-file", "caption-file"]) byId(id).addEventListener("change", resetUploadState);

function checkVideo(video) {
  if (!video) return "Choose a lesson video (.mp4 or .webm). Captions are optional.";
  if (!/^video\/(mp4|webm)$/.test(video.type) && !/\.(mp4|webm)$/i.test(video.name)) return "Choose an MP4 or WebM video.";
  if (video.size > 200 * 1024 * 1024) return "That video is over 200 MB. Trim it to a short clip first.";
  return "";
}

// Captions are optional. A missing caption file opens the video for timeline review; a broken one asks first.
function openUpload_(video, cues, request, note) {
  if (request !== sourceRequest) return;
  loadClip(video, cues, { label: "Your clip", kind: "upload", file: video.name });
  if (note) say(note, false, true);
  byId("upload-panel").open = false;
  enterApp();
  byId("results-title").focus({ preventScroll: true });
  byId("player").scrollIntoView({ block: "nearest", behavior: reducedMotion.matches ? "auto" : "smooth" });
}

byId("file-form").addEventListener("submit", async event => {
  event.preventDefault();
  const request = ++sourceRequest;
  const video = byId("video-file").files[0], captions = byId("caption-file").files[0];
  fileError.textContent = "";
  byId("continue-without").hidden = true;
  if (!video) return void (fileError.textContent = captions ? "Choose the lesson video (.mp4 or .webm). Your caption file is still selected." : checkVideo(video));
  if (checkVideo(video)) return void (fileError.textContent = checkVideo(video));
  if (!captions) return openUpload_(video, [], request, "No caption file chosen: marks are listed by time. Add captions to group them with what the teacher said.");
  try {
    if (captions.size > 1024 * 1024) throw new Error("That caption file is over 1 MB, so it is probably not the captions for a short clip.");
    const cues = parseCaptions(toWebVTT(await captions.text(), captions.name));
    openUpload_(video, cues, request);
  } catch (error) {
    if (request !== sourceRequest) return;
    const reason = error.message.replace("Choose a WebVTT caption file beginning with WEBVTT.", "That caption file is not WebVTT (.vtt) or SRT (.srt).")
      .replace("in that WebVTT file.", `in ${captions.name}. A WebVTT (.vtt) or SRT (.srt) file needs numbered or timed lines like 00:00:01.000 --> 00:00:03.000.`);
    fileError.textContent = `${reason} Choose another caption file, or continue without captions.`;
    const skip = byId("continue-without");
    skip.hidden = false;
    skip.dataset.request = String(request);
    skip.onclick = () => {
      const current = byId("video-file").files[0];
      // Only the selection that produced this error may continue; anything changed since must be submitted again.
      if (skip.dataset.request !== String(sourceRequest) || current !== video) { resetUploadState(); fileError.textContent = "Your selection changed. Press Open and scan to use it."; return; }
      const problem = checkVideo(current);
      if (problem) { fileError.textContent = problem; return; }
      skip.hidden = true; fileError.textContent = "";
      openUpload_(current, [], ++sourceRequest, "Opened without captions: marks are listed by time.");
    };
  }
});

/* ---------- Cover and app views: one click reaches the working player ---------- */

function enterApp(then) {
  const switchView = () => {
    document.body.dataset.view = "app";
    if (location.hash !== "#app") history.pushState(null, "", "#app");
    then?.();
  };
  if (document.body.dataset.view === "app") return void then?.();
  if (document.startViewTransition && !reducedMotion.matches) document.startViewTransition(switchView);
  else switchView();
}
// Leaving the player cancels queued starts, the guided pause and replays, so nothing plays behind the cover.
function showCover() {
  pendingStart = false;
  guide = null;
  endReplay();
  hideSaved(false);
  lesson.pause();
  updateTransport();
  if (document.body.dataset.view === "cover") return;
  document.body.dataset.view = "cover";
  document.querySelector(".cta [data-go=lesson]")?.focus({ preventScroll: true });
}
function inApp() { return document.body.dataset.view === "app"; }
function syncTitle() {
  document.title = inApp() && clip ? `${byId("lesson-label").textContent} · Second Look` : "Second Look: see what your teacher circled and erased";
}
new MutationObserver(syncTitle).observe(document.body, { attributes: true, attributeFilter: ["data-view"] });
addEventListener("popstate", () => {
  if (location.hash === "#app") {
    if (inApp()) return;
    document.body.dataset.view = "app";
    byId("lesson-label").focus({ preventScroll: true });
  } else showCover();
});
byId("home").addEventListener("click", () => { if (location.hash === "#app") history.pushState(null, "", location.pathname + location.search); showCover(); });
for (const button of document.querySelectorAll("[data-go]")) button.addEventListener("click", click => {
  const go = button.dataset.go;
  if (go === "skip") click.preventDefault();
  enterApp(() => {
    // Try always means the advertised 14-second sample from 0:00, even after another lesson or a private upload.
    if (go === "lesson") {
      if (clip?.example !== "transit") loadExample("transit");
      byId("lesson-area").focus({ preventScroll: true });
      startLesson(true);
    }
    else if (go === "upload") openUpload();
    else if (go === "skip") byId("lesson-area").focus();
  });
});
document.body.dataset.view = location.hash === "#app" ? "app" : "cover";

updateTransport();
loadExample("transit");
