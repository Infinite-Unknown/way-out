// End-to-end check of the built app in a real browser. Usage: node scripts/e2e.mjs [url] [shotsDir]
import { launch } from './browser.mjs';
import { mkdirSync } from 'node:fs';

const url = process.argv[2] || 'http://localhost:4173/';
const shots = process.argv[3] || 'assets/e2e';
mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, info = '') => {
  results.push({ name, ok, info });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? `  (${info})` : ''}`);
};

const b = await launch();
const errors = [];
const page = async (vp) => {
  const p = await b.newPage({ viewport: vp });
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(url);
  await p.evaluate(() => localStorage.clear());
  await p.goto(url);
  await p.waitForFunction(() => window.wayout && document.fonts.status === 'loaded');
  await p.waitForTimeout(900);
  return p;
};
const W = (p, fn, arg) => p.evaluate(fn, arg);

// 1. template run, change, compare, drill plan, print
{
  const p = await page({ width: 1440, height: 900 });
  check('first screen shows a room with people', (await p.textContent('#hero-sub')).includes('306 people'));
  await p.screenshot({ path: `${shots}/01-start.png` });
  await p.click('[data-speed="10"]');
  await p.click('#btn-primary');
  await p.waitForTimeout(1500);
  check('run starts and the clock moves', (await W(p, () => window.wayout.mode)) === 'running' && (await p.textContent('#clock')) !== '0:00');
  await p.waitForFunction(() => window.wayout.mode === 'result', null, { timeout: 90000 });
  const a = await W(p, () => window.wayout.resA);
  check('everyone gets out of the hall', a.clearance > 0 && a.trapped === 0, `clearance ${a.clearance.toFixed(1)} s`);
  check('worst crush is reported', !!a.hotspot && (await p.textContent('#stats')).includes('Worst crush'));
  await p.screenshot({ path: `${shots}/02-result.png` });
  await p.click('#btn-primary'); // Try a change
  await p.waitForTimeout(300);
  const lay = await W(p, () => window.wayout.layout('B'));
  const locked = lay.doors.find((d) => d.locked);
  const r = await W(p, (id) => window.wayout.rect('B', 'door', id), locked.id);
  await p.mouse.dblclick(r.x + r.w / 2, r.y + r.h / 2);
  await p.waitForTimeout(200);
  const lay2 = await W(p, () => window.wayout.layout('B'));
  const layA = await W(p, () => window.wayout.layout('A'));
  check(
    'double-click unlocks the side door on the copy only',
    !lay2.doors.find((d) => d.id === locked.id).locked && layA.doors.find((d) => d.id === locked.id).locked,
  );
  await p.click('#btn-primary'); // Run both
  await p.waitForFunction(() => window.wayout.mode === 'compare-result', null, { timeout: 90000 });
  await p.waitForTimeout(900);
  const [ra, rb] = await W(p, () => [window.wayout.resA, window.wayout.resB]);
  check('unlocking the side door empties the hall faster', rb.clearance < ra.clearance, `${ra.clearance.toFixed(1)} s -> ${rb.clearance.toFixed(1)} s`);
  check('delta chip shows the saving', (await p.isVisible('#delta')) && (await p.textContent('#delta-value')).startsWith('−'), (await p.textContent('#delta')).trim().replace(/\s+/g, ' '));
  await p.screenshot({ path: `${shots}/03-compare.png` });
  await p.click('#btn-plan');
  await p.waitForTimeout(1400);
  check('drill plan view opens', (await p.textContent('#hero-label')) === 'Drill plan');
  await p.screenshot({ path: `${shots}/04-drill-plan.png` });
  await p.evaluate(() => (window.print = () => (window.__printed = true)));
  await p.click('#btn-primary');
  await p.waitForTimeout(500);
  check('print builds a one-page plan', (await W(p, () => window.__printed)) === true && (await p.$$('#print-sheet table tr')).length >= 3);
  await p.emulateMedia({ media: 'print' });
  await p.screenshot({ path: `${shots}/05-print.png` });
  await p.emulateMedia({ media: 'screen' });
  await p.close();
}

// 2. draw a room from blank
{
  const p = await page({ width: 1440, height: 900 });
  await p.selectOption('#template', 'blank');
  await p.waitForTimeout(400);
  const room = await W(p, () => window.wayout.rect('A', 'room'));
  const L = await W(p, () => window.wayout.layout('A'));
  const at = (x, y) => [room.x + (x / L.width) * room.w, room.y + (y / L.height) * room.h];
  const dragLine = async (a, c) => {
    await p.mouse.move(a[0], a[1]);
    await p.mouse.down();
    await p.mouse.move(c[0], c[1], { steps: 8 });
    await p.mouse.up();
  };
  await p.click('[data-tool="wall"]');
  await dragLine(at(0, 5), at(16, 5));
  await p.click('[data-tool="door"]');
  const dp = at(4, 5);
  await p.mouse.click(dp[0], dp[1]);
  await p.click('[data-tool="crowd"]');
  await dragLine(at(1, 1), at(15, 4));
  const L2 = await W(p, () => window.wayout.layout('A'));
  check('drew a wall, an inside door and a crowd', L2.walls.length === 1 && L2.doors.length === 2 && L2.crowds.length === 1, `${L2.crowds[0]?.count} people`);
  await p.screenshot({ path: `${shots}/06-drawn.png` });
  await p.click('[data-speed="10"]');
  await p.click('#btn-primary');
  await p.waitForFunction(() => window.wayout.mode === 'result', null, { timeout: 90000 });
  const r1 = await W(p, () => window.wayout.resA);
  check('people behind the new wall leave through the inside door', r1.trapped === 0 && r1.clearance > 0, `${r1.clearance?.toFixed(1)} s`);
  await p.click('#btn-secondary'); // Edit room
  await p.click('#btn-undo'); // crowd
  await p.click('#btn-undo'); // inside door
  const L3 = await W(p, () => window.wayout.layout('A'));
  check('undo removes the crowd and the inside door', L3.crowds.length === 0 && L3.doors.length === 1);
  await p.click('#btn-redo'); // door back? no: redo restores the door, then crowd
  await p.click('#btn-redo');
  const L4 = await W(p, () => window.wayout.layout('A'));
  check('redo brings both back', L4.crowds.length === 1 && L4.doors.length === 2);
  // remove the inside door with the eraser -> people are trapped
  await p.click('[data-tool="erase"]');
  await p.mouse.click(dp[0], dp[1]);
  await p.click('#btn-primary');
  await p.waitForFunction(() => window.wayout.mode === 'result', null, { timeout: 90000 });
  const r2 = await W(p, () => window.wayout.resA);
  check(
    'without the inside door people are reported trapped',
    r2.trapped > 0 && r2.clearance === null && (await p.textContent('#hero-label')) === 'Not everyone gets out',
    `${r2.trapped} trapped`,
  );
  await p.screenshot({ path: `${shots}/07-trapped.png` });
  await p.click('#btn-secondary'); // Edit room
  await p.click('#room summary');
  await p.fill('#room-w', '18');
  await p.press('#room-w', 'Enter');
  await p.$eval('#room-slow', (el) => {
    el.value = '0.3';
    el.dispatchEvent(new Event('change'));
  });
  const L5 = await W(p, () => window.wayout.layout('A'));
  check('room width and slow-walker share can be changed', L5.width === 18 && Math.abs(L5.slowShare - 0.3) < 1e-9 && L5.doors[0].y === L5.height);
  const before = await W(p, () => JSON.stringify(window.wayout.layout('A')));
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await p.click('#btn-share');
  const link = p.url();
  const p2 = await b.newPage({ viewport: { width: 1200, height: 800 } });
  await p2.goto(link);
  await p2.waitForFunction(() => window.wayout);
  await p2.waitForTimeout(500);
  const after = await p2.evaluate(() => JSON.stringify(window.wayout.layout('A')));
  check('share link reopens the same room', before === after);
  await p2.close();
  await p.close();
}

// 3. phone width
{
  const p = await page({ width: 375, height: 812 });
  const overflow = await W(p, () => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('no sideways scroll at 375 px', overflow <= 0, `${overflow}px`);
  await p.screenshot({ path: `${shots}/08-phone.png`, fullPage: true });
  await p.close();
}

check('no console errors', errors.length === 0, errors.join(' | '));
await b.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
