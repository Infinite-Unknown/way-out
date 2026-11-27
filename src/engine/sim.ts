// Crowd evacuation model.
// Each person is a disc that walks down the distance-to-exit field at a preferred speed, slowed by
// the crowd around them (Weidmann's speed-density relation), and is kept out of walls and other people
// by position-based collision handling. Fixed time step and a seeded RNG make every run reproducible.
import { CELL, type Layout } from './types';
import { buildGrid, cellIndexAt, EXIT, FREE, WALL, type Grid } from './grid';
import { buildField, type Field } from './field';
import { gauss, makeRng } from './rng';

export const RADIUS = 0.23; // body radius (m): 0.46 m, about adult shoulder width
export const FREE_SPEED = 1.34; // Weidmann mean free walking speed (m/s)
const SPEED_SD = 0.26;
const SLOW_SPEED = 0.7;
const TAU = 0.5; // s to reach preferred velocity
const DENSITY_R = 1.0; // neighbour hash cell (m)
/** model parameters (exported so tests can probe them) */
export const params = { headway: 1.05, repel: 5 }; // s, time gap kept to the person ahead
export const YIELD_FRONT = 0.2; // share of an overlap the person nearer the exit absorbs
const MIN_SPEED = 0.05;
const REPEL_RANGE = 0.1; // m, how quickly the step-away urge fades // m/s, a jam still creeps
export const BIN = 0.5; // m, density bins
export const JAM_DENSITY = 4; // people/m2 counts as a jam
const MAX_TIME = 900;

export const enum State {
  Active = 0,
  Out = 1,
  Trapped = 2,
}

export interface ExitResult {
  label: string;
  name?: string;
  doorId: string;
  count: number;
  share: number;
  lastOut: number | null;
  clearWidth: number;
}

export interface Results {
  requested: number;
  total: number;
  out: number;
  trapped: number;
  remaining: number;
  finished: boolean;
  /** seconds until the last person is out (null if not everyone got out) */
  clearance: number | null;
  /** seconds until 90% of the people who can get out are out */
  t90: number | null;
  perExit: ExitResult[];
  hotspot: { x: number; y: number; seconds: number; peak: number; nearExit: string | null } | null;
  /** people still inside, sampled every TIMELINE_STEP s */
  timeline: number[];
  /** the layout has no open exit at all */
  noExit: boolean;
}

export const TIMELINE_STEP = 0.5;

export interface SimOptions {
  seed?: number;
  dt?: number;
}

export class Sim {
  readonly layout: Layout;
  readonly grid: Grid;
  readonly field: Field;
  readonly dt: number;
  readonly n: number;
  readonly requested: number;
  x: Float32Array;
  y: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  v0: Float32Array;
  state: Uint8Array;
  exitOf: Int16Array;
  homeExit: Int16Array;
  tOut: Float32Array;
  t = 0;
  done = false;
  outCount = 0;
  trappedCount = 0;
  perExit: number[];
  lastOut: (number | null)[];
  // density bins over the room
  readonly bcols: number;
  readonly brows: number;
  heat: Float32Array;
  jamSeconds: Float32Array;
  peakHeat: Float32Array;
  timeline: number[] = [];
  private rng: () => number;
  private nextSample = 0;
  // neighbour hash
  private hcols: number;
  private hrows: number;
  private head: Int32Array;
  private next: Int32Array;
  private counts: Float32Array;
  private distNow: Float32Array;

