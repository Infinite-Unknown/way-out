// Cuts the raw recording (recording/raw, from record.mjs) and the voice-over (voiceover.mjs) into
// assets/demo.mp4: eased zoom-to-focus camera over the 2x capture, callouts synced to the voice
// (spotlight, ring drawn on, label with leader line, pulse on numbers), drawn cursor with click ripples,
// captions, title and end cards, and a music bed that ducks under the voice.
// Every camera target and callout comes from element rectangles logged during the recording.
// Usage: node scripts/video/edit.mjs [--jobs 4] [--preview 12.5,40]
import { execFileSync, spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { launch } from '../browser.mjs';

const root = resolve(import.meta.dirname, '..', '..');
const helios = resolve(root, '..', '..');
const rawDir = join(root, 'recording', 'raw');
const workDir = join(root, 'recording', 'work');
mkdirSync(workDir, { recursive: true });
mkdirSync(join(root, 'assets'), { recursive: true });
const run = JSON.parse(readFileSync(join(rawDir, 'run.json'), 'utf8'));
const VOD = JSON.parse(readFileSync(join(root, 'recording', 'vo', 'durations.json'), 'utf8'));
const VOT = Object.fromEntries(JSON.parse(readFileSync(join(root, 'scripts', 'video', 'voiceover.json'), 'utf8')).map((l) => [l.id, l.text]));
const args = process.argv.slice(2);
const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const FPS = 60;
const JOBS = +(opt('--jobs') || 4);

// ---------- source clock
const t0 = run.frames[0].t;
const frames = run.frames.map((f) => ({ file: f.file, t: f.t - t0 }));
const M = Object.fromEntries(Object.entries(run.marks).map(([k, v]) => [k, v.t - t0]));
const R = (at, name) => {
  const r = run.marks[at]?.rects?.[name];
  if (!r) throw new Error(`no rect ${name} at ${at}`);
  return r;
};
const union = (...rs) => {
  const x = Math.min(...rs.map((r) => r.x));
  const y = Math.min(...rs.map((r) => r.y));
  return { x, y, w: Math.max(...rs.map((r) => r.x + r.w)) - x, h: Math.max(...rs.map((r) => r.y + r.h)) - y };
};
const moves = run.moves.map((m) => ({ t: m.t - t0, x: m.x, y: m.y }));
const clicks = run.clicks.map((c) => ({ ...c, t: c.t - t0 }));
function frameAt(src) {
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid].t <= src + 1e-4) lo = mid;
    else hi = mid - 1;
  }
  return frames[lo].file;
}
function mouseAt(src) {
  if (!moves.length || src <= moves[0].t) return { x: 720, y: 570 };
  let lo = 0;
  let hi = moves.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (moves[mid].t <= src) lo = mid;
    else hi = mid - 1;
  }
  const a = moves[lo];
  const b = moves[Math.min(lo + 1, moves.length - 1)];
  if (b === a || b.t - a.t > 0.25) return { x: a.x, y: a.y };
  const k = (src - a.t) / (b.t - a.t);
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}

// ---------- voice timing: estimate when a word is spoken from its position in the line
function wordAt(id, phrase) {
  const text = VOT[id];
  const i = text.indexOf(phrase);
  if (i < 0) throw new Error(`"${phrase}" not in ${id}`);
  return 0.08 + (VOD[id] - 0.25) * (i / text.length);
}

// ---------- fixed rects for the side-by-side compare layout (from the logged plan rects)
const roomsBoth = { x: 112, y: 330, w: 935, h: 300 };
const roomA = { x: 158, y: 358, w: 354, h: 236 };
const roomB = { x: 645, y: 358, w: 354, h: 236 };
const editRoom = R('edit', 'room');

