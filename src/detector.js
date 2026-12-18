"use strict";
// Second Look's pen-mark detector (see docs/HOW-IT-WORKS.md). Fed 10 samples a second at 200 px, it reports
// red marks that appear and are then erased. Red present through the first three samples after the start or a
// slide change is learned as part of the slide (for example a logo) and ignored. A slide change clears that
// mask; red held longer than 10 s is learned too; red that keeps moving (a pointer) is rejected. A mark is filed
// under the caption it overlaps longest in time, ties going to the caption containing the peak frame, then the
// earlier caption. The optional Focus filter uses a reading-time estimate: a mark passes when it disappears
// within the estimated reading time of a caption on screen at that moment.

function makePenDetector(width, height) {
  const total = width * height;
  const minimum = Math.max(8, total * 0.0004);
  let previous;
  let active;
  let quiet = 0;
  const learnFrames = 3;
  const mask = new Uint8Array(total);
  const redNow = new Uint8Array(total);
  const inkNow = new Uint8Array(total), inkBefore = new Uint8Array(total);   // unmasked red, this and previous sample
  const maxHold = 10;   // seconds; red held longer is treated as part of the slide

  function maskCurrentRed() {
    for (let pixel = 0; pixel < total; pixel += 1) {
      if (!redNow[pixel]) continue;
      const x = pixel % width, y = Math.floor(pixel / width);
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < width && ny < height) mask[ny * width + nx] = 1;
      }
    }
  }

  // Ink stays where it was drawn; a moving pointer leaves its previous position. Share of the previous sample's red still red now.
  function persistence() {
    let before = 0, kept = 0;
    for (let pixel = 0; pixel < total; pixel += 1) if (inkBefore[pixel]) { before += 1; if (inkNow[pixel]) kept += 1; }
    return before ? kept / before : 1;
  }

  function finish(completed) {
    const duration = completed.gap - completed.start;
    if (duration < 0.23 || duration > maxHold) return;
    if (completed.moves >= 2 && completed.keep / completed.moves < 0.4) return;   // moving pointer, not erased ink
    return { start: completed.start, end: completed.gap, peak: completed.peak, box: completed.box };
  }
  let learning = null;
  let learnLeft = learnFrames;

  function learn() {
    if (!learning) learning = redNow.slice();
    else for (let pixel = 0; pixel < total; pixel += 1) learning[pixel] &= redNow[pixel];
    learnLeft -= 1;
    if (learnLeft > 0) return;
    for (let pixel = 0; pixel < total; pixel += 1) {
      if (!learning[pixel]) continue;
      const x = pixel % width, y = Math.floor(pixel / width);
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < width && ny < height) mask[ny * width + nx] = 1;
      }
    }
    learning = null;
  }

  return function sample(time, pixels) {
    let count = 0;
    let changed = 0;
    let left = width, right = -1, top = height, bottom = -1;

    for (let pixel = 0; pixel < total; pixel += 1) {
      const offset = pixel * 4;
      const red = pixels[offset], green = pixels[offset + 1], blue = pixels[offset + 2];
      if (previous && (Math.abs(red - previous[offset]) + Math.abs(green - previous[offset + 1]) +
                       Math.abs(blue - previous[offset + 2])) > 105) changed += 1;
      inkBefore[pixel] = inkNow[pixel];
      inkNow[pixel] = 0;
      if (red < 140 || red - green < 56 || red - blue < 45) { redNow[pixel] = 0; continue; }
      redNow[pixel] = 1;
      if (mask[pixel]) continue;
      inkNow[pixel] = 1;
      const x = pixel % width, y = Math.floor(pixel / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      count += 1;
    }
    previous = pixels;

    const boxWidth = right - left + 1;
    const boxHeight = bottom - top + 1;
    const filledRegion = boxWidth > width * 0.08 && boxHeight > height * 0.06 &&
      count / (boxWidth * boxHeight) > 0.58;
    if (changed > total * 0.26 || count > total * 0.12 || filledRegion) {
      // A new slide: forget the old slide's static red so a mark drawn where a logo used to be is found; relearn what stays.
      if (changed > total * 0.26) mask.fill(0);
      active = undefined;
      quiet = 0;
      learning = null;
      learnLeft = learnFrames;
      return;
    }
    if (learnLeft > 0) {
      learn();
      quiet = count < minimum ? quiet + 1 : 0;
      return;
    }

    if (count >= minimum) {
      if (!active && quiet < 2) {
        quiet = 0;
        return;
      }
      let closed;
      if (active && active.gap !== null) {
        // After a one-sample gap, red far from the current stroke is a new mark, not a dropout of the same one.
        const [ul, ut, ur, ub] = active.union, padX = Math.max(4, (ur - ul) * 0.15), padY = Math.max(4, (ub - ut) * 0.15);
        if (right < ul - padX || left > ur + padX || bottom < ut - padY || top > ub + padY) { closed = finish(active); active = undefined; }
      }
      if (active && time - active.start > maxHold) {
        // Held far longer than a pen mark: learn it as part of the slide so later marks are still found.
        maskCurrentRed();
        active = undefined;
        quiet = 0;
        return;
      }
      if (!active) active = { start: time, peak: time, pixels: 0, gap: null, union: [left, top, right, bottom], moves: 0, keep: 0 };
      else if (active.gap === null) { active.moves += 1; active.keep += persistence(); }
      active.gap = null;
      active.union = [Math.min(active.union[0], left), Math.min(active.union[1], top), Math.max(active.union[2], right), Math.max(active.union[3], bottom)];
      if (count > active.pixels) {
        active.pixels = count;
        active.peak = time;
        active.box = [left / width, top / height, boxWidth / width, boxHeight / height];
      }
      quiet = 0;
      return closed;
    }

    quiet += 1;
    if (!active) return;
    if (active.gap === null) {
      active.gap = time;
      return;
    }

    const completed = active;
    active = undefined;
    return finish(completed);
  };
}

