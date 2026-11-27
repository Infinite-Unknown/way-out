import './styles.css';
import {
  createIcons,
  MousePointer2,
  BrickWall,
  DoorOpen,
  Armchair,
  Users,
  Eraser,
  Undo2,
  Redo2,
  Play,
  Pause,
  RotateCcw,
  Printer,
  Link,
  GitCompareArrows,
  Lock,
  LockOpen,
  Map as MapIcon,
  Trash2,
  Check,
  ArrowLeft,
} from 'lucide';
import type { Crowd, Door, Layout, Obstacle, ObstacleKind } from './engine/types';
import { doorSide, exitLetters } from './engine/grid';
import { Sim, type Results } from './engine/sim';
import { TEMPLATES, blankLayout, newId } from './engine/templates';
import { PlanView, ZONE_COLOURS, fmtM, type Sel } from './ui/view';

const ICONS = {
  MousePointer2,
  BrickWall,
  DoorOpen,
  Armchair,
  Users,
  Eraser,
  Undo2,
  Redo2,
  Play,
  Pause,
  RotateCcw,
  Printer,
  Link,
  GitCompareArrows,
  Lock,
  LockOpen,
  Map: MapIcon,
  Trash2,
  Check,
  ArrowLeft,
};
const icons = () => createIcons({ icons: ICONS, attrs: { 'stroke-width': '1.75' } });

const SEED = 2026;
const SNAP = 0.25;
type Mode = 'edit' | 'running' | 'result' | 'compare-edit' | 'compare-running' | 'compare-result';
type Tool = 'select' | 'wall' | 'door' | 'block' | 'crowd' | 'erase';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const app = $('app');
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------- state
let mode: Mode = 'edit';
let tool: Tool = 'select';
let speed = 4;
let paused = false;
let showPlan = false;
let templateId = 'hall';
let layoutA: Layout;
let layoutB: Layout | null = null;
let simA: Sim;
let simB: Sim | null = null;
let resA: Results | null = null;
let resB: Results | null = null;
let selection: Sel | null = null;
const undo: string[] = [];
const redo: string[] = [];