// ---------- shots
// pieces: play the source from `src` at `rate` for `dur` seconds (rate 0 holds a frame)
// cam: [{t, r, d}] keyframes in shot time; r null = wide shot
// call: [{t0, t1, kind, r, colour, label, place}]
const GREEN = '#0B7A43';
const RED = '#C8281E';
const AMBER = '#B5771B';
const shots = [];
function shot(s) {
  s.dur = s.card ? s.dur : s.pieces.reduce((p, q) => p + q.dur, 0);
  s.vo ??= [];
  s.cam ??= [{ t: 0, r: null }];
  s.call ??= [];
  shots.push(s);
  return s;
}
function srcToShot(s, src) {
  let t = 0;
  for (const p of s.pieces) {
    if (p.rate > 0 && src >= p.src && src <= p.src + p.rate * p.dur) return t + (src - p.src) / p.rate;
    t += p.dur;
  }
  throw new Error(`src ${src} not in shot ${s.name}`);
}

{
  // 0. hook: the before/after finishing side by side
  const s = shot({
    name: 'hook',
    fadeIn: 0.3,
    pieces: [
      { src: M['compare-run'] + 10, dur: 4.6, rate: 5 },
      { src: M['compare-run'] + 33, dur: 3.6, rate: 1 },
    ],
    vo: [{ id: 'hook', at: 0.4 }],
  });
  const w = (p) => 0.4 + wordAt('hook', p);
  s.cam = [
    { t: 0, r: union(roomsBoth, { x: 500, y: 140, w: 160, h: 80 }) },
    { t: 5.2, r: union(R('compare-result', 'delta'), roomsBoth), d: 1.0 },
  ];
  s.call = [
    { t0: w('This school hall'), t1: w('Unlock') - 0.1, kind: 'ring', r: roomA, colour: RED, label: 'Side door locked', place: 'above' },
    { t0: w('Unlock'), t1: w('and it takes') + 0.6, kind: 'ring', r: roomB, colour: GREEN, label: 'Side door open', place: 'above' },
    { t0: 6.1, t1: s.dur, kind: 'pulse', r: R('compare-result', 'delta'), colour: GREEN },
  ];
}
shot({ name: 'title', card: 'title', dur: 3.2, fadeIn: 0.35 });
{
  const s = shot({
    name: 'problem',
    cursor: false,
    pieces: [
      { src: M.loaded + 0.05, dur: 5.6, rate: 0.5 },
      { src: M.loaded + 2.85, dur: 6.6, rate: 0 },
    ],
    vo: [{ id: 'problem', at: 0.4 }],
  });
  s.cam = [
    { t: 0, r: null },
    { t: 2.0, r: R('edit', 'plan'), d: 8 },
  ];
}
{
  const s = shot({
    name: 'intro',
    pieces: [
      { src: M.edit + 0.05, dur: 4.2, rate: 0 },
      { src: M.edit + 0.05, dur: 2.8, rate: 0.85 },
      { src: M.edit + 2.45, dur: 4.4, rate: 0 },
      { src: M.edit + 2.45, dur: 3.6, rate: 1 },
      { src: M.edit + 6.05, dur: 1.5, rate: 0 },
    ],
    vo: [
      { id: 'intro', at: 0.3 },
      { id: 'locked', at: 12.2 },
    ],
  });
  const w = (p) => 0.3 + wordAt('intro', p);
  const l = (p) => 12.2 + wordAt('locked', p);
  s.cam = [
    { t: 0, r: R('edit', 'plan') },
    { t: w('This is'), r: editRoom, d: 1.0 },
    { t: w('three exits') - 0.3, r: null, d: 1.0 },
    { t: l('Exit C') - 0.2, r: union(R('edit', 'exitCsign'), R('edit', 'exitRowC')), d: 1.0 },
    { t: s.dur - 1.2, r: null, d: 1.0 },
  ];
  s.call = [
    { t0: w('three hundred'), t1: w('a stage') - 0.15, kind: 'ring', r: union(R('edit', 'chairsL'), R('edit', 'chairsR')), colour: GREEN, label: '306 students', place: 'above' },
    { t0: w('a stage'), t1: w('three exits') - 0.15, kind: 'ring', r: R('edit', 'stage'), colour: GREEN },
    { t0: w('three exits'), t1: 11.9, kind: 'spot', r: R('edit', 'exitsList'), colour: GREEN, label: '3 exits', place: 'left' },
    { t0: l('Exit C'), t1: l('Side doors') + 0.2, kind: 'ring', r: R('edit', 'exitCsign'), colour: RED, label: 'Locked', place: 'above' },
    { t0: l('Side doors') + 0.25, t1: s.dur - 0.1, kind: 'ring', r: R('edit', 'exitRowC'), colour: RED },
  ];
}
{
  const s = shot({
    name: 'run',
    pieces: [
      { src: M.run - 0.6, dur: 1.2, rate: 1 },
      { src: M.run + 0.6, dur: 8.4, rate: 3 },
    ],
    vo: [{ id: 'run', at: 0.4 }],
  });
  const w = (p) => 0.4 + wordAt('run', p);
  s.cam = [
    { t: 0, r: null },
    { t: 1.6, r: editRoom, d: 1.0 },
    { t: w('Amber'), r: union(R('run', 'aisle'), { x: 430, y: 400, w: 300, h: 200 }), d: 1.0 },
  ];
  s.call = [
    { t0: 0.35, t1: 1.3, kind: 'ring', r: R('edit', 'primary'), colour: GREEN },
    { t0: w('Every dot'), t1: w('Amber') - 0.2, kind: 'ring', r: R('running', 'left'), colour: GREEN, label: '1 dot = 1 person', place: 'right' },
    { t0: w('Amber'), t1: s.dur, kind: 'ring', r: R('run', 'aisle'), colour: AMBER, label: 'Packed too tight', place: 'right' },
  ];
}
{
  const s = shot({
    name: 'result',
    pieces: [
      { src: M.result - 8, dur: 2.0, rate: 4 },
      { src: M.result, dur: 6.4, rate: 0.6 },
    ],
    vo: [{ id: 'result', at: 0.2 }],
  });
  const w = (p) => 0.2 + wordAt('result', p);
  s.cam = [
    { t: 0, r: editRoom },
    { t: Math.max(1.6, w('Two minutes') - 0.5), r: union(R('result', 'hero'), R('result', 'primary')), d: 0.9 },
    { t: w('worst crush') - 0.2, r: union(R('result', 'hotspot'), { x: 420, y: 380, w: 300, h: 240 }), d: 1.0 },
  ];
  s.call = [
    { t0: Math.max(2.0, w('Two minutes')), t1: w('worst crush') - 0.2, kind: 'pulse', r: R('result', 'clock'), colour: GREEN, label: 'Time to empty', place: 'below' },
    { t0: w('worst crush'), t1: s.dur, kind: 'spot', r: R('result', 'hotspot'), colour: RED, label: 'Worst crush', place: 'right' },
  ];
}
{
  const s = shot({
    name: 'change',
    pieces: [
      { src: M.result + 3.8, dur: 2.8, rate: 1 },
      { src: M.result + 6.6, dur: 1.0, rate: 0 },
      { src: M.result + 6.6, dur: 4.0, rate: 1 },
      { src: M.result + 10.6, dur: 1.6, rate: 1 },
      { src: M.result + 12.2, dur: 2.6, rate: 1 },
    ],
    vo: [{ id: 'change', at: 0.2 }],
  });
  const w = (p) => 0.2 + wordAt('change', p);
  const dbl = srcToShot(s, clicks.find((c) => c.kind === 'double').t);
  s.cam = [
    { t: 0, r: union(R('result', 'primary'), editRoom) },
    { t: 2.6, r: null, d: 0.8 },
    { t: w('Double-click') - 0.2, r: union(R('unlock', 'sign'), { x: 860, y: 400, w: 200, h: 180 }), d: 1.0 },
    { t: dbl + 1.2, r: null, d: 1.0 },
  ];
  s.call = [
    { t0: 0.1, t1: 1.6, kind: 'ring', r: R('result', 'primary'), colour: GREEN },
    { t0: w('The plan is copied'), t1: w('and the original') - 0.1, kind: 'ring', r: roomB, colour: GREEN, label: 'Copy to change', place: 'above' },
    { t0: w('and the original'), t1: w('Double-click') - 0.25, kind: 'ring', r: roomA, colour: '#4A4F55', label: 'Original', place: 'above' },
    { t0: w('Double-click'), t1: dbl + 1.0, kind: 'ring', r: R('unlock', 'sign'), colour: RED, label: 'Double-click to unlock', place: 'above' },
    { t0: w('run both') - 0.1, t1: w('same people') - 0.1, kind: 'ring', r: R('compare-edit', 'primary'), colour: GREEN },
    { t0: w('same people'), t1: s.dur, kind: 'ring', r: union(roomA, roomB), colour: GREEN, label: 'Same people, same seed', place: 'above' },
  ];
}
{
  const s = shot({
    name: 'compare',
    pieces: [
      { src: M['compare-run'] + 1.5, dur: 5.4, rate: 6 },
      { src: M['compare-run'] + 33.9, dur: 3.2, rate: 1 },
    ],
    vo: [{ id: 'compare', at: 0.3 }],
  });
  const w = (p) => 0.3 + wordAt('compare', p);
  s.cam = [
    { t: 0, r: roomsBoth },
    { t: 0.2, r: union(R('compare-running', 'rightB'), { x: 820, y: 330, w: 240, h: 300 }), d: 1.0 },
    { t: w('The hall is empty') - 0.3, r: R('compare-result', 'planB'), d: 0.9 },
    { t: w('Forty-nine') - 0.4, r: union(R('compare-result', 'delta'), { x: 440, y: 300, w: 280, h: 120 }), d: 0.9 },
  ];
  s.call = [
    { t0: w('With the side door'), t1: w('The hall is empty') - 0.2, kind: 'ring', r: R('compare-running', 'rightB'), colour: AMBER, label: 'Leaves by Exit C', place: 'left' },
    { t0: w('The hall is empty'), t1: w('Forty-nine') - 0.3, kind: 'pulse', r: R('compare-result', 'clockB'), colour: GREEN, label: '1:25', place: 'below' },
    { t0: w('Forty-nine'), t1: s.dur, kind: 'pulse', r: R('compare-result', 'delta'), colour: GREEN },
  ];
}
{
  const s = shot({
    name: 'plan',
    pieces: [
      { src: M.plan - 1.2, dur: 6.2, rate: 1 },
      { src: M.plan + 5.0, dur: 1.6, rate: 0 },
    ],
    vo: [{ id: 'plan', at: 0.3 }],
  });
  const w = (p) => 0.3 + wordAt('plan', p);
  s.cam = [
    { t: 0, r: null },
    { t: w('Each colour') - 0.4, r: R('plan-done', 'planB'), d: 1.0 },
    { t: w('with arrows') - 0.2, r: union(R('plan-done', 'zoneArrows'), { x: 760, y: 360, w: 300, h: 260 }), d: 1.0 },
  ];
  s.call = [
    { t0: 0.6, t1: 1.6, kind: 'ring', r: { x: 1299, y: 12, w: 117, h: 40 }, colour: GREEN },
    { t0: w('Each colour'), t1: w('with arrows') - 0.2, kind: 'ring', r: roomB, colour: GREEN, label: 'One colour per exit', place: 'above' },
    { t0: w('with arrows'), t1: s.dur, kind: 'ring', r: R('plan-done', 'zoneArrows'), colour: AMBER, label: 'Route to Exit C', place: 'left' },
  ];
}
shot({ name: 'print', card: 'print', dur: 4.2, fadeIn: 0.3, vo: [{ id: 'print', at: 0.4 }] });
{
  const s = shot({
    name: 'draw',
    fadeIn: 0.25,
    pieces: [
      { src: M.blank - 0.3, dur: 5.5, rate: 2 },
      { src: M.blank - 0.3 + 11, dur: 3.3, rate: 3 },
    ],
    vo: [{ id: 'draw', at: 0.3 }],
  });
  const at = (m) => srcToShot(s, M[m]);
  s.call = [
    { t0: at('tool-wall') - 0.2, t1: at('tool-wall') + 1.2, kind: 'ring', r: R('tool-wall', 'tool'), colour: GREEN, label: 'Wall', place: 'right' },
    { t0: at('tool-door') - 0.2, t1: at('tool-door') + 1.0, kind: 'ring', r: R('tool-door', 'tool'), colour: GREEN, label: 'Door', place: 'right' },
    { t0: at('tool-crowd') - 0.2, t1: at('tool-crowd') + 1.2, kind: 'ring', r: R('tool-crowd', 'tool'), colour: GREEN, label: 'People', place: 'right' },
  ];
}
{
  const s = shot({
    name: 'method',
    pieces: [
      { src: M.method - 1.7, dur: 2.4, rate: 1 },
      { src: M.method + 0.7, dur: 12.0, rate: 0.4 },
    ],
    vo: [{ id: 'method', at: 0.3 }],
  });
  const w = (p) => 0.3 + wordAt('method', p);
  s.cam = [
    { t: 0, r: null },
    { t: 2.3, r: R('method', 'dialog'), d: 1.0 },
  ];
  s.call = [
    { t0: w('In the model'), t1: s.dur, kind: 'spot', r: R('method', 'flow'), colour: GREEN },
  ];
}
{
  const s = shot({
    name: 'close',
    pieces: [{ src: M['plan-done'] + 0.4, dur: 6.0, rate: 0.08 }],
    vo: [{ id: 'close', at: 0.3 }],
    cursor: false,
  });
  s.cam = [
    { t: 0, r: R('plan-done', 'planB') },
    { t: 0.5, r: null, d: 5 },
  ];
}
shot({ name: 'end', card: 'end', dur: 8.4, fadeIn: 0.45, fadeOut: 0.8 });