function readTimestamp(value) {
  if (!/^(?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{3}$/.test(value)) return Number.NaN;
  return value.split(":").reduce((seconds, unit) => seconds * 60 + Number(unit), 0);
}

function parseCaptions(file) {
  const normalized = file.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  if (!/^WEBVTT(?=\s|$)/.test(normalized)) throw new Error("Choose a WebVTT caption file beginning with WEBVTT.");
  const entities = { amp: "&", lt: "<", gt: ">", nbsp: " ", lrm: "", rlm: "" };
  const cues = [];
  for (const block of normalized.split(/\n\s*\n/).slice(1)) {
    if (/^(NOTE(?:\s|$)|STYLE\s|REGION\s)/.test(block)) continue;
    const lines = block.split("\n");
    const line = lines.findIndex(value => value.includes(" --> "));
    if (line < 0) continue;
    const [startPart, endPart] = lines[line].trim().split(/\s+-->\s+/);
    if (!endPart) continue;
    const start = readTimestamp(startPart);
    const end = readTimestamp(endPart.split(/\s+/)[0]);
    const text = lines.slice(line + 1).join("\n").replace(/<[^>]*>/g, "")
      .replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, match => entities[match.slice(1, -1)]).trim();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && text) {
      cues.push({ id: cues.length + 1, start, end, text });
    }
  }
  if (!cues.length) throw new Error("No valid timed captions were found in that WebVTT file.");
  return cues.sort((first, second) => first.start - second.start);
}

function associateCue(event, cues, wordsPerMinute, playbackRate) {
  const epsilon = 1e-6;
  const peak = event.peak ?? (event.start + event.end) / 2;
  let cue = null, best = 0;
  for (const candidate of cues) {
    const overlap = Math.min(candidate.end, event.end) - Math.max(candidate.start, event.start);
    if (overlap <= epsilon) continue;
    if (!cue || overlap > best + epsilon) { cue = candidate; best = overlap; continue; }
    if (overlap < best - epsilon) continue;
    const holds = item => item.start <= peak && peak < item.end;
    if (holds(candidate) !== holds(cue)) { if (holds(candidate)) cue = candidate; continue; }
    if (candidate.start < cue.start - epsilon || (Math.abs(candidate.start - cue.start) <= epsilon && candidate.id < cue.id)) cue = candidate;
  }
  const readingEnd = item => Math.min(item.end, item.start + item.text.split(/\s+/).length * 60 * playbackRate / wordsPerMinute);
  const overlaps = cues.some(item => item.start < event.end && event.end <= item.end && event.end <= readingEnd(item));
  return { cue, overlaps };
}

if (typeof module !== "undefined") module.exports = { makePenDetector, parseCaptions, associateCue };