  constructor(layout: Layout, opts: SimOptions = {}) {
    this.layout = layout;
    this.dt = opts.dt ?? 0.05;
    this.rng = makeRng(opts.seed ?? 1);
    this.grid = buildGrid(layout);
    this.field = buildField(this.grid);

    const pts = this.spawn();
    this.requested = layout.crowds.reduce((s, c) => s + Math.max(0, Math.round(c.count)), 0);
    const n = (this.n = pts.length / 2);
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.v0 = new Float32Array(n);
    this.state = new Uint8Array(n);
    this.exitOf = new Int16Array(n).fill(-1);
    this.homeExit = new Int16Array(n).fill(-1);
    this.tOut = new Float32Array(n).fill(-1);
    const slow = Math.min(1, Math.max(0, layout.slowShare ?? 0));
    for (let a = 0; a < n; a++) {
      this.x[a] = pts[2 * a];
      this.y[a] = pts[2 * a + 1];
      const isSlow = this.rng() < slow;
      const v = isSlow ? SLOW_SPEED + 0.1 * gauss(this.rng) : FREE_SPEED + SPEED_SD * gauss(this.rng);
      this.v0[a] = Math.min(1.9, Math.max(isSlow ? 0.4 : 0.8, v));
      const k = cellIndexAt(this.grid, this.x[a], this.y[a]);
      const home = k >= 0 ? this.field.nearest[k] : -1;
      this.homeExit[a] = home;
      if (k < 0 || !isFinite(this.field.dist[k])) {
        this.state[a] = State.Trapped;
        this.trappedCount++;
      }
    }
    this.perExit = this.grid.exits.map(() => 0);
    this.lastOut = this.grid.exits.map(() => null);

    this.bcols = Math.ceil(layout.width / BIN);
    this.brows = Math.ceil(layout.height / BIN);
    this.heat = new Float32Array(this.bcols * this.brows);
    this.jamSeconds = new Float32Array(this.bcols * this.brows);
    this.peakHeat = new Float32Array(this.bcols * this.brows);
    this.counts = new Float32Array(this.bcols * this.brows);

    this.hcols = Math.ceil(layout.width / DENSITY_R) + 2;
    this.hrows = Math.ceil(layout.height / DENSITY_R) + 2;
    this.head = new Int32Array(this.hcols * this.hrows);
    this.next = new Int32Array(Math.max(1, n));
    this.distNow = new Float32Array(Math.max(1, n));
    this.sample();
    if (this.active() === 0) this.done = true;
  }

  active(): number {
    return this.n - this.outCount - this.trappedCount;
  }

  /** place people in their crowd zones on free floor, not overlapping */
  private spawn(): number[] {
    const g = this.grid;
    const out: number[] = [];
    const minD2 = (2 * RADIUS * 0.95) ** 2;
    // coarse hash for spawn overlap checks
    const hs = 0.5;
    const hc = Math.ceil(this.layout.width / hs) + 1;
    const buckets = new Map<number, number[]>();
    const key = (x: number, y: number) => Math.floor(y / hs) * hc + Math.floor(x / hs);
    for (const c of this.layout.crowds) {
      const cells: number[] = [];
      for (let j = 0; j < g.rows; j++) {
        for (let i = 0; i < g.cols; i++) {
          const k = j * g.cols + i;
          if (g.cell[k] !== FREE) continue;
          const x = g.ox + (i + 0.5) * CELL;
          const y = g.oy + (j + 0.5) * CELL;
          if (x > c.x && x < c.x + c.w && y > c.y && y < c.y + c.h) cells.push(k);
        }
      }
      if (!cells.length) continue;
      const want = Math.max(0, Math.round(c.count));
      let placed = 0;
      let attempts = 0;
      while (placed < want && attempts < want * 60) {
        attempts++;
        const k = cells[Math.floor(this.rng() * cells.length)];
        const i = k % g.cols;
        const j = (k / g.cols) | 0;
        const x = g.ox + (i + 0.5) * CELL + (this.rng() - 0.5) * CELL * 0.6;
        const y = g.oy + (j + 0.5) * CELL + (this.rng() - 0.5) * CELL * 0.6;
        let ok = true;
        const bi = Math.floor(x / hs);
        const bj = Math.floor(y / hs);
        for (let dj = -1; dj <= 1 && ok; dj++) {
          for (let di = -1; di <= 1 && ok; di++) {
            const b = buckets.get((bj + dj) * hc + bi + di);
            if (!b) continue;
            for (const idx of b) {
              const dx = out[2 * idx] - x;
              const dy = out[2 * idx + 1] - y;
              if (dx * dx + dy * dy < minD2) {
                ok = false;
                break;
              }
            }
          }
        }
        if (!ok) continue;
        const idx = out.length / 2;
        out.push(x, y);
        const kk = key(x, y);
        const b = buckets.get(kk);
        if (b) b.push(idx);
        else buckets.set(kk, [idx]);
        placed++;
      }
    }
    return out;
  }

  private rebuildHash() {
    const { head, next, hcols, hrows } = this;
    head.fill(-1);
    for (let a = 0; a < this.n; a++) {
      if (this.state[a] !== State.Active) continue;
      const hi = Math.min(hcols - 1, Math.max(0, Math.floor(this.x[a] / DENSITY_R) + 1));
      const hj = Math.min(hrows - 1, Math.max(0, Math.floor(this.y[a] / DENSITY_R) + 1));
      const h = hj * hcols + hi;
      next[a] = head[h];
      head[h] = a;
    }
  }