// ---------- global timing
let acc = 0;
for (const s of shots) {
  s.start = acc;
  acc += s.dur;
}
const TOTAL = acc;
const voices = [];
for (const s of shots) for (const v of s.vo) voices.push({ id: v.id, start: s.start + v.at, dur: VOD[v.id] });
for (let i = 1; i < voices.length; i++) {
  if (voices[i].start < voices[i - 1].start + voices[i - 1].dur) console.warn(`voice overlap: ${voices[i - 1].id} -> ${voices[i].id}`);
}
for (const s of shots) {
  for (const v of s.vo) {
    if (v.at + VOD[v.id] > s.dur + 0.01 && s.name !== 'close') console.warn(`voice ${v.id} runs ${(v.at + VOD[v.id] - s.dur).toFixed(2)} s past shot ${s.name}`);
  }
}
// captions: split each line into sentences, timed by length
const captions = [];
for (const v of voices) {
  const parts = VOT[v.id].match(/[^.!?]+[.!?]+/g) || [VOT[v.id]];
  const len = VOT[v.id].length;
  let c = 0;
  for (const p of parts) {
    const a = v.start + v.dur * (c / len);
    c += p.length;
    captions.push({ text: p.trim(), t0: a, t1: v.start + v.dur * (c / len) + 0.15 });
  }
}

