// Synthetic detector probes (200×113 RGBA at 10 Hz). Diagnostic regressions, not classroom accuracy.
// Usage: node tests/detector-probes.test.cjs
const assert = require('node:assert/strict');
const { makePenDetector } = require(require('./paths.cjs').detector);
const W = 200, H = 113;

// marks: [startFrame, stopFrame, x, y, w, h, {move, grow, drop:[frames]}]; extra: per-frame hook (noise, slide cut)
function run(marks, frames = 90, extra) {
  const step = makePenDetector(W, H), events = [];
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < frames; i += 1) {
    const frame = new Uint8ClampedArray(W * H * 4).fill(255);
    for (const [start, stop, x, y, w, h, o = {}] of marks) {
      if (i < start || i >= stop || o.drop?.includes(i)) continue;
      const left = x + (o.move ? (i - start) * o.move : 0);
      const width = o.grow ? Math.min(w, Math.max(3, Math.round(w * (i - start + 1) / o.grow))) : w;
      for (let j = 0; j < h; j += 1) for (let k = 0; k < width; k += 1) {
        const px = left + k, py = y + j;
        if (px < 0 || px >= W || py >= H) continue;
        const offset = 4 * (py * W + px); frame[offset] = 210; frame[offset + 1] = frame[offset + 2] = 40;
      }
    }
    extra?.(i, frame, rand);
    const hit = step(i / 10, frame);
    if (hit) events.push([+hit.start.toFixed(1), +hit.end.toFixed(1)]);
  }
  return events;
}
const results = [];
const check = (name, actual, test, note = '') => { test(actual); results.push(name); console.log(`ok  ${name} ${JSON.stringify(actual)}${note ? ' · ' + note : ''}`); };

check('two distant marks with one clear sample stay separate', run([[6, 14, 20, 50, 20, 3], [15, 23, 140, 50, 20, 3]]), e => assert.equal(e.length, 2));
check('two distant marks with two clear samples stay separate', run([[6, 14, 20, 50, 20, 3], [16, 24, 140, 50, 20, 3]]), e => assert.equal(e.length, 2));
check('a one-sample dropout of the same stroke stays one mark', run([[6, 24, 40, 50, 20, 3, { drop: [14] }]]), e => assert.deepEqual(e, [[0.6, 2.4]]));
check('a mark drawn slowly over 1.5 s is one mark', run([[6, 30, 40, 40, 30, 4, { grow: 15 }]]), e => assert.equal(e.length, 1));
check('a mark held 5.1 s is kept', run([[6, 57, 20, 50, 20, 3]]), e => assert.deepEqual(e, [[0.6, 5.7]]));
check('a red 4×4 pointer moving 7 px per sample is not a mark', run([[6, 22, 20, 50, 4, 4, { move: 7 }]]), e => assert.equal(e.length, 0));
check('compression-like noise on a static mark keeps one mark', run([[6, 20, 60, 50, 22, 4]], 40, (i, f, rand) => {
  for (let p = 0; p < f.length; p += 4) { const n = (rand() - .5) * 24; f[p] += n; f[p + 1] += n; f[p + 2] += n; }
}), e => assert.equal(e.length, 1));
check('a slide cut during a mark resets without a false mark', run([[6, 30, 60, 50, 22, 4]], 50, (i, f) => { if (i >= 18) for (let p = 0; p < f.length; p += 4) { f[p] = 30; f[p + 1] = 60; f[p + 2] = 90; } }), e => assert.equal(e.length, 0));
check('red held 12 s becomes part of the slide; a later mark is still found', run([[4, 200, 5, 20, 12, 12], [150, 160, 120, 60, 20, 3]], 175), e => assert.deepEqual(e, [[15, 16]]));

// Slide changes: frames ≥ 10 switch to a grey slide. The first slide's red graphic sits at x40.
const grey = (i, f) => { if (i >= 10) for (let p = 0; p < f.length; p += 4) if (f[p] === 255 && f[p + 1] === 255) f[p] = f[p + 1] = f[p + 2] = 185; };
const cut = (marks, frames = 45) => run(marks, frames, grey);
check('after a slide change, a mark where the old red graphic was is found', cut([[0, 10, 40, 30, 20, 3], [20, 30, 40, 30, 20, 3]]), e => assert.deepEqual(e, [[2, 3]]));
check('after a slide change, a mark elsewhere is found the same way', cut([[0, 10, 40, 30, 20, 3], [20, 30, 100, 30, 20, 3]]), e => assert.deepEqual(e, [[2, 3]]));
check('a logo on both slides stays ignored across the cut', cut([[0, 45, 150, 90, 12, 8]]), e => assert.equal(e.length, 0));
check('a logo on both slides plus a mark on slide 2: only the mark', cut([[0, 45, 150, 90, 12, 8], [20, 30, 60, 40, 20, 3]]), e => assert.deepEqual(e, [[2, 3]]));
check('a cut with no ink makes no phantom event', cut([]), e => assert.equal(e.length, 0));

// Recorded limits (not fixed): new persistent red that appears mid-slide hides marks drawn in the next 10 s.
const limit = run([[4, 70, 5, 50, 20, 3], [8, 16, 35, 50, 20, 3], [25, 34, 130, 50, 20, 3]], 70);
console.log(`limit  persistent red appearing at 0.4 s, then two marks within 7 s → ${JSON.stringify(limit)} (expected [] — documented limit)`);
const slowPointer = run([[6, 22, 20, 50, 4, 4, { move: 1 }]]);
console.log(`limit  red pointer creeping 1 px per sample → ${JSON.stringify(slowPointer)} (slow pointers can still be reported as a mark)`);
console.log(`Passed ${results.length} detector probes.`);