const viewA = new PlanView($('plan-a').querySelector('canvas')!);
const viewB = new PlanView($('plan-b').querySelector('canvas')!);

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const snap = (v: number) => Math.round(v / SNAP) * SNAP;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export function fmtTime(s: number | null | undefined): string {
  if (s == null || !isFinite(s)) return '0:00';
  const t = Math.round(s);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

/** the layout the user is editing right now */
const editing = (): Layout => (mode.startsWith('compare') ? layoutB! : layoutA);
const editingView = (): PlanView => (mode.startsWith('compare') ? viewB : viewA);
const isEditable = () => mode === 'edit' || mode === 'compare-edit';

// ---------------------------------------------------------------- persistence
function encodeLayout(l: Layout): string {
  const json = JSON.stringify(l);
  const b = btoa(unescape(encodeURIComponent(json)));
  return b.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeLayout(s: string): Layout | null {
  try {
    const b = s.replace(/-/g, '+').replace(/_/g, '/');
    const l = JSON.parse(decodeURIComponent(escape(atob(b))));
    if (typeof l.width !== 'number' || !Array.isArray(l.doors)) return null;
    l.walls ??= [];
    l.obstacles ??= [];
    l.crowds ??= [];
    return l as Layout;
  } catch {
    return null;
  }
}

function save() {
  try {
    localStorage.setItem('wayout.layout', JSON.stringify(layoutA));
    localStorage.setItem('wayout.template', templateId);
  } catch {
    /* storage can be unavailable; the app works without it */
  }
}

function load(): { layout: Layout; template: string } {
  const m = location.hash.match(/room=([A-Za-z0-9_-]+)/);
  if (m) {
    const l = decodeLayout(m[1]);
    if (l) return { layout: l, template: 'custom' };
  }
  try {
    const raw = localStorage.getItem('wayout.layout');
    const t = localStorage.getItem('wayout.template');
    if (raw) {
      const l = JSON.parse(raw) as Layout;
      if (l && typeof l.width === 'number') return { layout: l, template: t || 'custom' };
    }
  } catch {
    /* ignore */
  }
  return { layout: TEMPLATES[0].build(), template: 'hall' };
}

// ---------------------------------------------------------------- scene
function rebuild(which: 'A' | 'B' | 'both', intro = false) {
  if (which !== 'B') {
    simA = new Sim(layoutA, { seed: SEED });
    viewA.setScene(layoutA, simA, intro);
    resA = null;
  }
  if (which !== 'A' && layoutB) {
    simB = new Sim(layoutB, { seed: SEED });
    viewB.setScene(layoutB, simB, intro);
    resB = null;
  }
  syncViews();
}

function syncViews() {
  viewA.editable = mode === 'edit';
  viewB.editable = mode === 'compare-edit';
  viewA.showZones = showPlan && !mode.startsWith('compare');
  viewB.showZones = showPlan && mode.startsWith('compare');
  viewA.selection = mode === 'edit' ? selection : null;
  viewB.selection = mode === 'compare-edit' ? selection : null;
  viewA.results = resA;
  viewB.results = resB;
  viewA.showCrowdZones = mode === 'edit';
  viewB.showCrowdZones = mode === 'compare-edit';
  for (const [el, v] of [
    [$('plan-a'), viewA],
    [$('plan-b'), viewB],
  ] as const) {
    el.classList.toggle('is-editable', v.editable);
    el.dataset.tool = tool;
  }
}

function commit(mutate: (l: Layout) => void, opts: { record?: boolean } = {}) {
  const l = editing();
  if (opts.record !== false) {
    undo.push(JSON.stringify(l));
    if (undo.length > 100) undo.shift();
    redo.length = 0;
  }
  mutate(l);
  if (!mode.startsWith('compare')) {
    templateId = 'custom';
    save();
  }
  rebuild(mode.startsWith('compare') ? 'B' : 'A');
  render();
}

function restore(json: string) {
  const l = JSON.parse(json) as Layout;
  if (mode.startsWith('compare')) layoutB = l;
  else {
    layoutA = l;
    templateId = 'custom';
    save();
  }
  selection = null;
  rebuild(mode.startsWith('compare') ? 'B' : 'A');
  render();
}

function doUndo() {
  if (!isEditable() || !undo.length) return;
  redo.push(JSON.stringify(editing()));
  restore(undo.pop()!);
}

function doRedo() {
  if (!isEditable() || !redo.length) return;
  undo.push(JSON.stringify(editing()));
  restore(redo.pop()!);
}

function setTemplate(id: string) {
  templateId = id;
  const t = TEMPLATES.find((q) => q.id === id);
  layoutA = t ? t.build() : blankLayout();
  layoutB = null;
  simB = null;
  resB = null;
  undo.length = 0;
  redo.length = 0;
  selection = null;
  showPlan = false;
  setMode('edit');
  rebuild('A', true);
  history.replaceState(null, '', location.pathname + location.search);
  save();
  render();
}

function setMode(m: Mode) {
  mode = m;
  app.dataset.mode = m;
  app.dataset.compare = String(m.startsWith('compare'));
  $('plan-b').hidden = !m.startsWith('compare');
  if (!isEditable()) selection = null;
  requestAnimationFrame(() => {
    sizeCompare();
    viewA.resize();
    viewB.resize();
  });
  syncViews();
}

// ---------------------------------------------------------------- running
function startRun() {
  if (mode === 'edit' || mode === 'result') {
    rebuild('A');
    setMode('running');
  } else if (mode === 'compare-edit' || mode === 'compare-result') {
    rebuild('both');
    setMode('compare-running');
  }
  showPlan = false;
  paused = false;
  acc = 0;
  if (reducedMotion()) {
    simA.runToEnd();
    simB?.runToEnd();
  }
  syncViews();
  render();
}

function finishIfDone() {
  if (mode === 'running' && simA.done) {
    resA = simA.results();
    setMode('result');
    render();
    tickClock();
  }
  if (mode === 'compare-running' && simA.done && simB?.done) {
    resA = simA.results();
    resB = simB.results();
    setMode('compare-result');
    render();
    tickClock();
    showDelta();
  }
}

function tickClock() {
  const c = $('clock');
  c.classList.remove('tick');
  void c.offsetWidth;
  c.classList.add('tick');
}

let deltaAnim = 0;
function showDelta() {
  const el = $('delta');
  if (!resA || !resB || resA.clearance == null || resB.clearance == null) {
    el.hidden = true;
    return;
  }
  const d = resA.clearance - resB.clearance;
  const pct = Math.round((Math.abs(d) / resA.clearance) * 100);
  const better = d >= 0;
  el.classList.toggle('is-worse', !better);
  $('delta-label').textContent = Math.round(Math.abs(d)) === 0 ? 'no change' : better ? `${pct}% faster` : `${pct}% slower`;
  el.hidden = false;
  const target = Math.abs(d);
  const sign = better ? '−' : '+';
  const t0 = performance.now();
  cancelAnimationFrame(deltaAnim);
  const stepAnim = (now: number) => {
    const p = reducedMotion() ? 1 : Math.min(1, (now - t0) / 700);
    const e = 1 - Math.pow(1 - p, 3);
    $('delta-value').textContent = `${sign}${fmtTime(target * e)}`;
    if (p < 1) deltaAnim = requestAnimationFrame(stepAnim);
  };
  deltaAnim = requestAnimationFrame(stepAnim);
  const pb = $('plan-b');
  pb.classList.remove('flash');
  void pb.offsetWidth;
  if (better) pb.classList.add('flash');
}

// ---------------------------------------------------------------- panel
const describeLayout = (l: Layout, sim: Sim) => {
  const letters = exitLetters(l);
  const exits = l.doors.filter((d) => letters.has(d.id));
  const open = exits.filter((d) => !d.locked).length;
  const locked = exits.length - open;
  const ppl = `${sim.n} ${sim.n === 1 ? 'person' : 'people'}`;
  const ex = `${open} open ${open === 1 ? 'exit' : 'exits'}`;
  return locked ? `${ppl}, ${ex}, ${locked} locked` : `${ppl}, ${ex}`;
};

function spotText(r: Results, l: Layout): string {
  const h = r.hotspot;
  if (!h) return 'No crush points';
  if (h.nearExit) return `At ${h.nearExit}`;
  const inCorridor =
    l.walls.some((w) => Math.abs(w.y1 - w.y2) < 1e-6 && w.y1 < h.y && h.y - w.y1 < 3.5 && Math.min(w.x1, w.x2) <= h.x && Math.max(w.x1, w.x2) >= h.x) &&
    l.walls.some((w) => Math.abs(w.y1 - w.y2) < 1e-6 && w.y1 > h.y && w.y1 - h.y < 3.5 && Math.min(w.x1, w.x2) <= h.x && Math.max(w.x1, w.x2) >= h.x);
  if (inCorridor) return 'In the corridor';
  const nearChairs = l.obstacles.some(
    (o) => o.kind === 'chairs' && h.y >= o.y - 1 && h.y <= o.y + o.h + 1 && Math.abs(h.x - (h.x < o.x ? o.x : o.x + o.w)) < 1.6 && (h.x < o.x || h.x > o.x + o.w),
  );
  if (nearChairs) return 'In the aisle by the chairs';
  const v = h.y < l.height / 3 ? 'top' : h.y > (2 * l.height) / 3 ? 'bottom' : 'middle';
  const hz = h.x < l.width / 3 ? 'left' : h.x > (2 * l.width) / 3 ? 'right' : 'centre';
  return v === 'middle' && hz === 'centre' ? 'Centre of the room' : `${v} ${hz} of the plan`.replace(/^./, (c) => c.toUpperCase());
}

/** placeholder for a time that has not been measured yet (never a fake 0:00) */
const PENDING = '-:--';

function setButton(btn: HTMLElement, icon: string, label: string) {
  btn.innerHTML = `<i data-lucide="${icon}"></i><span>${label}</span>`;
}

function render() {
  const primary = $<HTMLButtonElement>('btn-primary');
  const secondary = $<HTMLButtonElement>('btn-secondary');
  const clock = $('clock');
  const label = $('hero-label');
  const sub = $('hero-sub');
  const stats = $('stats');
  primary.disabled = false;
  secondary.hidden = false;
  clock.classList.remove('is-pending');
  clock.style.color = '';
  $('delta').hidden = mode !== 'compare-result' || $('delta').hidden;
  $('tag-a').textContent = mode.startsWith('compare') ? 'Now' : layoutA.name;
  $('btn-plan').setAttribute('aria-pressed', String(showPlan));

  const activeSim = mode.startsWith('compare') ? simB! : simA;
  const activeRes = mode.startsWith('compare') ? resB : resA;
  const activeLayout = editing();

  if (showPlan) {
    label.textContent = 'Drill plan';
    clock.textContent = activeRes?.clearance == null ? PENDING : fmtTime(activeRes.clearance);
    if (activeRes?.clearance == null) clock.classList.add('is-pending');
    sub.textContent = 'Each colour is the part of the room that should leave by that exit.';
    setButton(primary, 'printer', 'Print drill plan');
    setButton(secondary, 'arrow-left', 'Back to simulation');
    stats.hidden = true;
  } else if (mode === 'edit') {
    label.textContent = 'Time to empty the room';
    clock.textContent = PENDING;
    clock.classList.add('is-pending');
    sub.textContent = describeLayout(layoutA, simA);
    setButton(primary, 'play', 'Run evacuation');
    primary.disabled = simA.n === 0;
    secondary.hidden = true;
    stats.hidden = true;
  } else if (mode === 'running' || mode === 'compare-running') {
    label.textContent = paused ? 'Paused' : 'Evacuating';
    setButton(primary, paused ? 'play' : 'pause', paused ? 'Resume' : 'Pause');
    setButton(secondary, 'rotate-ccw', 'Stop');
    stats.hidden = true;
    updateLive();
  } else if (mode === 'result') {
    renderResult(resA!, null);
    setButton(primary, 'git-compare-arrows', 'Try a change');
    setButton(secondary, 'rotate-ccw', 'Edit room');
  } else if (mode === 'compare-edit') {
    label.textContent = 'Make a change on the right';
    clock.textContent = fmtTime(resA?.clearance ?? null);
    sub.textContent = 'Unlock or widen a door, move furniture, then run both.';
    setButton(primary, 'play', 'Run both');
    setButton(secondary, 'arrow-left', 'Cancel');
    stats.hidden = true;
  } else if (mode === 'compare-result') {
    renderResult(resB!, resA);
    setButton(primary, 'check', 'Keep this change');
    setButton(secondary, 'git-compare-arrows', 'Try another change');
  }

  $('speed').hidden = !(mode === 'edit' || mode === 'running' || mode === 'compare-edit' || mode === 'compare-running') || showPlan;
  renderExits(activeLayout, activeRes);
  renderInspector();
  renderTools();
  renderHint();
  $('clock-a').textContent = clockText(simA, resA);
  $('clock-b').textContent = simB ? clockText(simB, resB) : '';
  void activeSim;
  icons();
}

function clockText(sim: Sim, res: Results | null): string {
  if (mode === 'edit' || (mode === 'compare-edit' && sim === simB)) return '';
  if (res) return res.clearance != null ? fmtTime(res.clearance) : `${res.trapped + res.remaining} left inside`;
  return fmtTime(sim.t);
}

function renderResult(r: Results, before: Results | null) {
  const clock = $('clock');
  const label = $('hero-label');
  const sub = $('hero-sub');
  const stats = $('stats');
  const l = before ? layoutB! : layoutA;
  if (r.noExit) {
    label.textContent = 'No way out';
    clock.textContent = 'Locked in';
    clock.style.color = 'var(--danger)';
    sub.textContent = 'Every exit is locked. Unlock or add a door on an outside wall.';
    stats.hidden = true;
    return;
  }
  if (r.clearance == null) {
    label.textContent = 'Not everyone gets out';
    clock.textContent = String(r.trapped + r.remaining);
    clock.style.color = 'var(--danger)';
    sub.textContent = r.trapped
      ? `${r.trapped} ${r.trapped === 1 ? 'person has' : 'people have'} no route to an open exit (shown in red).`
      : `${r.remaining} still inside after 15 minutes.`;
  } else {
    label.textContent = before ? 'With your change' : 'Time to empty the room';
    clock.textContent = fmtTime(r.clearance);
    sub.textContent = before ? `Was ${fmtTime(before.clearance)}. Same people, same seed.` : `${r.total} people. Walking time only, from the moment everyone moves.`;
  }
  const busiest = r.perExit.slice().sort((a, b) => b.count - a.count)[0];
  const rows: [string, string, boolean][] = [
    ['90% out by', r.t90 == null ? 'Not reached' : fmtTime(r.t90), r.t90 == null],
    ['Busiest exit', busiest ? `${busiest.label}, ${Math.round(busiest.share * 100)}%` : '-', false],
    ['Worst crush', r.hotspot ? `${spotText(r, l)}, ${Math.round(r.hotspot.seconds)} s` : 'None', !!r.hotspot],
  ];
  stats.innerHTML = rows
    .map(([k, v, bad]) => `<div class="stat"><dt>${k}</dt><dd class="${bad ? 'is-bad' : ''}" data-stat="${k}">${v}</dd></div>`)
    .join('');
  stats.hidden = false;
}

function updateLive() {
  if (!(mode === 'running' || mode === 'compare-running')) return;
  const s = mode === 'compare-running' ? simB! : simA;
  $('clock').textContent = fmtTime(s.t);
  const inside = s.active();
  $('hero-sub').textContent = `${inside} of ${s.n} still inside`;
  $('clock-a').textContent = clockText(simA, resA);
  if (simB) $('clock-b').textContent = clockText(simB, resB);
}

function renderExits(l: Layout, r: Results | null) {
  const letters = exitLetters(l);
  const doors = l.doors.filter((d) => letters.has(d.id));
  const host = $('exits');
  if (!doors.length) {
    host.innerHTML = `<h2 class="section-title">Exits</h2><p class="note">No exits yet. Pick the Door tool and click an outside wall.</p>`;
    return;
  }
  let openIdx = 0;
  const items = doors.map((d) => {
    const er = r?.perExit.find((e) => e.doorId === d.id);
    const idx = d.locked ? -1 : openIdx++;
    const share = er ? er.share : 0;
    const badgeStyle = showPlan && idx >= 0 ? `style="background:${ZONE_COLOURS[idx % ZONE_COLOURS.length]}"` : '';
    const sel = selection?.kind === 'door' && selection.id === d.id;
    const right = d.locked ? 'Locked' : er ? `${er.count}` : '';
    return `<li><button class="exit-row ${d.locked ? 'is-locked' : ''} ${sel ? 'is-selected' : ''}" data-door="${d.id}" type="button">
      <span class="exit-badge" ${badgeStyle}>${letters.get(d.id)}</span>
      <span class="exit-name"><strong>${escapeHtml(d.name || `Exit ${letters.get(d.id)}`)}</strong><span>${fmtM(d.width)} m wide${er && er.lastOut != null ? `, last out ${fmtTime(er.lastOut)}` : ''}</span></span>
      <span class="exit-share">${right}</span>
      ${er ? `<span class="exit-bar"><i style="--share:${share.toFixed(3)}"></i></span>` : ''}
    </button></li>`;
  });
  host.innerHTML = `<h2 class="section-title">Exits</h2><ul class="exit-list">${items.join('')}</ul>`;
  host.querySelectorAll<HTMLButtonElement>('[data-door]').forEach((b) =>
    b.addEventListener('click', () => {
      if (!isEditable()) return;
      selection = { kind: 'door', id: b.dataset.door! };
      syncViews();
      render();
    }),
  );
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const WIDTHS = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const KIND_NAMES: Record<ObstacleKind, string> = { chairs: 'Row of chairs', table: 'Table', stage: 'Stage', block: 'Fixed block' };

function renderInspector() {
  const host = $('inspector');
  const l = editing();
  if (!selection || !isEditable() || showPlan) {
    host.hidden = true;
    host.innerHTML = '';
    return;
  }
  const sel = selection;
  let html = '';
  if (sel.kind === 'door') {
    const d = l.doors.find((q) => q.id === sel.id);
    if (!d) return clearSel();
    const letter = exitLetters(l).get(d.id);
    const isExit = !!doorSide(l, d);
    html = `<div class="inspector-head"><h3>${isExit ? `Exit ${letter}` : 'Inside door'}</h3>${delBtn()}</div>
      <label class="field"><span>Name</span><input type="text" id="i-name" maxlength="28" value="${escapeHtml(d.name ?? '')}" placeholder="${isExit ? `Exit ${letter}` : 'Doorway'}" /></label>
      <div class="row">
        <label class="field"><span>Clear width</span><select id="i-width">${WIDTHS.map((w) => `<option value="${w}" ${Math.abs(w - d.width) < 0.01 ? 'selected' : ''}>${fmtM(w)} m</option>`).join('')}</select></label>
        <div class="field"><span>Status</span><button type="button" id="i-lock" class="chip-toggle ${d.locked ? 'is-locked' : ''}"><i data-lucide="${d.locked ? 'lock' : 'lock-open'}"></i>${d.locked ? 'Locked' : 'Open'}</button></div>
      </div>`;
  } else if (sel.kind === 'obstacle') {
    const o = l.obstacles.find((q) => q.id === sel.id);
    if (!o) return clearSel();
    html = `<div class="inspector-head"><h3>${KIND_NAMES[o.kind]}</h3>${delBtn()}</div>
      <label class="field"><span>Type</span><select id="i-kind">${(Object.keys(KIND_NAMES) as ObstacleKind[]).map((k) => `<option value="${k}" ${k === o.kind ? 'selected' : ''}>${KIND_NAMES[k]}</option>`).join('')}</select></label>
      <div class="row">${sizeFields(o.w, o.h)}</div>`;
  } else if (sel.kind === 'crowd') {
    const c = l.crowds.find((q) => q.id === sel.id);
    if (!c) return clearSel();
    const area = c.w * c.h;
    html = `<div class="inspector-head"><h3>People here</h3>${delBtn()}</div>
      <label class="field"><span>How many</span><input type="number" id="i-count" min="0" max="2000" step="1" value="${c.count}" /></label>
      <div class="row">${sizeFields(c.w, c.h)}</div>
      <p class="note">${(c.count / Math.max(0.1, area)).toFixed(1)} people per m2. Seated rows hold about 2 per m2.</p>`;
  } else if (sel.kind === 'wall') {
    const w = l.walls.find((q) => q.id === sel.id);
    if (!w) return clearSel();
    html = `<div class="inspector-head"><h3>Wall, ${fmtM(Math.hypot(w.x2 - w.x1, w.y2 - w.y1))} m</h3>${delBtn()}</div>
      <p class="note">Add an inside door with the Door tool to let people through.</p>`;
  }
  host.innerHTML = html;
  host.hidden = false;
  host.querySelector('#i-del')?.addEventListener('click', deleteSelection);
  const on = (id: string, ev: string, fn: (el: HTMLInputElement) => void) => {
    const el = host.querySelector<HTMLInputElement>(`#${id}`);
    el?.addEventListener(ev, () => fn(el));
  };
  on('i-name', 'change', (el) => commit((L) => (L.doors.find((q) => q.id === sel.id)!.name = el.value.trim() || undefined)));
  on('i-width', 'change', (el) => commit((L) => (L.doors.find((q) => q.id === sel.id)!.width = parseFloat(el.value))));
  on('i-lock', 'click', () => commit((L) => toggleLock(L.doors.find((q) => q.id === sel.id)!)));
  on('i-kind', 'change', (el) => commit((L) => (L.obstacles.find((q) => q.id === sel.id)!.kind = el.value as ObstacleKind)));
  on('i-count', 'change', (el) => commit((L) => (L.crowds.find((q) => q.id === sel.id)!.count = clamp(Math.round(+el.value || 0), 0, 2000))));
  const resize = (dim: 'w' | 'h') => (el: HTMLInputElement) =>
    commit((L) => {
      const list: (Obstacle | Crowd)[] = sel.kind === 'obstacle' ? L.obstacles : L.crowds;
      const item = list.find((q) => q.id === sel.id)!;
      item[dim] = clamp(snap(+el.value || SNAP), SNAP, dim === 'w' ? L.width : L.height);
    });
  on('i-w', 'change', resize('w'));
  on('i-h', 'change', resize('h'));
}

function toggleLock(d: Door) {
  d.locked = !d.locked;
}

const delBtn = () => `<button type="button" class="btn quiet" id="i-del" aria-label="Delete"><i data-lucide="trash-2"></i></button>`;
const sizeFields = (w: number, h: number) =>
  `<label class="field"><span>Width (m)</span><input type="number" id="i-w" min="0.25" step="0.25" value="${fmtM(w)}" /></label>
   <label class="field"><span>Depth (m)</span><input type="number" id="i-h" min="0.25" step="0.25" value="${fmtM(h)}" /></label>`;

function clearSel() {
  selection = null;
  $('inspector').hidden = true;
}

function deleteSelection() {
  if (!selection || !isEditable()) return;
  const sel = selection;
  selection = null;
  commit((L) => {
    if (sel.kind === 'door') L.doors = L.doors.filter((q) => q.id !== sel.id);
    if (sel.kind === 'obstacle') L.obstacles = L.obstacles.filter((q) => q.id !== sel.id);
    if (sel.kind === 'crowd') L.crowds = L.crowds.filter((q) => q.id !== sel.id);
    if (sel.kind === 'wall') L.walls = L.walls.filter((q) => q.id !== sel.id);
  });
}

function renderTools() {
  document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
  $<HTMLButtonElement>('btn-undo').disabled = !isEditable() || !undo.length;
  $<HTMLButtonElement>('btn-redo').disabled = !isEditable() || !redo.length;
  const l = editing();
  ($('room-w') as HTMLInputElement).value = String(l.width);
  ($('room-h') as HTMLInputElement).value = String(l.height);
  ($('room-slow') as HTMLInputElement).value = String(l.slowShare ?? 0);
  $('slow-out').textContent = `${Math.round((l.slowShare ?? 0) * 100)}%`;
  for (const id of ['room-w', 'room-h', 'room-slow']) ($(id) as HTMLInputElement).disabled = !isEditable();
  const sel = $<HTMLSelectElement>('template');
  sel.value = templateId;
}

const HINTS: Record<Tool, string> = {
  select: 'Click a door, furniture or people to change them. Double-click a door to lock or unlock it.',
  wall: 'Drag to draw a wall.',
  door: 'Click a wall to add a door. Doors in the outside walls are exits.',
  block: 'Drag to place furniture or a stage. Pick the type after.',
  crowd: 'Drag over the floor where people will be.',
  erase: 'Click anything to remove it.',
};

const EMPTY_HINT = 'Nobody in the room yet. Pick People (P) and drag over the floor where they will be, then run.';

function renderHint() {
  let t = '';
  if (showPlan) t = 'Drill plan: arrows show the walking route people should take.';
  else if (mode === 'edit') t = simA.n === 0 && tool === 'select' ? EMPTY_HINT : HINTS[tool];
  else if (mode === 'compare-edit') t = `Change the plan on the right. ${HINTS[tool]}`;
  else if (mode === 'running' || mode === 'compare-running') t = `Playing at ${speed}x speed. Amber and red show where people are packed tight.`;
  else if (mode === 'result' || mode === 'compare-result') {
    const r = mode === 'result' ? resA : resB;
    t = r?.hotspot ? 'The red ring marks the worst crush. Try a change to see what helps.' : 'Try a change to see what helps.';
  }
  $('hint').textContent = t;
}

// ---------------------------------------------------------------- buttons
$('btn-primary').addEventListener('click', () => {
  if (showPlan) return printPlan();
  if (mode === 'edit') return startRun();
  if (mode === 'running' || mode === 'compare-running') {
    paused = !paused;
    return render();
  }
  if (mode === 'result') {
    layoutB = clone(layoutA);
    undo.length = 0;
    redo.length = 0;
    selection = null;
    setMode('compare-edit');
    simB = new Sim(layoutB, { seed: SEED });
    viewB.setScene(layoutB, simB);
    // show the finished "before" state on the left
    viewA.results = resA;
    syncViews();
    render();
    return;
  }
  if (mode === 'compare-edit') return startRun();
  if (mode === 'compare-result') {
    layoutA = layoutB!;
    resA = resB;
    simA = simB!;
    layoutB = null;
    simB = null;
    resB = null;
    templateId = 'custom';
    save();
    viewA.setScene(layoutA, simA);
    setMode('result');
    render();
    toast('Change kept');
  }
});

$('btn-secondary').addEventListener('click', () => {
  if (showPlan) {
    showPlan = false;
    syncViews();
    return render();
  }
  if (mode === 'running' || mode === 'result') {
    setMode('edit');
    rebuild('A');
    return render();
  }
  if (mode === 'compare-running') {
    setMode('compare-edit');
    rebuild('B');
    simA = new Sim(layoutA, { seed: SEED });
    simA.runToEnd();
    viewA.setScene(layoutA, simA);
    syncViews();
    return render();
  }
  if (mode === 'compare-edit') {
    layoutB = null;
    simB = null;
    setMode('result');
    return render();
  }
  if (mode === 'compare-result') {
    // keep editing B from where it is
    rebuild('B');
    setMode('compare-edit');
    viewA.results = resA;
    return render();
  }
});

document.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((b) =>
  b.addEventListener('click', () => {
    speed = +b.dataset.speed!;
    document.querySelectorAll('[data-speed]').forEach((q) => q.setAttribute('aria-checked', String(q === b)));
    renderHint();
  }),
);

document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) =>
  b.addEventListener('click', () => {
    tool = b.dataset.tool as Tool;
    syncViews();
    render();
  }),
);
$('btn-undo').addEventListener('click', doUndo);
$('btn-redo').addEventListener('click', doRedo);

$('btn-plan').addEventListener('click', () => {
  if (mode === 'running' || mode === 'compare-running') return toast('Wait for the run to finish');
  showPlan = !showPlan;
  const v = mode.startsWith('compare') ? viewB : viewA;
  v.zoneStart = performance.now();
  selection = null;
  syncViews();
  render();
});

$('btn-share').addEventListener('click', async () => {
  const url = `${location.origin}${location.pathname}#room=${encodeLayout(editing())}`;
  history.replaceState(null, '', url);
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copied. Anyone with it sees this room.');
  } catch {
    toast('Link is in the address bar');
  }
});