// ---------- per-frame state
const easeIO = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
const WIDE = { cx: 720, cy: 450, w: 1600 };
function target(r) {
  if (!r) return WIDE;
  const w = Math.min(1600, Math.max(1000, r.w * 1.3, r.h * 1.3 * (16 / 9)));
  return { cx: r.x + r.w / 2, cy: r.y + r.h / 2, w };
}
function camAt(s, t) {
  const ks = s.cam;
  let cur = target(ks[0].r);
  for (let i = 1; i < ks.length; i++) {
    const k = ks[i];
    if (t < k.t) break;
    const p = easeIO(Math.min(1, (t - k.t) / (k.d ?? 1)));
    const nx = target(k.r);
    cur = { cx: cur.cx + (nx.cx - cur.cx) * p, cy: cur.cy + (nx.cy - cur.cy) * p, w: cur.w + (nx.w - cur.w) * p };
  }
  const w = cur.w;
  const h = (w * 9) / 16;
  const x = Math.min(1520 - w, Math.max(-80, cur.cx - w / 2));
  const y = Math.min(900 - h, Math.max(0, cur.cy - h / 2));
  return { x, y, w, h };
}
function srcAt(s, t) {
  let a = 0;
  for (const p of s.pieces) {
    if (t < a + p.dur || p === s.pieces.at(-1)) return { src: p.src + Math.min(t - a, p.dur) * p.rate, rate: p.rate };
    a += p.dur;
  }
}