  private dirAt(px: number, py: number): [number, number] {
    // bilinear blend of the four nearest cell directions
    const g = this.grid;
    const f = this.field;
    const gx = (px - g.ox) / CELL - 0.5;
    const gy = (py - g.oy) / CELL - 0.5;
    const i0 = Math.floor(gx);
    const j0 = Math.floor(gy);
    const fx = gx - i0;
    const fy = gy - j0;
    let sx = 0;
    let sy = 0;
    for (let dj = 0; dj <= 1; dj++) {
      for (let di = 0; di <= 1; di++) {
        const i = i0 + di;
        const j = j0 + dj;
        if (i < 0 || j < 0 || i >= g.cols || j >= g.rows) continue;
        const k = j * g.cols + i;
        if (g.cell[k] !== FREE) continue;
        const w = (di ? fx : 1 - fx) * (dj ? fy : 1 - fy);
        sx += f.dirX[k] * w;
        sy += f.dirY[k] * w;
      }
    }
    let len = Math.hypot(sx, sy);
    if (len < 1e-4) {
      const k = cellIndexAt(g, px, py);
      if (k >= 0) {
        sx = f.dirX[k];
        sy = f.dirY[k];
        len = Math.hypot(sx, sy);
      }
    }
    if (len < 1e-4) return [0, 0];
    return [sx / len, sy / len];
  }

