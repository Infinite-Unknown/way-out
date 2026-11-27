// Canvas renderer for one floor plan: walls, doors, furniture, people, crowd heat and drill-plan zones.
import { CELL, type Door, type Layout } from '../engine/types';
import { doorSide, exitLetters, FREE, type Grid } from '../engine/grid';
import { BIN, RADIUS, State, type Results, type Sim } from '../engine/sim';

export const ZONE_COLOURS = ['#0B7A43', '#1F5FA8', '#B5771B', '#7B3F7A', '#227C83', '#8A5A2B', '#5B6B2A', '#A23B5C'];

const C = {
  sheet: '#FBFAF6',
  ink: '#16191C',
  ink2: '#4A4F55',
  ink3: '#686D74',
  rule: '#D9D4C7',
  rule2: '#E7E3D8',
  exit: '#0B7A43',
  danger: '#C8281E',
  warn: '#E8A317',
};

export type Sel =
  | { kind: 'door'; id: string }
  | { kind: 'obstacle'; id: string }
  | { kind: 'crowd'; id: string }
  | { kind: 'wall'; id: string };

export interface Preview {
  kind: 'wall' | 'block' | 'crowd';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Transform {
  s: number; // px per metre (CSS px)
  ox: number;
  oy: number;
}

const prefersReduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeOut = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

export class PlanView {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  layout!: Layout;
  sim!: Sim;
  results: Results | null = null;
  editable = true;
  showZones = false;
  zoneStart = 0;
  showCrowdZones = true;
  selection: Sel | null = null;
  hover: Sel | null = null;
  preview: Preview | null = null;
  introStart = 0;
  t: Transform = { s: 20, ox: 0, oy: 0 };
  private heatCanvas = document.createElement('canvas');
  private zoneCanvas: HTMLCanvasElement | null = null;
  private zoneKey = '';
  private cssW = 0;
  private cssH = 0;
  private dpr = 1;
  /** extra pixel ratio for crisp offline renders (print) */
  renderScale = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
  }