const templateSel = $<HTMLSelectElement>('template');
templateSel.innerHTML =
  TEMPLATES.map((t) => `<option value="${t.id}">${t.name}</option>`).join('') +
  `<option value="blank">Blank room</option><option value="custom" hidden>Your room</option>`;
templateSel.addEventListener('change', () => setTemplate(templateSel.value));

$('link-method').addEventListener('click', (e) => {
  e.preventDefault();
  $<HTMLDialogElement>('method').showModal();
});

function roomChange() {
  const w = clamp(snap(+($('room-w') as HTMLInputElement).value || 10), 4, 60);
  const h = clamp(snap(+($('room-h') as HTMLInputElement).value || 10), 4, 60);
  const slow = clamp(+($('room-slow') as HTMLInputElement).value || 0, 0, 0.5);
  commit((L) => {
    for (const d of L.doors) {
      const side = doorSide(L, d);
      if (side === 'bottom') d.y = h;
      if (side === 'right') d.x = w;
      if (side === 'top' || side === 'bottom') d.x = clamp(d.x, d.width / 2, w - d.width / 2);
      if (side === 'left' || side === 'right') d.y = clamp(d.y, d.width / 2, h - d.width / 2);
    }
    L.width = w;
    L.height = h;
    L.slowShare = slow;
  });
  requestAnimationFrame(() => editingView().resize());
}
$('room-w').addEventListener('change', roomChange);
$('room-h').addEventListener('change', roomChange);
$('room-slow').addEventListener('input', () => ($('slow-out').textContent = `${Math.round(+($('room-slow') as HTMLInputElement).value * 100)}%`));
$('room-slow').addEventListener('change', roomChange);

