import { CELL, MARGIN, type Door, type Layout } from './types';

export const FREE = 0;
export const WALL = 1;
export const EXIT = 2;

export interface ExitInfo {
  /** index into the exits array, also the value stored in Grid.exitId */
  index: number;
  door: Door;
  /** the side of the room the exit is on */
  side: 'top' | 'bottom' | 'left' | 'right';
  /** clear width in metres after snapping to the grid */
  clearWidth: number;
  label: string;
}

export interface Grid {
  cols: number;
  rows: number;
  /** world x of the grid's left edge (negative: the margin) */
  ox: number;
  oy: number;
  cell: Uint8Array;
  /** exit index for EXIT cells, -1 elsewhere */
  exitId: Int16Array;
  exits: ExitInfo[];
  /** internal doors that cut an opening, for drawing */
  openings: Door[];
  /** doors that did not land on any wall */
  strayDoors: Door[];
}

const EPS = 0.3; // how close (m) a door centre must be to a wall line to attach to it

export function exitLetter(i: number): string {
  return String.fromCharCode(65 + (i % 26));
}

export function buildGrid(layout: Layout): Grid {
  const W = layout.width;
  const H = layout.height;
  const cols = Math.round(W / CELL) + 2 * MARGIN;
  const rows = Math.round(H / CELL) + 2 * MARGIN;
  const ox = -MARGIN * CELL;
  const oy = -MARGIN * CELL;
  const cell = new Uint8Array(cols * rows).fill(WALL);
  const exitId = new Int16Array(cols * rows).fill(-1);
  const cx = (i: number) => ox + (i + 0.5) * CELL;
  const cy = (j: number) => oy + (j + 0.5) * CELL;

  // interior
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const x = cx(i);
      const y = cy(j);
      if (x > 0 && x < W && y > 0 && y < H) cell[j * cols + i] = FREE;
    }
  }

  // internal walls: cells whose centre lies within half a cell of the segment
  for (const w of layout.walls) {
    const x1 = Math.min(w.x1, w.x2);
    const x2 = Math.max(w.x1, w.x2);
    const y1 = Math.min(w.y1, w.y2);
    const y2 = Math.max(w.y1, w.y2);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const x = cx(i);
        const y = cy(j);
        if (x >= x1 - CELL / 2 && x <= x2 + CELL / 2 && y >= y1 - CELL / 2 && y <= y2 + CELL / 2) {
          cell[j * cols + i] = WALL;
        }
      }
    }
  }

  // obstacles
  for (const o of layout.obstacles) {
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const x = cx(i);
        const y = cy(j);
        if (x > o.x && x < o.x + o.w && y > o.y && y < o.y + o.h) cell[j * cols + i] = WALL;
      }
    }
  }

  const exits: ExitInfo[] = [];
  const openings: Door[] = [];
  const strayDoors: Door[] = [];

  let perimeterIdx = 0;
  for (const d of layout.doors) {
    // snap the opening to whole cells: n cells wide, starting on a grid line
    const ncell = Math.max(1, Math.round(d.width / CELL));
    const span = (centre: number): [number, number] => {
      const s0 = Math.round((centre - (ncell * CELL) / 2) / CELL) * CELL;
      return [s0, s0 + ncell * CELL];
    };
    let side: ExitInfo['side'] | null = null;
    if (Math.abs(d.y) < EPS) side = 'top';
    else if (Math.abs(d.y - H) < EPS) side = 'bottom';
    else if (Math.abs(d.x) < EPS) side = 'left';
    else if (Math.abs(d.x - W) < EPS) side = 'right';

    if (side) {
      const letter = exitLetter(perimeterIdx++);
      if (d.locked) continue; // a locked exit is just wall
      const index = exits.length;
      let n = 0;
      const horizontal = side === 'top' || side === 'bottom';
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          const x = cx(i);
          const y = cy(j);
          const along = horizontal ? x : y;
          const [a0, a1] = span(horizontal ? d.x : d.y);
          if (along < a0 || along > a1) continue;
          const across = horizontal ? y : x;
          const outside =
            side === 'top' ? across < 0 : side === 'bottom' ? across > H : side === 'left' ? across < 0 : across > W;
          if (!outside) continue;
          const k = j * cols + i;
          cell[k] = EXIT;
          exitId[k] = index;
          if (Math.abs(across - (side === 'top' || side === 'left' ? -CELL / 2 : (horizontal ? H : W) + CELL / 2)) < 1e-6) n++;
        }
      }
      exits.push({ index, door: d, side, clearWidth: n * CELL, label: `Exit ${letter}` });
      continue;
    }

    // internal opening: find the wall it sits on
    const wall = layout.walls.find((w) => {
      if (Math.abs(w.y1 - w.y2) < 1e-6) {
        return Math.abs(d.y - w.y1) < EPS && d.x >= Math.min(w.x1, w.x2) - EPS && d.x <= Math.max(w.x1, w.x2) + EPS;
      }
      return Math.abs(d.x - w.x1) < EPS && d.y >= Math.min(w.y1, w.y2) - EPS && d.y <= Math.max(w.y1, w.y2) + EPS;
    });
    if (!wall) {
      strayDoors.push(d);
      continue;
    }
    if (d.locked) {
      openings.push(d);
      continue;
    }
    const horizontal = Math.abs(wall.y1 - wall.y2) < 1e-6;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const x = cx(i);
        const y = cy(j);
        const along = horizontal ? x : y;
        const [a0, a1] = span(horizontal ? d.x : d.y);
        const across = horizontal ? y : x;
        const line = horizontal ? wall.y1 : wall.x1;
        if (along > a0 && along < a1 && Math.abs(across - line) <= CELL / 2 + 1e-6) {
          const inside = x > 0 && x < W && y > 0 && y < H;
          if (inside) cell[j * cols + i] = FREE;
        }
      }
    }
    openings.push(d);
  }

  return { cols, rows, ox, oy, cell, exitId, exits, openings, strayDoors };
}

export function cellIndexAt(g: Grid, x: number, y: number): number {
  const i = Math.floor((x - g.ox) / CELL);
  const j = Math.floor((y - g.oy) / CELL);
  if (i < 0 || j < 0 || i >= g.cols || j >= g.rows) return -1;
  return j * g.cols + i;
}

export function doorSide(layout: Layout, d: Door): ExitInfo['side'] | null {
  if (Math.abs(d.y) < EPS) return 'top';
  if (Math.abs(d.y - layout.height) < EPS) return 'bottom';
  if (Math.abs(d.x) < EPS) return 'left';
  if (Math.abs(d.x - layout.width) < EPS) return 'right';
  return null;
}

/** door id -> "A", "B"... for every perimeter door, locked or not (stable letters). */
export function exitLetters(layout: Layout): Map<string, string> {
  const m = new Map<string, string>();
  let k = 0;
  for (const d of layout.doors) if (doorSide(layout, d)) m.set(d.id, exitLetter(k++));
  return m;
}
