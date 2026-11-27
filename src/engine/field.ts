import { CELL } from './types';
import { EXIT, FREE, type Grid } from './grid';

export interface Field {
  /** walking distance (m) to the nearest open exit; Infinity if none reachable */
  dist: Float64Array;
  /** which exit that is (-1 if none) */
  nearest: Int16Array;
  /** unit direction to walk, per cell */
  dirX: Float32Array;
  dirY: Float32Array;
}

const NB = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
] as const;

/** Extra cost of walking in a cell that touches a wall: people keep off walls and chair edges. */
const WALL_HUG_COST = 0.6;

class Heap {
  k: number[] = [];
  v: number[] = [];
  push(key: number, val: number) {
    const k = this.k;
    const v = this.v;
    k.push(key);
    v.push(val);
    let i = k.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= k[i]) break;
      [k[p], k[i]] = [k[i], k[p]];
      [v[p], v[i]] = [v[i], v[p]];
      i = p;
    }
  }
  pop(): [number, number] {
    const k = this.k;
    const v = this.v;
    const top: [number, number] = [k[0], v[0]];
    const lk = k.pop()!;
    const lv = v.pop()!;
    if (k.length) {
      k[0] = lk;
      v[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < k.length && k[l] < k[m]) m = l;
        if (r < k.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]];
        [v[m], v[i]] = [v[i], v[m]];
        i = m;
      }
    }
    return top;
  }
  get size() {
    return this.k.length;
  }
}

export function buildField(g: Grid): Field {
  const n = g.cols * g.rows;
  const dist = new Float64Array(n).fill(Infinity);
  const nearest = new Int16Array(n).fill(-1);
  const passable = (k: number) => g.cell[k] === FREE || g.cell[k] === EXIT;

  // cells next to a wall cost a little more, so routes keep a body-width off walls
  const hug = new Float32Array(n);
  for (let j = 1; j < g.rows - 1; j++) {
    for (let i = 1; i < g.cols - 1; i++) {
      const k = j * g.cols + i;
      if (g.cell[k] !== FREE) continue;
      for (const [di, dj] of NB) {
        if (!passable(k + dj * g.cols + di)) {
          hug[k] = WALL_HUG_COST;
          break;
        }
      }
    }
  }

  const heap = new Heap();
  for (let k = 0; k < n; k++) {
    if (g.cell[k] === EXIT) {
      dist[k] = 0;
      nearest[k] = g.exitId[k];
      heap.push(0, k);
    }
  }
  while (heap.size) {
    const [d, k] = heap.pop();
    if (d > dist[k]) continue;
    const i = k % g.cols;
    const j = (k / g.cols) | 0;
    for (const [di, dj, c] of NB) {
      const ni = i + di;
      const nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= g.cols || nj >= g.rows) continue;
      const nk = nj * g.cols + ni;
      if (g.cell[nk] !== FREE) continue;
      // no corner cutting
      if (di && dj && (!passable(j * g.cols + ni) || !passable(nj * g.cols + i))) continue;
      const nd = d + c * CELL * (1 + hug[nk]);
      if (nd < dist[nk]) {
        dist[nk] = nd;
        nearest[nk] = nearest[k];
        heap.push(nd, nk);
      }
    }
  }

  // descent direction: weighted sum of downhill neighbours
  const dirX = new Float32Array(n);
  const dirY = new Float32Array(n);
  for (let j = 1; j < g.rows - 1; j++) {
    for (let i = 1; i < g.cols - 1; i++) {
      const k = j * g.cols + i;
      if (g.cell[k] !== FREE || !isFinite(dist[k])) continue;
      let sx = 0;
      let sy = 0;
      let best = 0;
      let bx = 0;
      let by = 0;
      for (const [di, dj, c] of NB) {
        const nk = (j + dj) * g.cols + (i + di);
        if (!passable(nk) || !isFinite(dist[nk])) continue;
        if (di && dj && (!passable(j * g.cols + i + di) || !passable((j + dj) * g.cols + i))) continue;
        const drop = (dist[k] - dist[nk]) / (c * CELL);
        if (drop > 0) {
          sx += (drop * di) / c;
          sy += (drop * dj) / c;
          if (drop > best) {
            best = drop;
            bx = di / c;
            by = dj / c;
          }
        }
      }
      let len = Math.hypot(sx, sy);
      if (len < 1e-6) {
        sx = bx;
        sy = by;
        len = Math.hypot(sx, sy) || 1;
      }
      dirX[k] = sx / len;
      dirY[k] = sy / len;
    }
  }
  return { dist, nearest, dirX, dirY };
}