let toastTimer = 0;
function toast(msg: string) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove('is-on'), 2400);
}

// ---------------------------------------------------------------- pointer editing
function hitTest(l: Layout, v: PlanView, x: number, y: number): Sel | null {
  const tol = Math.max(0.35, 10 / v.t.s);
  for (const d of l.doors) {
    const b = v.bounds({ kind: 'door', id: d.id })!;
    if (x >= b.x - tol && x <= b.x + b.w + tol && y >= b.y - tol && y <= b.y + b.h + tol) return { kind: 'door', id: d.id };
  }
  for (let i = l.obstacles.length - 1; i >= 0; i--) {
    const o = l.obstacles[i];
    if (x >= o.x && x <= o.x + o.w && y >= o.y && y <= o.y + o.h) return { kind: 'obstacle', id: o.id };
  }
  for (const w of l.walls) {
    const horizontal = Math.abs(w.y1 - w.y2) < 1e-6;
    const near = horizontal
      ? Math.abs(y - w.y1) < tol && x >= Math.min(w.x1, w.x2) - tol && x <= Math.max(w.x1, w.x2) + tol
      : Math.abs(x - w.x1) < tol && y >= Math.min(w.y1, w.y2) - tol && y <= Math.max(w.y1, w.y2) + tol;
    if (near) return { kind: 'wall', id: w.id };
  }
  for (let i = l.crowds.length - 1; i >= 0; i--) {
    const c = l.crowds[i];
    if (x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h) return { kind: 'crowd', id: c.id };
  }
  return null;
}