  setScene(layout: Layout, sim: Sim, intro = false) {
    this.layout = layout;
    this.sim = sim;
    this.results = null;
    this.zoneCanvas = null;
    this.zoneKey = '';
    if (intro && !prefersReduced()) this.introStart = performance.now();
    else this.introStart = 0;
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(3, (window.devicePixelRatio || 1) * this.renderScale);
    this.cssW = Math.max(10, r.width);
    this.cssH = Math.max(10, r.height);
    const w = Math.round(this.cssW * this.dpr);
    const h = Math.round(this.cssH * this.dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.fit();
  }

  /** size an offscreen render (print) without touching layout */
  setSize(cssW: number, cssH: number, dpr: number) {
    this.cssW = cssW;
    this.cssH = cssH;
    this.dpr = dpr;
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.fit();
  }

  /** canvas height (css px) at which the plan fills the given width; same margins as fit() */
  idealHeight(cssW: number): number {
    if (!this.layout) return 0;
    const L = this.layout;
    const sides = new Set(L.doors.map((d) => doorSide(L, d)));
    const l = sides.has('left') ? 2.6 : 0.6;
    const r = sides.has('right') ? 2.6 : 0.6;
    const t = sides.has('top') ? 1.5 : 0.6;
    const b = (sides.has('bottom') ? 1.5 : 0.6) + 0.9;
    const pad = 20;
    const s = (cssW - 2 * pad) / (L.width + l + r);
    return (L.height + t + b) * s + 2 * pad;
  }

  private fit() {
    if (!this.layout) return;
    const pad = Math.max(20, Math.min(this.cssW, this.cssH) * 0.05);
    // leave room outside the walls for exit signs on the sides that have doors
    const L = this.layout;
    const sides = new Set(L.doors.map((d) => doorSide(L, d)));
    const l = sides.has('left') ? 2.6 : 0.6;
    const r = sides.has('right') ? 2.6 : 0.6;
    const t = sides.has('top') ? 1.5 : 0.6;
    const b = (sides.has('bottom') ? 1.5 : 0.6) + 0.9; // scale bar
    const s = Math.min((this.cssW - 2 * pad) / (L.width + l + r), (this.cssH - 2 * pad) / (L.height + t + b));
    this.t = {
      s,
      ox: pad + (this.cssW - 2 * pad - (L.width + l + r) * s) / 2 + l * s,
      oy: pad + (this.cssH - 2 * pad - (L.height + t + b) * s) / 2 + t * s,
    };
  }

  toWorld(px: number, py: number): [number, number] {
    return [(px - this.t.ox) / this.t.s, (py - this.t.oy) / this.t.s];
  }

  toScreen(x: number, y: number): [number, number] {
    return [this.t.ox + x * this.t.s, this.t.oy + y * this.t.s];
  }

  /** bounding box of a world rect in CSS px relative to the canvas */
  screenRect(x: number, y: number, w: number, h: number) {
    const [a, b] = this.toScreen(x, y);
    return { x: a, y: b, w: w * this.t.s, h: h * this.t.s };
  }

  draw(now = performance.now()) {
    if (!this.layout || !this.sim) return;
    const ctx = this.ctx;
    const { s } = this.t;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);
    ctx.fillStyle = C.sheet;
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    const L = this.layout;
    const intro = this.introStart ? (now - this.introStart) / 1000 : 10;

    ctx.save();
    ctx.translate(this.t.ox, this.t.oy);
    ctx.scale(s, s);

    // floor + metre grid
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, L.width, L.height);
    ctx.lineWidth = 1 / s;
    for (let x = 1; x < L.width; x++) {
      ctx.strokeStyle = x % 5 === 0 ? C.rule : C.rule2;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, L.height);
      ctx.stroke();
    }
    for (let y = 1; y < L.height; y++) {
      ctx.strokeStyle = y % 5 === 0 ? C.rule : C.rule2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(L.width, y);
      ctx.stroke();
    }

    if (this.showZones) this.drawZones(now);
    if (!this.showZones) this.drawHeat();

    this.drawObstacles();
    if (this.editable && this.showCrowdZones && !this.showZones) this.drawCrowdZones();
    this.drawWalls(intro);
    this.drawDoors();
    if (this.showZones) this.drawZoneArrows(now);
    this.drawPeople(intro);
    if (this.results?.hotspot && !this.showZones) this.drawHotspot(this.results.hotspot, now);
    this.drawPreview();
    this.drawSelection();
    ctx.restore();

    this.drawScaleBar();
  }

  private drawZones(now: number) {
    const g = this.sim.grid;
    const f = this.sim.field;
    const key = `${g.cols}x${g.rows}:${this.sim.n}`;
    if (!this.zoneCanvas || this.zoneKey !== key) {
      // one pixel per cell, coloured by the exit that cell drains to; alpha encodes distance for the reveal
      const zc = document.createElement('canvas');
      zc.width = g.cols;
      zc.height = g.rows;
      this.zoneCanvas = zc;
      this.zoneKey = key;
    }
    let maxD = 1;
    for (let k = 0; k < f.dist.length; k++) if (g.cell[k] === FREE && isFinite(f.dist[k]) && f.dist[k] > maxD) maxD = f.dist[k];
    const p = prefersReduced() ? 1 : easeOut((now - this.zoneStart) / 900);
    const reach = p * maxD * 1.02;
    const zc = this.zoneCanvas;
    const zctx = zc.getContext('2d')!;
    const img = zctx.createImageData(g.cols, g.rows);
    for (let k = 0; k < f.dist.length; k++) {
      if (g.cell[k] !== FREE) continue;
      const e = f.nearest[k];
      if (e < 0) {
        // unreachable floor: red wash
        img.data[k * 4] = 200;
        img.data[k * 4 + 1] = 40;
        img.data[k * 4 + 2] = 30;
        img.data[k * 4 + 3] = 70;
        continue;
      }
      if (f.dist[k] > reach) continue;
      const hex = ZONE_COLOURS[e % ZONE_COLOURS.length];
      img.data[k * 4] = parseInt(hex.slice(1, 3), 16);
      img.data[k * 4 + 1] = parseInt(hex.slice(3, 5), 16);
      img.data[k * 4 + 2] = parseInt(hex.slice(5, 7), 16);
      img.data[k * 4 + 3] = 52;
    }
    zctx.putImageData(img, 0, 0);
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(zc, g.ox, g.oy, g.cols * CELL, g.rows * CELL);
    ctx.imageSmoothingEnabled = true;
  }

  private drawZoneArrows(now: number) {
    const g = this.sim.grid;
    const f = this.sim.field;
    const ctx = this.ctx;
    const p = prefersReduced() ? 1 : easeOut((now - this.zoneStart - 500) / 500);
    if (p <= 0) return;
    ctx.globalAlpha = p;
    ctx.lineWidth = 0.07;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const step = 1.5;
    for (let y = step / 2; y < this.layout.height; y += step) {
      for (let x = step / 2; x < this.layout.width; x += step) {
        const i = Math.floor((x - g.ox) / CELL);
        const j = Math.floor((y - g.oy) / CELL);
        const k = j * g.cols + i;
        if (g.cell[k] !== FREE || f.nearest[k] < 0) continue;
        const dx = f.dirX[k];
        const dy = f.dirY[k];
        if (!dx && !dy) continue;
        ctx.strokeStyle = ZONE_COLOURS[f.nearest[k] % ZONE_COLOURS.length];
        const l = 0.32;
        const ax = x - dx * l;
        const ay = y - dy * l;
        const bx = x + dx * l;
        const by = y + dy * l;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        const hx = -dx * 0.2;
        const hy = -dy * 0.2;
        ctx.moveTo(bx + hx - dy * 0.15, by + hy + dx * 0.15);
        ctx.lineTo(bx, by);
        ctx.lineTo(bx + hx + dy * 0.15, by + hy - dx * 0.15);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawHeat() {
    const sim = this.sim;
    if (!sim || sim.t <= 0) return;
    const hc = this.heatCanvas;
    if (hc.width !== sim.bcols || hc.height !== sim.brows) {
      hc.width = sim.bcols;
      hc.height = sim.brows;
    }
    const hctx = hc.getContext('2d')!;
    const img = hctx.createImageData(sim.bcols, sim.brows);
    const src = sim.done ? sim.peakHeat : sim.heat;
    const fade = sim.done ? 0.55 : 1;
    for (let k = 0; k < src.length; k++) {
      const d = src[k];
      if (d < 1.6) continue;
      // amber from 2 people/m2, red from 4
      let r: number, g: number, b: number, a: number;
      if (d < 4) {
        const t = (d - 1.6) / 2.4;
        r = 232;
        g = 163 - t * 60;
        b = 23;
        a = 40 + t * 90;
      } else {
        const t = Math.min(1, (d - 4) / 2.5);
        r = 232 - t * 32;
        g = 103 - t * 63;
        b = 23 + t * 7;
        a = 130 + t * 80;
      }
      img.data[k * 4] = r;
      img.data[k * 4 + 1] = g;
      img.data[k * 4 + 2] = b;
      img.data[k * 4 + 3] = a * fade;
    }
    hctx.putImageData(img, 0, 0);
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(hc, 0, 0, sim.bcols * BIN, sim.brows * BIN);
  }

  private drawObstacles() {
    const ctx = this.ctx;
    for (const o of this.layout.obstacles) {
      if (o.kind === 'chairs') {
        // individual seats along the row
        const n = Math.max(1, Math.round(o.w / 0.5));
        const pitch = o.w / n;
        ctx.fillStyle = '#C9C3B4';
        for (let i = 0; i < n; i++) {
          roundRect(ctx, o.x + i * pitch + 0.05, o.y + 0.04, pitch - 0.1, o.h - 0.08, 0.07);
          ctx.fill();
        }
      } else if (o.kind === 'table') {
        ctx.fillStyle = C.rule2;
        ctx.strokeStyle = C.ink3;
        ctx.lineWidth = 0.05;
        roundRect(ctx, o.x, o.y, o.w, o.h, Math.min(0.2, o.w / 4, o.h / 4));
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillStyle = '#EEEAE0';
        ctx.fillRect(o.x, o.y, o.w, o.h);
        ctx.save();
        ctx.beginPath();
        ctx.rect(o.x, o.y, o.w, o.h);
        ctx.clip();
        ctx.strokeStyle = C.rule;
        ctx.lineWidth = 0.05;
        for (let d = -o.h; d < o.w + o.h; d += 0.45) {
          ctx.beginPath();
          ctx.moveTo(o.x + d, o.y);
          ctx.lineTo(o.x + d + o.h, o.y + o.h);
          ctx.stroke();
        }
        ctx.restore();
        ctx.strokeStyle = C.ink2;
        ctx.lineWidth = 0.06;
        ctx.strokeRect(o.x, o.y, o.w, o.h);
        if (o.kind === 'stage' && o.w > 3 && o.h > 1) {
          this.signText('STAGE', o.x + o.w / 2, o.y + o.h / 2, Math.min(0.9, o.h * 0.4), C.ink3);
        }
      }
    }
  }

  private drawCrowdZones() {
    const ctx = this.ctx;
    ctx.setLineDash([0.25, 0.18]);
    ctx.lineWidth = 0.05;
    ctx.strokeStyle = C.ink3;
    for (const c of this.layout.crowds) {
      ctx.strokeRect(c.x, c.y, c.w, c.h);
    }
    ctx.setLineDash([]);
  }

  private drawWalls(intro: number) {
    const ctx = this.ctx;
    const L = this.layout;
    const T = CELL;
    const p = easeOut(intro / 0.6);
    ctx.strokeStyle = C.ink;
    ctx.lineCap = 'butt';
    ctx.lineWidth = T;
    const per = 2 * (L.width + L.height) + 4 * T;
    if (p < 1) ctx.setLineDash([per * p, per]);
    ctx.strokeRect(-T / 2, -T / 2, L.width + T, L.height + T);
    ctx.setLineDash([]);
    ctx.lineCap = 'square';
    for (const w of L.walls) {
      ctx.globalAlpha = p;
      ctx.beginPath();
      ctx.moveTo(w.x1, w.y1);
      ctx.lineTo(w.x2, w.y2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.lineCap = 'butt';
  }

  /** world-space span of a door after snapping to cells */
  doorSpan(d: Door): { horizontal: boolean; a0: number; a1: number; line: number; side: string | null } {
    const L = this.layout;
    const side = doorSide(L, d);
    const ncell = Math.max(1, Math.round(d.width / CELL));
    let horizontal: boolean;
    let line: number;
    if (side) {
      horizontal = side === 'top' || side === 'bottom';
      line = side === 'top' ? 0 : side === 'bottom' ? L.height : side === 'left' ? 0 : L.width;
    } else {
      const w = L.walls.find((w) =>
        Math.abs(w.y1 - w.y2) < 1e-6 ? Math.abs(d.y - w.y1) < 0.3 : Math.abs(d.x - w.x1) < 0.3,
      );
      horizontal = w ? Math.abs(w.y1 - w.y2) < 1e-6 : true;
      line = w ? (horizontal ? w.y1 : w.x1) : horizontal ? d.y : d.x;
    }
    const centre = horizontal ? d.x : d.y;
    const a0 = Math.round((centre - (ncell * CELL) / 2) / CELL) * CELL;
    return { horizontal, a0, a1: a0 + ncell * CELL, line, side };
  }

  private drawDoors() {
    const ctx = this.ctx;
    const L = this.layout;
    const letters = exitLetters(L);
    const T = CELL;
    for (const d of L.doors) {
      const sp = this.doorSpan(d);
      const { horizontal, a0, a1, line, side } = sp;
      // cut the wall
      ctx.fillStyle = '#FFFFFF';
      const outward = side === 'top' || side === 'left' ? -1 : 1;
      if (side) {
        const across0 = outward < 0 ? line - T - 0.01 : line - 0.01;
        if (horizontal) ctx.fillRect(a0, across0, a1 - a0, T + 0.02);
        else ctx.fillRect(across0, a0, T + 0.02, a1 - a0);
      } else {
        if (horizontal) ctx.fillRect(a0, line - T / 2 - 0.01, a1 - a0, T + 0.02);
        else ctx.fillRect(line - T / 2 - 0.01, a0, T + 0.02, a1 - a0);
      }
      let colour = d.locked ? C.danger : C.exit;
      if (this.showZones && side && !d.locked) {
        const e = this.sim.grid.exits.find((q) => q.door.id === d.id);
        if (e) colour = ZONE_COLOURS[e.index % ZONE_COLOURS.length];
      }
      if (side) {
        // threshold bar outside the wall + sign
        const barAt = line + outward * (T + 0.1);
        ctx.strokeStyle = colour;
        ctx.lineWidth = 0.14;
        ctx.lineCap = 'round';
        ctx.beginPath();
        if (horizontal) {
          ctx.moveTo(a0 + 0.07, barAt);
          ctx.lineTo(a1 - 0.07, barAt);
        } else {
          ctx.moveTo(barAt, a0 + 0.07);
          ctx.lineTo(barAt, a1 - 0.07);
        }
        ctx.stroke();
        ctx.lineCap = 'butt';
        if (d.locked) {
          // hatch the blocked opening
          ctx.save();
          ctx.beginPath();
          const across0 = outward < 0 ? line - T : line;
          if (horizontal) ctx.rect(a0, across0, a1 - a0, T);
          else ctx.rect(across0, a0, T, a1 - a0);
          ctx.clip();
          ctx.strokeStyle = C.danger;
          ctx.lineWidth = 0.05;
          for (let k = -2; k < (a1 - a0) / 0.15 + 2; k++) {
            ctx.beginPath();
            if (horizontal) {
              ctx.moveTo(a0 + k * 0.15, across0);
              ctx.lineTo(a0 + k * 0.15 + T, across0 + T);
            } else {
              ctx.moveTo(across0, a0 + k * 0.15);
              ctx.lineTo(across0 + T, a0 + k * 0.15 + T);
            }
            ctx.stroke();
          }
          ctx.restore();
        }
        const mid = (a0 + a1) / 2;
        const letter = letters.get(d.id) ?? '?';
        const label = d.locked ? `${letter} LOCKED` : `EXIT ${letter}`;
        if (horizontal) this.sign(label, mid, line + outward * 0.95, colour, 0);
        else this.sign(label, line + outward * 0.5, mid, colour, outward);
      } else {
        // internal opening: jamb ticks
        ctx.strokeStyle = d.locked ? C.danger : C.ink2;
        ctx.lineWidth = 0.06;
        ctx.beginPath();
        if (horizontal) {
          ctx.moveTo(a0, line - 0.25);
          ctx.lineTo(a0, line + 0.25);
          ctx.moveTo(a1, line - 0.25);
          ctx.lineTo(a1, line + 0.25);
        } else {
          ctx.moveTo(line - 0.25, a0);
          ctx.lineTo(line + 0.25, a0);
          ctx.moveTo(line - 0.25, a1);
          ctx.lineTo(line + 0.25, a1);
        }
        ctx.stroke();
        if (d.locked) {
          ctx.strokeStyle = C.danger;
          ctx.lineWidth = 0.12;
          ctx.beginPath();
          if (horizontal) {
            ctx.moveTo(a0, line);
            ctx.lineTo(a1, line);
          } else {
            ctx.moveTo(line, a0);
            ctx.lineTo(line, a1);
          }
          ctx.stroke();
        }
      }
    }
  }

  /** a signage chip in world units, sized to stay readable */
  /** anchorX: 0 centres the chip on x; -1/1 puts its inner edge at x and grows outward */
  private sign(text: string, x: number, y: number, bg: string, anchorX: number) {
    const ctx = this.ctx;
    const s = this.t.s;
    const fontPx = Math.max(11, Math.min(15, s * 0.55));
    const fs = fontPx / s;
    ctx.font = `700 ${fs}px "Barlow Condensed", sans-serif`;
    const tw = ctx.measureText(text).width;
    const padX = fs * 0.5;
    const hgt = fs * 1.45;
    const w = tw + 2 * padX;
    x += (anchorX * w) / 2;
    roundRect(ctx, x - w / 2, y - hgt / 2, w, hgt, fs * 0.25);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + fs * 0.05);
  }

  private signText(text: string, x: number, y: number, size: number, colour: string) {
    const ctx = this.ctx;
    ctx.font = `700 ${size}px "Barlow Condensed", sans-serif`;
    ctx.fillStyle = colour;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y);
  }

  private drawPeople(intro: number) {
    const ctx = this.ctx;
    const sim = this.sim;
    const r = Math.max(RADIUS * 0.82, 1.6 / this.t.s);
    const cx = this.layout.width / 2;
    const cy = this.layout.height / 2;
    const maxD = Math.hypot(cx, cy) || 1;
    const popping = intro < 1.2;
    const byZone = this.showZones;
    // batch by colour to keep draw calls low
    const groups = new Map<string, number[]>();
    for (let a = 0; a < sim.n; a++) {
      const st = sim.state[a];
      if (st === State.Out) continue;
      let colour = st === State.Trapped ? C.danger : C.ink;
      if (byZone && st !== State.Trapped && sim.homeExit[a] >= 0) colour = ZONE_COLOURS[sim.homeExit[a] % ZONE_COLOURS.length];
      let k = 1;
      if (popping) {
        const delay = 0.35 + (Math.hypot(sim.x[a] - cx, sim.y[a] - cy) / maxD) * 0.45;
        k = easeOut((intro - delay) / 0.25);
        if (k <= 0) continue;
      }
      const key = k < 1 ? `${colour}|${k.toFixed(2)}` : colour;
      let arr = groups.get(key);
      if (!arr) groups.set(key, (arr = []));
      arr.push(a);
    }
    for (const [key, arr] of groups) {
      const [colour, kStr] = key.split('|');
      const k = kStr ? parseFloat(kStr) : 1;
      ctx.fillStyle = colour;
      ctx.globalAlpha = (byZone ? 0.95 : 0.86) * k;
      const rr = r * (0.6 + 0.4 * k);
      ctx.beginPath();
      for (const a of arr) {
        ctx.moveTo(sim.x[a] + rr, sim.y[a]);
        ctx.arc(sim.x[a], sim.y[a], rr, 0, Math.PI * 2);
      }
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  private drawHotspot(h: NonNullable<Results['hotspot']>, now: number) {
    const ctx = this.ctx;
    const pulse = prefersReduced() ? 0 : (Math.sin(now / 420) + 1) / 2;
    ctx.strokeStyle = C.danger;
    ctx.lineWidth = 0.09;
    ctx.setLineDash([0.3, 0.2]);
    ctx.beginPath();
    ctx.arc(h.x, h.y, 1.3 + pulse * 0.12, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private drawPreview() {
    const p = this.preview;
    if (!p) return;
    const ctx = this.ctx;
    if (p.kind === 'wall') {
      ctx.strokeStyle = 'rgba(22,25,28,0.55)';
      ctx.lineWidth = CELL;
      ctx.lineCap = 'square';
      ctx.beginPath();
      ctx.moveTo(p.x1, p.y1);
      ctx.lineTo(p.x2, p.y2);
      ctx.stroke();
      ctx.lineCap = 'butt';
      const len = Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
      this.label(`${len.toFixed(2).replace(/\.?0+$/, '')} m`, (p.x1 + p.x2) / 2, (p.y1 + p.y2) / 2 - 0.6);
      return;
    }
    const x = Math.min(p.x1, p.x2);
    const y = Math.min(p.y1, p.y2);
    const w = Math.abs(p.x2 - p.x1);
    const h = Math.abs(p.y2 - p.y1);
    ctx.fillStyle = p.kind === 'crowd' ? 'rgba(11,122,67,0.10)' : 'rgba(22,25,28,0.10)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = p.kind === 'crowd' ? C.exit : C.ink2;
    ctx.lineWidth = 0.06;
    ctx.setLineDash([0.25, 0.15]);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
    this.label(`${fmtM(w)} x ${fmtM(h)} m`, x + w / 2, y - 0.5);
  }

  private label(text: string, x: number, y: number) {
    const ctx = this.ctx;
    const fs = 12 / this.t.s;
    ctx.font = `600 ${fs}px Barlow, sans-serif`;
    const tw = ctx.measureText(text).width;
    roundRect(ctx, x - tw / 2 - fs * 0.5, y - fs * 0.75, tw + fs, fs * 1.5, fs * 0.3);
    ctx.fillStyle = C.ink;
    ctx.fill();
    ctx.fillStyle = '#FFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y);
  }

  private drawSelection() {
    const ctx = this.ctx;
    for (const [sel, colour, width] of [
      [this.hover, 'rgba(22,25,28,0.45)', 0.05],
      [this.selection, C.ink, 0.08],
    ] as const) {
      if (!sel || !this.editable) continue;
      const b = this.bounds(sel);
      if (!b) continue;
      ctx.strokeStyle = colour;
      ctx.lineWidth = width;
      ctx.setLineDash(sel === this.selection ? [] : [0.2, 0.12]);
      const m = 0.12;
      roundRect(ctx, b.x - m, b.y - m, b.w + 2 * m, b.h + 2 * m, 0.12);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  /** world-space bounds of a selectable thing */
  bounds(sel: Sel): { x: number; y: number; w: number; h: number } | null {
    const L = this.layout;
    if (sel.kind === 'door') {
      const d = L.doors.find((q) => q.id === sel.id);
      if (!d) return null;
      const sp = this.doorSpan(d);
      const out = sp.side === 'top' || sp.side === 'left' ? -1 : sp.side ? 1 : 0;
      const t0 = sp.side ? Math.min(sp.line, sp.line + out * 0.45) : sp.line - 0.2;
      const t1 = sp.side ? Math.max(sp.line, sp.line + out * 0.45) : sp.line + 0.2;
      return sp.horizontal
        ? { x: sp.a0, y: t0, w: sp.a1 - sp.a0, h: t1 - t0 }
        : { x: t0, y: sp.a0, w: t1 - t0, h: sp.a1 - sp.a0 };
    }
    if (sel.kind === 'wall') {
      const w = L.walls.find((q) => q.id === sel.id);
      if (!w) return null;
      return {
        x: Math.min(w.x1, w.x2) - CELL / 2,
        y: Math.min(w.y1, w.y2) - CELL / 2,
        w: Math.abs(w.x2 - w.x1) + CELL,
        h: Math.abs(w.y2 - w.y1) + CELL,
      };
    }
    const list = sel.kind === 'obstacle' ? L.obstacles : L.crowds;
    const o = list.find((q) => q.id === sel.id);
    return o ? { x: o.x, y: o.y, w: o.w, h: o.h } : null;
  }

  private drawScaleBar() {
    const ctx = this.ctx;
    const len = this.layout.width > 20 ? 5 : 2;
    const [x0, y0] = this.toScreen(0, this.layout.height);
    const y = Math.min(this.cssH - 10, y0 + (this.layout.doors.some((d) => doorSide(this.layout, d) === 'bottom') ? 1.9 : 0.9) * this.t.s);
    const x = x0;
    const w = len * this.t.s;
    ctx.strokeStyle = C.ink2;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y - 4);
    ctx.stroke();
    ctx.font = '500 12px Barlow, sans-serif';
    ctx.fillStyle = C.ink2;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${len} m`, x + w + 6, y - 1);
  }
}

export function fmtM(v: number): string {
  return (Math.round(v * 100) / 100).toString();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2)));
}

export type { Grid };