function stateAt(T) {
  let s = shots.find((q) => T >= q.start && T < q.start + q.dur) || shots.at(-1);
  const t = T - s.start;
  const st = { t, dur: s.dur, overlays: [], fade: 0 };
  if (s.fadeIn && t < s.fadeIn) st.fade = 1 - easeOut(t / s.fadeIn);
  if (s.fadeOut && t > s.dur - s.fadeOut) st.fade = Math.max(st.fade, (t - (s.dur - s.fadeOut)) / s.fadeOut);
  if (s.card) {
    st.card = s.card;
    if (s.chip && t > 0.6) st.chip = s.chip;
  } else {
    const { src, rate } = srcAt(s, t);
    st.frame = `/frames/${frameAt(src)}`;
    const cam = camAt(s, t);
    st.cam = cam;
    const k = 1920 / cam.w;
    const tr = (r) => ({ x: (r.x - cam.x) * k, y: (r.y - cam.y) * k, w: r.w * k, h: r.h * k });
    if (rate > 1.2) st.chip = `Sped up ${Math.round(rate)}x`;
    for (const c of s.call) {
      if (t < c.t0 || t > c.t1 || !c.r) continue;
      const fadeIn = easeOut((t - c.t0) / 0.25);
      const fadeOut = Math.min(1, (c.t1 - t) / 0.2);
      const o = { kind: c.kind, r: tr(c.r), colour: c.colour, p: easeOut((t - c.t0) / 0.35), alpha: Math.max(0, Math.min(fadeIn, fadeOut)), label: c.label, place: c.place };
      if (c.kind === 'pulse') o.pulse = Math.max(0, Math.sin(Math.min(1, (t - c.t0) / 0.6) * Math.PI));
      st.overlays.push(o);
    }
    if (s.cursor !== false) {
      const m = mouseAt(src);
      const ripples = clicks
        .filter((c) => c.kind !== 'up' && src >= c.t && src - c.t < 0.5 * Math.max(1, rate))
        .map((c) => ({ ...tr({ x: c.x, y: c.y, w: 0, h: 0 }), p: (src - c.t) / (0.5 * Math.max(1, rate)) }));
      const p = tr({ x: m.x, y: m.y, w: 0, h: 0 });
      st.cursor = { x: p.x, y: p.y, ripples };
    }
  }
  const cap = captions.find((c) => T >= c.t0 && T < c.t1);
  if (cap) st.caption = { text: cap.text, alpha: Math.min(1, (T - cap.t0) / 0.15, (cap.t1 - T) / 0.15) };
  return st;
}