/** where a new door would go for a click at (x, y): on the nearest wall line */
function doorSpot(l: Layout, x: number, y: number, tol: number): { x: number; y: number } | null {
  const cands: { x: number; y: number; d: number }[] = [];
  const W = l.width;
  const H = l.height;
  const cx = clamp(snap(x), 0.5, W - 0.5);
  const cy = clamp(snap(y), 0.5, H - 0.5);
  cands.push({ x: cx, y: 0, d: Math.abs(y) });
  cands.push({ x: cx, y: H, d: Math.abs(y - H) });
  cands.push({ x: 0, y: cy, d: Math.abs(x) });
  cands.push({ x: W, y: cy, d: Math.abs(x - W) });
  for (const w of l.walls) {
    if (Math.abs(w.y1 - w.y2) < 1e-6) {
      if (x >= Math.min(w.x1, w.x2) && x <= Math.max(w.x1, w.x2)) cands.push({ x: snap(x), y: w.y1, d: Math.abs(y - w.y1) });
    } else if (y >= Math.min(w.y1, w.y2) && y <= Math.max(w.y1, w.y2)) cands.push({ x: w.x1, y: snap(y), d: Math.abs(x - w.x1) });
  }
  cands.sort((a, b) => a.d - b.d);
  return cands[0] && cands[0].d <= tol ? cands[0] : null;
}

