// Records raw footage of the real app for the demo video: CDP screencast at 2x device scale
// (1440x900 viewport -> 2880x1800 frames). Nothing is drawn into the page. Mouse moves, clicks,
// marks and element rectangles are logged to recording/raw/run.json; edit.mjs turns it into the video.
// Usage: npx vite preview --port 4173, then: node scripts/video/record.mjs [http://localhost:4173/]
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { launch } from '../browser.mjs';

const url = process.argv[2] || 'http://localhost:4173/';
const root = resolve(import.meta.dirname, '..', '..');
const rawDir = join(root, 'recording', 'raw');
const framesDir = join(rawDir, 'frames');
const VW = 1440;
const VH = 900;
rmSync(framesDir, { recursive: true, force: true });
mkdirSync(framesDir, { recursive: true });

const browser = await launch({ scale: 2 }); // headless screencast is only 2x with the forced scale factor
const page = await browser.newPage({ viewport: { width: VW, height: VH }, deviceScaleFactor: 2 });
const now = () => Date.now() / 1000;
const wait = (ms) => page.waitForTimeout(ms);
const run = { viewport: { width: VW, height: VH }, scale: 2, frames: [], marks: {}, moves: [], clicks: [] };

// ---- screencast
const cdp = await page.context().newCDPSession(page);
let n = 0;
const pending = [];
cdp.on('Page.screencastFrame', async (f) => {
  const i = ++n;
  const file = `${String(i).padStart(6, '0')}.jpg`;
  run.frames.push({ file, t: f.metadata.timestamp });
  pending.push(import('node:fs/promises').then((fs) => fs.writeFile(join(framesDir, file), Buffer.from(f.data, 'base64'))));
  try {
    await cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId });
  } catch {
    /* page closing */
  }
});

// ---- helpers
const R = (sel) =>
  page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return r.width && r.height ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
  }, sel);
const appRect = (which, kind, id) => page.evaluate(([w, k, i]) => window.wayout.rect(w, k, i), [which, kind, id]);
/** world-space rect (metres) on plan A or B -> CSS px */
const worldRect = async (which, x, y, w, h) => {
  const room = await appRect(which, 'room');
  const L = await page.evaluate((q) => window.wayout.layout(q), which);
  const sx = room.w / L.width;
  const sy = room.h / L.height;
  return { x: room.x + x * sx, y: room.y + y * sy, w: w * sx, h: h * sy };
};
async function mark(name, rects = {}) {
  const out = {};
  for (const [k, v] of Object.entries(rects)) out[k] = typeof v === 'string' ? await R(v) : await v;
  run.marks[name] = { t: now(), rects: out };
  console.log('mark', name);
}

let mx = VW / 2;
let my = VH / 2 + 120;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
async function moveTo(x, y, dur = 700) {
  const x0 = mx;
  const y0 = my;
  const steps = Math.max(8, Math.round(dur / 16));
  const t0 = now();
  for (let i = 1; i <= steps; i++) {
    const e = ease(i / steps);
    mx = x0 + (x - x0) * e;
    my = y0 + (y - y0) * e;
    await page.mouse.move(mx, my);
    run.moves.push({ t: now(), x: mx, y: my });
    await wait(dur / steps / 2);
  }
  run.moves.push({ t: now(), x: mx, y: my, end: t0 });
}
const centre = (r) => [r.x + r.w / 2, r.y + r.h / 2];
async function click(sel, dur = 700) {
  const r = typeof sel === 'string' ? await R(sel) : sel;
  const [x, y] = centre(r);
  await moveTo(x, y, dur);
  await wait(120);
  run.clicks.push({ t: now(), x, y });
  await page.mouse.click(x, y);
}
async function dragTo(x1, y1, dur = 900) {
  await page.mouse.down();
  run.clicks.push({ t: now(), x: mx, y: my, kind: 'down' });
  await moveTo(x1, y1, dur);
  await page.mouse.up();
  run.clicks.push({ t: now(), x: mx, y: my, kind: 'up' });
}
const waitMode = (m, timeout = 120000) => page.waitForFunction((q) => window.wayout.mode === q, m, { timeout });

// ---- go
await page.goto(url);
await page.evaluate(() => localStorage.clear());
await page.mouse.move(mx, my);
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: VW * 2, maxHeight: VH * 2, everyNthFrame: 1 });
await wait(300);
await mark('load');
await page.goto(url);
await page.waitForFunction(() => window.wayout && document.fonts.status === 'loaded');
await mark('loaded');
await wait(2600);

const L = await page.evaluate(() => window.wayout.layout('A'));
const lockedId = L.doors.find((d) => d.locked).id;
await mark('edit', {
  plan: '#plan-a',
  room: appRect('A', 'room'),
  chairsL: worldRect('A', 2, 5, 9, 9),
  chairsR: worldRect('A', 13, 5, 9, 9),
  stage: worldRect('A', 4, 0, 16, 3),
  exitC: appRect('A', 'door', lockedId),
  exitCsign: worldRect('A', 24.1, 8.3, 2.3, 1.4),
  exitsList: '#exits',
  exitRowC: '#exits li:nth-child(3)',
  primary: '#btn-primary',
  hero: '.hero',
  sub: '#hero-sub',
});
await moveTo(...centre(await worldRect('A', 6, 9, 1, 1)), 900);
await wait(1500);
await moveTo(...centre(await worldRect('A', 22.8, 9, 0.5, 0.5)), 900);
await wait(2200);