// ---------- server for frames, fonts and the compositor
const fontDir = join(root, 'node_modules', '@fontsource');
const server = createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  let f;
  if (u === '/' || u === '/compositor.html') f = join(root, 'scripts', 'video', 'compositor.html');
  else if (u.startsWith('/frames/')) f = join(rawDir, 'frames', u.slice(8));
  else if (u === '/print.png') f = join(rawDir, 'print.png');
  else if (u.startsWith('/fonts/barlow-condensed')) f = join(fontDir, 'barlow-condensed', 'files', u.slice(7));
  else if (u.startsWith('/fonts/')) f = join(fontDir, 'barlow', 'files', u.slice(7));
  if (!f || !existsSync(f)) {
    res.writeHead(404);
    return res.end();
  }
  const type = { '.html': 'text/html', '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2' }[extname(f)] || 'application/octet-stream';
  res.writeHead(200, { 'content-type': type, 'content-length': statSync(f).size });
  createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await launch();
async function newCompositor() {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await page.goto(`${base}/compositor.html`);
  await page.evaluate(() => window.ready);
  await page.evaluate((u) => window.setPrint(u), `${base}/print.png`);
  return page;
}
const toBuf = (dataUrl) => Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');

console.log(`timeline ${TOTAL.toFixed(2)} s, ${shots.length} shots`);
for (const s of shots) console.log(`  ${s.name.padEnd(8)} ${s.start.toFixed(2).padStart(7)} +${s.dur.toFixed(2)}`);