interface Drag {
  view: PlanView;
  kind: 'move' | 'preview';
  sx: number;
  sy: number;
  moved: boolean;
  snapshot: string;
  sel?: Sel;
  orig?: { x: number; y: number; x2?: number; y2?: number };
}
let drag: Drag | null = null;

function bindCanvas(view: PlanView) {
  const c = view.canvas;
  const world = (e: PointerEvent) => {
    const r = c.getBoundingClientRect();
    return view.toWorld(e.clientX - r.left, e.clientY - r.top);
  };
  c.addEventListener('pointerdown', (e) => {
    if (!view.editable || e.button !== 0) return;
    const [x, y] = world(e);
    const l = editing();
    const snapshot = JSON.stringify(l);
    if (tool === 'select') {
      const hit = hitTest(l, view, x, y);
      selection = hit;
      if (hit) {
        const b = view.bounds(hit)!;
        const w = hit.kind === 'wall' ? l.walls.find((q) => q.id === hit.id)! : null;
        drag = {
          view,
          kind: 'move',
          sx: x,
          sy: y,
          moved: false,
          snapshot,
          sel: hit,
          orig:
            hit.kind === 'door'
              ? { x: l.doors.find((q) => q.id === hit.id)!.x, y: l.doors.find((q) => q.id === hit.id)!.y }
              : w
                ? { x: w.x1, y: w.y1, x2: w.x2, y2: w.y2 }
                : { x: b.x, y: b.y },
        };
        c.setPointerCapture(e.pointerId);
      }
      syncViews();
      render();
      return;
    }
    if (tool === 'erase') {
      const hit = hitTest(l, view, x, y);
      if (hit) {
        selection = hit;
        deleteSelection();
      }
      return;
    }
    if (tool === 'door') {
      const spot = doorSpot(l, x, y, Math.max(0.8, 14 / view.t.s));
      if (!spot) return toast('Click on a wall to put a door in it');
      const d: Door = { id: newId('d'), x: spot.x, y: spot.y, width: 1, locked: false };
      commit((L) => L.doors.push(d));
      selection = { kind: 'door', id: d.id };
      tool = 'select';
      syncViews();
      render();
      return;
    }
    // wall / block / crowd: start a preview
    const sx = clamp(snap(x), 0, l.width);
    const sy = clamp(snap(y), 0, l.height);
    view.preview = { kind: tool, x1: sx, y1: sy, x2: sx, y2: sy };
    drag = { view, kind: 'preview', sx, sy, moved: false, snapshot };
    c.setPointerCapture(e.pointerId);
  });

  c.addEventListener('pointermove', (e) => {
    const [x, y] = world(e);
    if (!drag || drag.view !== view) {
      if (view.editable && (tool === 'select' || tool === 'erase')) {
        const h = hitTest(editing(), view, x, y);
        if (JSON.stringify(h) !== JSON.stringify(view.hover)) view.hover = h;
      } else view.hover = null;
      return;
    }
    const l = editing();
    if (drag.kind === 'preview' && view.preview) {
      let ex = clamp(snap(x), 0, l.width);
      let ey = clamp(snap(y), 0, l.height);
      if (view.preview.kind === 'wall') {
        if (Math.abs(ex - drag.sx) > Math.abs(ey - drag.sy)) ey = drag.sy;
        else ex = drag.sx;
      }
      view.preview.x2 = ex;
      view.preview.y2 = ey;
      drag.moved = true;
      return;
    }
    if (drag.kind === 'move' && drag.sel && drag.orig) {
      const dx = snap(x - drag.sx);
      const dy = snap(y - drag.sy);
      if (!dx && !dy && !drag.moved) return;
      drag.moved = true;
      const sel = drag.sel;
      const o = drag.orig;
      if (sel.kind === 'door') {
        const d = l.doors.find((q) => q.id === sel.id)!;
        const side = doorSide(l, { ...d, x: o.x, y: o.y });
        if (side === 'top' || side === 'bottom') d.x = clamp(o.x + dx, d.width / 2, l.width - d.width / 2);
        else if (side === 'left' || side === 'right') d.y = clamp(o.y + dy, d.width / 2, l.height - d.width / 2);
        else {
          const w = l.walls.find((q) => (Math.abs(q.y1 - q.y2) < 1e-6 ? Math.abs(o.y - q.y1) < 0.3 : Math.abs(o.x - q.x1) < 0.3));
          if (w && Math.abs(w.y1 - w.y2) < 1e-6) d.x = clamp(o.x + dx, Math.min(w.x1, w.x2), Math.max(w.x1, w.x2));
          else if (w) d.y = clamp(o.y + dy, Math.min(w.y1, w.y2), Math.max(w.y1, w.y2));
        }
      } else if (sel.kind === 'wall') {
        const w = l.walls.find((q) => q.id === sel.id)!;
        const horizontal = Math.abs(o.y - (o.y2 ?? o.y)) < 1e-6;
        if (horizontal) {
          w.y1 = w.y2 = clamp(o.y + dy, 0, l.height);
        } else {
          w.x1 = w.x2 = clamp(o.x + dx, 0, l.width);
        }
      } else {
        const list: (Obstacle | Crowd)[] = sel.kind === 'obstacle' ? l.obstacles : l.crowds;
        const item = list.find((q) => q.id === sel.id)!;
        item.x = clamp(o.x + dx, 0, l.width - item.w);
        item.y = clamp(o.y + dy, 0, l.height - item.h);
      }
      liveRebuild();
    }
  });

  const end = (e: PointerEvent) => {
    if (!drag || drag.view !== view) return;
    const d = drag;
    drag = null;
    try {
      c.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
    if (d.kind === 'move') {
      if (d.moved) {
        undo.push(d.snapshot);
        redo.length = 0;
        commit(() => {}, { record: false });
      }
      return;
    }
    const p = view.preview;
    view.preview = null;
    if (!p) return;
    const x = Math.min(p.x1, p.x2);
    const y = Math.min(p.y1, p.y2);
    const w = Math.abs(p.x2 - p.x1);
    const h = Math.abs(p.y2 - p.y1);
    if (p.kind === 'wall') {
      if (Math.max(w, h) < 0.75) return;
      const wall = { id: newId('w'), x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2 };
      commit((L) => L.walls.push(wall));
      selection = { kind: 'wall', id: wall.id };
    } else if (p.kind === 'block') {
      if (w < 0.25 || h < 0.25) return;
      const o: Obstacle = { id: newId('o'), kind: h <= 0.5 || w <= 0.5 ? 'chairs' : 'table', x, y, w, h };
      commit((L) => L.obstacles.push(o));
      selection = { kind: 'obstacle', id: o.id };
    } else {
      if (w < 0.5 || h < 0.5) return;
      const c2: Crowd = { id: newId('c'), x, y, w, h, count: Math.max(1, Math.round(w * h * 1.2)) };
      commit((L) => L.crowds.push(c2));
      selection = { kind: 'crowd', id: c2.id };
    }
    syncViews();
    render();
  };
  c.addEventListener('pointerup', end);
  c.addEventListener('pointercancel', end);
  c.addEventListener('pointerleave', () => (view.hover = null));
  c.addEventListener('dblclick', (e) => {
    if (!view.editable) return;
    const r = c.getBoundingClientRect();
    const [x, y] = view.toWorld(e.clientX - r.left, e.clientY - r.top);
    const hit = hitTest(editing(), view, x, y);
    if (hit?.kind === 'door') {
      selection = hit;
      commit((L) => toggleLock(L.doors.find((q) => q.id === hit.id)!));
    }
  });
}

let liveTimer = 0;
function liveRebuild() {
  // rebuild the people layout while dragging, at most every 60 ms
  if (liveTimer) return;
  liveTimer = window.setTimeout(() => {
    liveTimer = 0;
    rebuild(mode.startsWith('compare') ? 'B' : 'A');
  }, 60);
}

bindCanvas(viewA);
bindCanvas(viewB);

window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement;
  if (target.closest('input, select, textarea')) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    return e.shiftKey ? doRedo() : doUndo();
  }
  if (mod) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && selection) {
    e.preventDefault();
    return deleteSelection();
  }
  if (e.key === 'Escape') {
    selection = null;
    viewA.preview = viewB.preview = null;
    drag = null;
    syncViews();
    return render();
  }
  if (!isEditable()) return;
  const keys: Record<string, Tool> = { v: 'select', w: 'wall', d: 'door', o: 'block', p: 'crowd', e: 'erase' };
  const t = keys[e.key.toLowerCase()];
  if (t) {
    tool = t;
    syncViews();
    render();
  }
});