  step() {
    if (this.done) return;
    const dt = this.dt;
    const n = this.n;
    const { x, y, vx, vy, v0, state } = this;
    this.rebuildHash();

    // 1. preferred velocity. Speed follows the collision-free speed model: a person keeps a time
    //    gap of params.headway seconds to whoever is directly ahead of them, so queues form naturally and
    //    door flow is limited by how close people can follow each other, not by an imposed rate.
    const D = 2 * RADIUS;
    // walking distance left for everyone: only someone nearer the exit can hold you up,
    // which stops two people at a merge from each waiting for the other forever
    const g0 = this.grid;
    const da = this.distNow;
    for (let a = 0; a < n; a++) {
      if (state[a] !== State.Active) continue;
      const k = cellIndexAt(g0, x[a], y[a]);
      da[a] = k >= 0 ? this.field.dist[k] : 1e9;
    }
    for (let a = 0; a < n; a++) {
      if (state[a] !== State.Active) continue;
      let [ex, ey] = this.dirAt(x[a], y[a]);
      // a little heading noise breaks perfect symmetric stand-offs
      const ang = 0.08 * gauss(this.rng);
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      [ex, ey] = [ex * c - ey * s, ex * s + ey * c];
      const hi = Math.floor(x[a] / DENSITY_R) + 1;
      const hj = Math.floor(y[a] / DENSITY_R) + 1;
      // people step away from whoever is closest to them, so queues fan out instead of
      // lining up in single file (direction part of the collision-free speed model)
      if (params.repel > 0) {
        let rx = 0;
        let ry = 0;
        for (let dj = -1; dj <= 1; dj++) {
          const rj = hj + dj;
          if (rj < 0 || rj >= this.hrows) continue;
          for (let di = -1; di <= 1; di++) {
            const ri = hi + di;
            if (ri < 0 || ri >= this.hcols) continue;
            for (let b = this.head[rj * this.hcols + ri]; b !== -1; b = this.next[b]) {
              if (b === a) continue;
              const dx = x[a] - x[b];
              const dy = y[a] - y[b];
              const d = Math.hypot(dx, dy);
              if (d > 1 || d < 1e-6) continue;
              const w = params.repel * Math.exp((D - d) / REPEL_RANGE);
              rx += (w * dx) / d;
              ry += (w * dy) / d;
            }
          }
        }
        const nx = ex + rx;
        const ny = ey + ry;
        const nl = Math.hypot(nx, ny);
        // never turn people round: the field direction keeps the lead
        if (nl > 1e-6 && (nx * ex + ny * ey) / nl > -0.2) {
          ex = nx / nl;
          ey = ny / nl;
        }
      }
      let gap = Infinity;
      for (let dj = -1; dj <= 1; dj++) {
        const rj = hj + dj;
        if (rj < 0 || rj >= this.hrows) continue;
        for (let di = -1; di <= 1; di++) {
          const ri = hi + di;
          if (ri < 0 || ri >= this.hcols) continue;
          for (let b = this.head[rj * this.hcols + ri]; b !== -1; b = this.next[b]) {
            if (b === a || da[b] >= da[a]) continue;
            const dx = x[b] - x[a];
            const dy = y[b] - y[a];
            const along = dx * ex + dy * ey;
            if (along <= 0) continue;
            const lateral = Math.abs(dx * ey - dy * ex);
            if (lateral >= D) continue;
            const d = Math.hypot(dx, dy);
            if (d < gap) gap = d;
          }
        }
      }
      const speed = Math.max(MIN_SPEED, Math.min(v0[a], (gap - D) / params.headway));
      const k = dt / TAU;
      vx[a] += (ex * speed - vx[a]) * k;
      vy[a] += (ey * speed - vy[a]) * k;
      const sp = Math.hypot(vx[a], vy[a]);
      const cap = Math.max(speed, MIN_SPEED) * 1.1;
      if (sp > cap) {
        vx[a] *= cap / sp;
        vy[a] *= cap / sp;
      }
    }

    // 2. move, then resolve overlaps with people and walls
    const px = Float32Array.from(x);
    const py = Float32Array.from(y);
    for (let a = 0; a < n; a++) {
      if (state[a] !== State.Active) continue;
      x[a] += vx[a] * dt;
      y[a] += vy[a] * dt;
    }
    const D2 = D * D;
    for (let it = 0; it < 3; it++) {
      for (let a = 0; a < n; a++) {
        if (state[a] !== State.Active) continue;
        const hi = Math.floor(px[a] / DENSITY_R) + 1;
        const hj = Math.floor(py[a] / DENSITY_R) + 1;
        for (let dj = -1; dj <= 1; dj++) {
          const rj = hj + dj;
          if (rj < 0 || rj >= this.hrows) continue;
          for (let di = -1; di <= 1; di++) {
            const ri = hi + di;
            if (ri < 0 || ri >= this.hcols) continue;
            for (let b = this.head[rj * this.hcols + ri]; b !== -1; b = this.next[b]) {
              if (b <= a || state[b] !== State.Active) continue;
              let dx = x[b] - x[a];
              let dy = y[b] - y[a];
              const d2 = dx * dx + dy * dy;
              if (d2 >= D2) continue;
              let d = Math.sqrt(d2);
              if (d < 1e-6) {
                dx = this.rng() - 0.5;
                dy = this.rng() - 0.5;
                d = Math.hypot(dx, dy);
              }
              // whoever is nearer the exit keeps their place; the one behind gives way.
              // Without this, two people pushing at a door frame lock into an arch forever.
              const push = D - d;
              const wa = da[a] < da[b] ? YIELD_FRONT : da[a] > da[b] ? 1 - YIELD_FRONT : 0.5;
              const ux = dx / d;
              const uy = dy / d;
              x[a] -= ux * push * wa;
              y[a] -= uy * push * wa;
              x[b] += ux * push * (1 - wa);
              y[b] += uy * push * (1 - wa);
            }
          }
        }
        this.collideWalls(a);
      }
    }

    // 3. velocities from actual movement, exits, bookkeeping
    const g = this.grid;
    for (let a = 0; a < n; a++) {
      if (state[a] !== State.Active) continue;
      vx[a] = (x[a] - px[a]) / dt;
      vy[a] = (y[a] - py[a]) / dt;
      const k = cellIndexAt(g, x[a], y[a]);
      if (k >= 0 && g.cell[k] === EXIT) {
        state[a] = State.Out;
        const e = g.exitId[k];
        this.exitOf[a] = e;
        this.tOut[a] = this.t + dt;
        this.perExit[e]++;
        this.lastOut[e] = this.t + dt;
        this.outCount++;
      }
    }
    this.t += dt;
    this.updateHeat();
    if (this.t + 1e-9 >= this.nextSample) this.sample();
    if (this.active() === 0 || this.t >= MAX_TIME) {
      this.done = true;
      this.sample(true);
    }
  }

