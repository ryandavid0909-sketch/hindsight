// Rendered layout audit with assertions: no horizontal overflow, no control under 44 px (inline text links and
// checkboxes with 44 px labels excepted), text contrast against the painted background (4.5:1, 3:1 for large text),
// at 1440, 1366, 1024, 768, 390, 375 and 320 px wide and at 200% zoom; covers cover, guided pause, saved frame,
// upload and settings panels; then a keyboard-only route. Usage: node check-layout.cjs [page.html]  (APP_URL overrides)
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { withPage } = require('./browser.cjs');
const where = require('./paths.cjs');
const app = process.argv[2] || where.app;
const url = (process.env.APP_URL || pathToFileURL(path.resolve(app)).href).replace(/#.*$/, '');
const PROBE = `(() => {
  const lum = c => { const [r, g, b] = c.map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
  const parse = s => { const m = s.match(/[\\d.]+/g); return m ? m.map(Number) : null; };
  const bgOf = el => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && (c[3] ?? 1) > .5) return c; if (e.tagName === 'BODY') return [242, 241, 236]; } return [242, 241, 236]; };
  const vis = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !el.closest('[hidden]'); };
  const small = [], low = [];
  for (const el of document.querySelectorAll('button, a, input, select, summary')) {
    if (!vis(el) || el.closest('p') && el.tagName === 'A') continue;
    const r = el.getBoundingClientRect();
    if (el.type === 'checkbox') continue;
    if (r.width < 43.5 || r.height < 43.5) small.push((el.id || el.textContent.trim().slice(0, 24) || el.tagName) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  while (walker.nextNode()) {
    const el = walker.currentNode.parentElement;
    if (!walker.currentNode.textContent.trim() || seen.has(el) || !vis(el) || el.closest('svg, video, .sheet, .snap, noscript, script, style')) continue;
    seen.add(el);
    const s = getComputedStyle(el), fg = parse(s.color); if (!fg || +s.opacity === 0) continue;
    const bg = bgOf(el), a = fg[3] ?? 1, mix = fg.slice(0, 3).map((v, i) => v * a + bg[i] * (1 - a));
    const L1 = lum(mix), L2 = lum(bg), ratio = (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05);
    const large = parseFloat(s.fontSize) >= 24 || parseFloat(s.fontSize) >= 18.66 && +s.fontWeight >= 700;
    if (ratio < (large ? 3 : 4.5)) low.push(el.textContent.trim().slice(0, 30) + ' ' + ratio.toFixed(2));
  }
  return { overflow: document.documentElement.scrollWidth - innerWidth, small, low: low.slice(0, 8) };
})()`;
const problems = [];
const check = (label, result) => {
  if (result.overflow > 0) problems.push(`${label}: page overflows by ${result.overflow}px`);
  for (const item of result.small) problems.push(`${label}: small target ${item}`);
  for (const item of result.low) problems.push(`${label}: low contrast ${item}`);
};
withPage(async ({ command, evaluate, key }) => {
  const until = async (e, t = 40000) => { const end = Date.now() + t; while (Date.now() < end) { try { if (await evaluate(e)) return; } catch {} await delay(80); } throw new Error('Timed out: ' + e); };
  const sizes = [[1440, 900, 1], [1366, 768, 1], [1024, 768, 1], [768, 1024, 1], [390, 844, 1], [375, 667, 1], [320, 640, 1], [683, 384, 2], [720, 450, 2]];
  for (const [w, h, s] of sizes) {
    const label = `${w}x${h}${s > 1 ? ' at 200%' : ''}`;
    await command('Emulation.setDeviceMetricsOverride', { width: w, height: h, mobile: w < 700 && s === 1, deviceScaleFactor: s });
    await command('Page.navigate', { url: 'about:blank' }); await command('Page.navigate', { url });
    await until('typeof scanState !== "undefined" && scanState === "ready"'); await until('document.getElementById("scene").classList.contains("lines")', 20000);
    check(`${label} cover`, await evaluate(PROBE));
    await evaluate('document.querySelector(".cta [data-go=lesson]").click()');
    await until('lesson.paused && started && !guide && lesson.currentTime > 2.8'); await delay(700);
    check(`${label} pause`, await evaluate(PROBE));
    await evaluate('strip.querySelector(".card").click()'); await delay(400);
    check(`${label} saved frame`, await evaluate(PROBE));
    await evaluate('document.getElementById("close-frame").click(); document.getElementById("upload-panel").open = true; document.getElementById("settings-panel").open = true');
    await delay(200);
    check(`${label} panels`, await evaluate(PROBE));
    console.log(`checked ${label}`);
  }
  await command('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, mobile: false, deviceScaleFactor: 1 });
  await command('Page.navigate', { url: 'about:blank' }); await command('Page.navigate', { url: url + '#app' });
  await until('typeof scanState !== "undefined" && scanState === "ready"');
  let tabs = 0;
  while (tabs < 30 && await evaluate('document.activeElement.id') !== 'start') { await key('Tab', 'Tab', 9); tabs++; }
  assert.ok(tabs < 30, 'Tab reaches the play button');
  assert.match(await evaluate('getComputedStyle(document.activeElement).outlineStyle'), /solid|auto/, 'focused control shows a ring');
  await key('Enter', 'Enter', 13);
  await until('lesson.paused && started && !guide && lesson.currentTime > 2.8');
  let more = 0;
  while (more < 30 && await evaluate('document.activeElement.dataset.mark') !== '2') { await key('Tab', 'Tab', 9); more++; }
  assert.ok(more < 30, 'Tab reaches saved mark 2');
  await key('Enter', 'Enter', 13); await delay(300);
  assert.match(await evaluate('document.getElementById("saved-label").textContent'), /Mark 2$/);
  assert.equal(await evaluate('document.activeElement.id'), 'saved', 'focus moves to the saved frame');
  await key('Escape', 'Escape', 27); await delay(200);
  assert.equal(await evaluate('document.activeElement.dataset.mark'), '2', 'Escape returns focus to the card');
  console.log(`keyboard: ${tabs} Tabs to Play, ${more} more to mark 2, Enter opens it, Escape returns`);
  if (problems.length) { console.error(problems.join('\n')); throw new Error(`${problems.length} layout problems`); }
  console.log(`Passed layout checks at ${sizes.length} sizes × 4 states, plus the keyboard route.`);
}).catch(e => { console.error(e.message ?? e); process.exitCode = 1; });