// ---------------------------------------------------------------- print
function printPlan() {
  const l = editing();
  const sim = new Sim(l, { seed: SEED });
  const done = new Sim(l, { seed: SEED });
  done.runToEnd();
  const r = done.results();
  const off = document.createElement('canvas');
  const v = new PlanView(off);
  v.setScene(l, sim);
  v.editable = false;
  v.showZones = true;
  v.zoneStart = -1e9;
  v.setSize(1500, 980, 2);
  v.draw(performance.now() + 1e6);
  const letters = exitLetters(l);
  let openIdx = 0;
  const rows = l.doors
    .filter((d) => letters.has(d.id))
    .map((d) => {
      if (d.locked) return `<tr><td><span class="ps-swatch" style="background:#C8281E"></span>${letters.get(d.id)} ${escapeHtml(d.name ?? '')}</td><td>${fmtM(d.width)} m</td><td colspan="2"><strong>Locked.</strong> Unlock before the room is in use.</td></tr>`;
      const idx = openIdx++;
      const er = r.perExit.find((e) => e.doorId === d.id);
      const zoneCount = Array.from(sim.homeExit).filter((h) => h === idx).length;
      return `<tr><td><span class="ps-swatch" style="background:${ZONE_COLOURS[idx % ZONE_COLOURS.length]}"></span>Exit ${letters.get(d.id)} ${escapeHtml(d.name ?? '')}</td><td>${fmtM(d.width)} m</td><td>${zoneCount}</td><td>${er ? fmtTime(er.lastOut) : '-'}</td></tr>`;
    })
    .join('');
  const date = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  $('print-sheet').innerHTML = `
    <div class="ps-head"><h1>Fire drill plan: ${escapeHtml(l.name)}</h1><p>${fmtM(l.width)} x ${fmtM(l.height)} m, ${sim.n} people. ${date}</p></div>
    <div class="ps-body">
      <img alt="Drill plan" src="${off.toDataURL('image/png')}" />
      <div>
        <p>Simulated time to empty the room</p>
        <p class="ps-time">${r.clearance != null ? fmtTime(r.clearance) : 'Not everyone gets out'}</p>
        <table><thead><tr><th>Exit</th><th>Width</th><th>People</th><th>Clear by</th></tr></thead><tbody>${rows}</tbody></table>
        <p class="ps-foot">Each colour on the plan is the part of the room that should leave by that exit; arrows show the route. Walking time only, from the moment everyone moves.</p>
        <p class="ps-foot"><strong>Planning aid, not a certified fire-safety assessment.</strong> Made with Way Out.</p>
      </div>
    </div>`;
  const img = $('print-sheet').querySelector('img')!;
  const go = () => window.print();
  if (img.complete) go();
  else img.onload = go;
}