  private collideWalls(a: number) {
    const g = this.grid;
    const r = RADIUS;
    const ci = Math.floor((this.x[a] - g.ox) / CELL);
    const cj = Math.floor((this.y[a] - g.oy) / CELL);
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const i = ci + di;
        const j = cj + dj;
        if (i < 0 || j < 0 || i >= g.cols || j >= g.rows) continue;
        if (g.cell[j * g.cols + i] !== WALL) continue;
        const x0 = g.ox + i * CELL;
        const y0 = g.oy + j * CELL;
        const qx = Math.min(Math.max(this.x[a], x0), x0 + CELL);
        const qy = Math.min(Math.max(this.y[a], y0), y0 + CELL);
        let dx = this.x[a] - qx;
        let dy = this.y[a] - qy;
        let d = Math.hypot(dx, dy);
        if (d < 1e-6) {
          // centre inside the wall cell: push towards the cell's free side via the field direction
          const [fx, fy] = this.dirAt(this.x[a], this.y[a]);
          dx = fx || 1;
          dy = fy;
          d = Math.hypot(dx, dy);
          this.x[a] += (dx / d) * CELL * 0.5;
          this.y[a] += (dy / d) * CELL * 0.5;
          continue;
        }
        if (d < r) {
          this.x[a] += (dx / d) * (r - d);
          this.y[a] += (dy / d) * (r - d);
        }
      }
    }
  }

  private updateHeat() {
    const { bcols, brows, counts, heat } = this;
    counts.fill(0);
    for (let a = 0; a < this.n; a++) {
      if (this.state[a] !== State.Active) continue;
      const i = Math.floor(this.x[a] / BIN);
      const j = Math.floor(this.y[a] / BIN);
      if (i < 0 || j < 0 || i >= bcols || j >= brows) continue;
      counts[j * bcols + i]++;
    }
    const alpha = Math.min(1, this.dt / 0.6);
    for (let j = 0; j < brows; j++) {
      for (let i = 0; i < bcols; i++) {
        // 3x3 tent filter -> density over about 1 m2
        let s = 0;
        let w = 0;
        for (let dj = -1; dj <= 1; dj++) {
          const jj = j + dj;
          if (jj < 0 || jj >= brows) continue;
          for (let di = -1; di <= 1; di++) {
            const ii = i + di;
            if (ii < 0 || ii >= bcols) continue;
            const ww = (2 - Math.abs(di)) * (2 - Math.abs(dj));
            s += counts[jj * bcols + ii] * ww;
            w += ww;
          }
        }
        const rho = s / w / (BIN * BIN);
        const k = j * bcols + i;
        heat[k] += (rho - heat[k]) * alpha;
        if (heat[k] > this.peakHeat[k]) this.peakHeat[k] = heat[k];
        if (heat[k] >= JAM_DENSITY) this.jamSeconds[k] += this.dt;
      }
    }
  }

  private sample(final = false) {
    const inside = this.active();
    const idx = Math.round(this.t / TIMELINE_STEP);
    while (this.timeline.length <= idx) this.timeline.push(inside);
    this.timeline[idx] = inside;
    if (!final) this.nextSample = (idx + 1) * TIMELINE_STEP;
  }

  /** run to the end (or up to maxSteps) without drawing */
  runToEnd(maxSteps = Infinity) {
    let s = 0;
    while (!this.done && s++ < maxSteps) this.step();
  }

  results(): Results {
    const escapable = this.n - this.trappedCount;
    const times: number[] = [];
    for (let a = 0; a < this.n; a++) if (this.state[a] === State.Out) times.push(this.tOut[a]);
    times.sort((p, q) => p - q);
    const finished = this.done && this.active() === 0;
    const clearance = finished && this.trappedCount === 0 && this.n > 0 ? times[times.length - 1] ?? 0 : null;
    const need90 = Math.ceil(escapable * 0.9);
    const t90 = need90 > 0 && times.length >= need90 ? times[need90 - 1] : null;
    const perExit: ExitResult[] = this.grid.exits.map((e, i) => ({
      label: e.label,
      name: e.door.name,
      doorId: e.door.id,
      count: this.perExit[i],
      share: this.outCount ? this.perExit[i] / this.outCount : 0,
      lastOut: this.lastOut[i],
      clearWidth: e.clearWidth,
    }));
    let best = -1;
    let bestV = 0;
    for (let k = 0; k < this.jamSeconds.length; k++) {
      if (this.jamSeconds[k] > bestV) {
        bestV = this.jamSeconds[k];
        best = k;
      }
    }
    let hotspot: Results['hotspot'] = null;
    if (best >= 0 && bestV >= 1) {
      const hx = (best % this.bcols + 0.5) * BIN;
      const hy = (Math.floor(best / this.bcols) + 0.5) * BIN;
      let nearExit: string | null = null;
      let nd = 3.5;
      for (const e of this.grid.exits) {
        const d = Math.hypot(e.door.x - hx, e.door.y - hy);
        if (d < nd) {
          nd = d;
          nearExit = e.label;
        }
      }
      hotspot = { x: hx, y: hy, seconds: bestV, peak: this.peakHeat[best], nearExit };
    }
    return {
      requested: this.requested,
      total: this.n,
      out: this.outCount,
      trapped: this.trappedCount,
      remaining: this.active(),
      finished,
      clearance,
      t90,
      perExit,
      hotspot,
      timeline: this.timeline.slice(),
      noExit: this.grid.exits.length === 0,
    };
  }
}