const preview = opt('--preview');
if (preview) {
  const page = await newCompositor();
  const pdir = join(workDir, 'preview');
  mkdirSync(pdir, { recursive: true });
  for (const T of preview.split(',').map(Number)) {
    const url = await page.evaluate((st) => window.render(st), stateAt(T));
    writeFileSync(join(pdir, `t${T.toFixed(1)}.jpg`), toBuf(url));
  }
  console.log('previews in', pdir);
  await browser.close();
  server.close();
  process.exit(0);
}

// ---------- render video in parallel segments
const N = Math.round(TOTAL * FPS);
const per = Math.ceil(N / JOBS);
const t1 = Date.now();
await Promise.all(
  Array.from({ length: JOBS }, async (_, j) => {
    const a = j * per;
    const b = Math.min(N, a + per);
    if (a >= b) return;
    const page = await newCompositor();
    const out = join(workDir, `seg${j}.mp4`);
    const ff = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', String(FPS), out], { stdio: ['pipe', 'inherit', 'inherit'] });
    for (let i = a; i < b; i++) {
      const url = await page.evaluate((st) => window.render(st), stateAt(i / FPS));
      const buf = toBuf(url);
      if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
      if (j === 0 && (i - a) % 300 === 0) console.log(`  job0 ${i - a}/${b - a} frames, ${((Date.now() - t1) / 1000).toFixed(0)} s`);
    }
    ff.stdin.end();
    await new Promise((r) => ff.on('close', r));
    await page.close();
  }),
);
await browser.close();
server.close();
writeFileSync(join(workDir, 'segs.txt'), Array.from({ length: JOBS }, (_, j) => `file 'seg${j}.mp4'`).filter((_, j) => j * per < N).join('\n'));
execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', join(workDir, 'segs.txt'), '-c', 'copy', join(workDir, 'video.mp4')]);

// ---------- audio: voice placed on the timeline, original music bed ducked under it
const py = join(helios, 'tools', 'kokoro', '.venv', 'bin', 'python');
execFileSync(py, [join(root, 'scripts', 'video', 'music.py'), join(workDir, 'music.wav'), '--seconds', TOTAL.toFixed(2)], { stdio: 'inherit' });
const inputs = [];
const parts = [];
voices.forEach((v, i) => {
  inputs.push('-i', join(root, 'recording', 'vo', `${v.id}.wav`));
  parts.push(`[${i}:a]aresample=48000,adelay=${Math.round(v.start * 1000)}|${Math.round(v.start * 1000)}[v${i}]`);
});
const mi = voices.length;
inputs.push('-i', join(workDir, 'music.wav'));
const filter = [
  ...parts,
  `${voices.map((_, i) => `[v${i}]`).join('')}amix=inputs=${voices.length}:normalize=0:duration=longest,apad=whole_dur=${TOTAL.toFixed(2)},atrim=0:${TOTAL.toFixed(2)},pan=stereo|c0=c0|c1=c0,loudnorm=I=-16:TP=-2:LRA=9[vo]`,
  `[vo]asplit=2[vo1][vo2]`,
  `[${mi}:a]aresample=48000,lowpass=f=5000,loudnorm=I=-35:TP=-9:linear=false,afade=t=in:d=2,afade=t=out:st=${(TOTAL - 4).toFixed(2)}:d=4[mus]`,
  `[mus][vo2]sidechaincompress=threshold=0.02:ratio=6:attack=20:release=380:makeup=1[duck]`,
  `[vo1][duck]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.89:level=false[out]`,
].join(';');
execFileSync('ffmpeg', ['-y', '-v', 'error', ...inputs, '-filter_complex', filter, '-map', '[out]', '-ar', '48000', '-c:a', 'pcm_s16le', join(workDir, 'audio.wav')]);
execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', join(workDir, 'video.mp4'), '-i', join(workDir, 'audio.wav'), '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-shortest', join(root, 'assets', 'demo.mp4')]);
writeFileSync(join(workDir, 'timeline.json'), JSON.stringify({ total: TOTAL, shots: shots.map((s) => ({ name: s.name, start: s.start, dur: s.dur })), voices, captions }, null, 2));
console.log(`assets/demo.mp4 written: ${TOTAL.toFixed(1)} s, rendered in ${((Date.now() - t1) / 1000).toFixed(0)} s`);