// ---------------------------------------------------------------- loop
let last = performance.now();
let acc = 0;
let lastLive = 0;
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const running = (mode === 'running' || mode === 'compare-running') && !paused;
  if (running) {
    acc += dt * speed;
    let steps = 0;
    while (acc >= simA.dt && steps < 400) {
      simA.step();
      if (mode === 'compare-running') simB?.step();
      acc -= simA.dt;
      steps++;
    }
    if (now - lastLive > 100) {
      updateLive();
      lastLive = now;
    }
    finishIfDone();
  }
  viewA.draw(now);
  if (mode.startsWith('compare')) viewB.draw(now);
  requestAnimationFrame(frame);
}

/** side by side on wide screens: each card hugs its plan, so the pair and the saving read as one group */
const wide = window.matchMedia('(min-width: 901px)');
function sizeCompare() {
  const boxes = [$('plan-a'), $('plan-b')].map((p) => p.querySelector<HTMLElement>('.plan-canvas')!);
  if (!(mode.startsWith('compare') && wide.matches)) {
    boxes.forEach((b) => (b.style.height = ''));
    return;
  }
  const plans = $('plans');
  const head = $('plan-a').querySelector<HTMLElement>('.plan-head')!.offsetHeight;
  const delta = $('delta').offsetHeight;
  const gap = parseFloat(getComputedStyle(plans).rowGap) || 0;
  const avail = plans.clientHeight - delta - gap - head - 2;
  const w = boxes[0].clientWidth;
  const ideal = Math.max(viewA.idealHeight(w), layoutB ? viewB.idealHeight(w) : 0);
  const h = `${Math.round(Math.max(160, Math.min(avail, ideal)))}px`;
  boxes.forEach((b) => {
    if (b.style.height !== h) b.style.height = h;
  });
}
const ro = new ResizeObserver(() => {
  sizeCompare();
  viewA.resize();
  viewB.resize();
});
ro.observe($('plans'));
ro.observe($('plan-a'));
ro.observe($('plan-b'));

// ---------------------------------------------------------------- boot
const boot = load();
layoutA = boot.layout;
templateId = boot.template;
setMode('edit');
document.fonts.ready.then(() => {
  rebuild('A', true);
  viewA.resize();
  render();
  requestAnimationFrame(frame);
});

// expose a tiny hook for automated checks and the demo recorder
(window as unknown as { wayout: unknown }).wayout = {
  get mode() {
    return mode;
  },
  get resA() {
    return resA;
  },
  get resB() {
    return resB;
  },
  rect(which: 'A' | 'B', kind: 'door' | 'hotspot' | 'room', id?: string) {
    const v = which === 'A' ? viewA : viewB;
    const cr = v.canvas.getBoundingClientRect();
    const res = which === 'A' ? resA : resB;
    let b: { x: number; y: number; w: number; h: number } | null = null;
    if (kind === 'door' && id) b = v.bounds({ kind: 'door', id });
    if (kind === 'hotspot' && res?.hotspot) b = { x: res.hotspot.x - 1.4, y: res.hotspot.y - 1.4, w: 2.8, h: 2.8 };
    if (kind === 'room') b = { x: 0, y: 0, w: v.layout.width, h: v.layout.height };
    if (!b) return null;
    const s = v.screenRect(b.x, b.y, b.w, b.h);
    return { x: cr.left + s.x, y: cr.top + s.y, w: s.w, h: s.h };
  },
  layout(which: 'A' | 'B') {
    return which === 'A' ? layoutA : layoutB;
  },
};