// run
await click('#btn-primary', 900);
await mark('run', { plan: '#plan-a', aisle: worldRect('A', 10.5, 4.5, 3, 10), clock: '#clock', sub: '#hero-sub', speed: '#speed' });
await moveTo(1240, 760, 900);
await wait(9000);
await mark('running', { aisle: worldRect('A', 10.5, 4.5, 3, 10), left: worldRect('A', 0, 3, 3, 9), clock: '#clock' });
await waitMode('result');
await wait(400);
const resA = await page.evaluate(() => window.wayout.resA);
const hs = resA.hotspot;
await mark('result', {
  clock: '#clock',
  hero: '.hero',
  stats: '#stats',
  crush: '#stats .stat:nth-child(3)',
  t90: '#stats .stat:nth-child(1)',
  hotspot: appRect('A', 'hotspot'),
  primary: '#btn-primary',
  exits: '#exits',
  plan: '#plan-a',
});
await wait(4200);

// change
await click('#btn-primary', 900);
await wait(600);
await mark('compare-edit', { plans: '#plans', planA: '#plan-a', planB: '#plan-b', primary: '#btn-primary', clockA: '#clock-a' });
await wait(1600);
const doorB = await appRect('B', 'door', lockedId);
await moveTo(...centre(doorB), 1100);
await wait(300);
await mark('unlock', { door: doorB, sign: worldRect('B', 24.1, 8.3, 2.3, 1.4), exitRowC: '#exits li:nth-child(3)' });
run.clicks.push({ t: now(), x: mx, y: my, kind: 'double' });
await page.mouse.dblclick(mx, my);
await wait(1200);
await mark('unlocked', { door: appRect('B', 'door', lockedId), exitRowC: '#exits li:nth-child(3)', inspector: '#inspector' });
await wait(800);
await click('#btn-primary', 900);
await mark('compare-run', { planA: '#plan-a', planB: '#plan-b', clockA: '#clock-a', clockB: '#clock-b' });
await moveTo(1240, 800, 900);
await wait(8000);
await mark('compare-running', { planA: '#plan-a', planB: '#plan-b', rightB: worldRect('B', 18, 4, 6, 11) });
await waitMode('compare-result');
await wait(300);
await mark('compare-result', {
  delta: '#delta',
  clock: '#clock',
  hero: '.hero',
  planA: '#plan-a',
  planB: '#plan-b',
  clockA: '#clock-a',
  clockB: '#clock-b',
  exitRowC: '#exits li:nth-child(3)',
  plans: '#plans',
  roomA: appRect('A', 'room'),
  roomB: appRect('B', 'room'),
});
await wait(4500);

// drill plan
await click('#btn-plan', 900);
await mark('plan', { planB: '#plan-b', exits: '#exits', primary: '#btn-primary', hero: '.hero' });
await wait(4200);
await mark('plan-done', { planB: '#plan-b', exits: '#exits', primary: '#btn-primary', zoneArrows: worldRect('B', 18, 3, 6, 12) });
await page.evaluate(() => (window.print = () => {}));
await click('#btn-primary', 800);
await mark('print');
await wait(600);
// the real printed page, from the browser's own print engine
await page.pdf({ path: join(rawDir, 'print.pdf'), format: 'A4', landscape: true, printBackground: true });
execFileSync('pdftoppm', ['-png', '-r', '220', '-singlefile', join(rawDir, 'print.pdf'), join(rawDir, 'print')]);
await wait(1500);

// draw a room from blank
await click('#btn-secondary', 700); // back to simulation
await wait(500);
await moveTo(...centre(await R('#template')), 800);
await page.selectOption('#template', 'blank');
await wait(1200);
await mark('blank', { plan: '#plan-a', room: appRect('A', 'room'), tools: '#tools' });
const BL = await page.evaluate(() => window.wayout.layout('A'));
const roomB = await appRect('A', 'room');
const at = (x, y) => [roomB.x + (x / BL.width) * roomB.w, roomB.y + (y / BL.height) * roomB.h];
await click('[data-tool="wall"]', 800);
await mark('tool-wall', { tool: '[data-tool="wall"]' });
await moveTo(...at(0, 4.5), 800);
await dragTo(...at(16, 4.5), 1100);
await wait(300);
await click('[data-tool="door"]', 800);
await mark('tool-door', { tool: '[data-tool="door"]' });
await moveTo(...at(11, 4.5), 800);
run.clicks.push({ t: now(), x: mx, y: my });
await page.mouse.click(mx, my);
await wait(500);
await click('[data-tool="crowd"]', 800);
await mark('tool-crowd', { tool: '[data-tool="crowd"]' });
await moveTo(...at(1, 0.75), 800);
await dragTo(...at(15, 4), 1100);
await wait(500);
await mark('drawn', { plan: '#plan-a', room: appRect('A', 'room'), inspector: '#inspector', primary: '#btn-primary' });
await click('[data-speed="10"]', 700);
await click('#btn-primary', 700);
await mark('blank-run', { plan: '#plan-a', clock: '#clock' });
await moveTo(1240, 800, 700);
await waitMode('result');
await wait(300);
await mark('blank-result', { plan: '#plan-a', clock: '#clock', hero: '.hero', stats: '#stats' });
await wait(2500);

// method
await click('#link-method', 900);
await wait(500);
await mark('method', { dialog: '#method', flow: '#method p:nth-of-type(2)', limits: '#method p:nth-of-type(4)' });
await wait(6000);
await mark('end');
await wait(500);
await cdp.send('Page.stopScreencast');
await Promise.all(pending);
await browser.close();
writeFileSync(join(rawDir, 'run.json'), JSON.stringify(run));
const span = run.frames.at(-1).t - run.frames[0].t;
console.log(`frames ${run.frames.length}, ${span.toFixed(1)} s, ${(run.frames.length / span).toFixed(1)} fps; clearance A ${resA.clearance}`);
