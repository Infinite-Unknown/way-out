import { describe, expect, test } from 'vitest';
import { Sim } from '../src/engine/sim';
import type { Layout } from '../src/engine/types';
import { doorRoom, measureFlow } from './helpers';
import { TEMPLATES } from '../src/engine/templates';

describe('walking', () => {
  test('a lone person crosses 20 m of open floor at their own speed (within 5%)', () => {
    const layout: Layout = {
      name: 'corridor',
      width: 24,
      height: 4,
      walls: [],
      doors: [{ id: 'd', x: 24, y: 2, width: 2, locked: false }],
      obstacles: [],
      crowds: [{ id: 'c', x: 3.6, y: 1.8, w: 0.4, h: 0.4, count: 1 }],
    };
    const sim = new Sim(layout, { seed: 3 });
    const startX = sim.x[0];
    const v0 = sim.v0[0];
    sim.runToEnd();
    const distance = 24 - startX;
    const expected = distance / v0;
    // allow the 0.5 s acceleration from standing
    expect(sim.tOut[0]).toBeGreaterThan(expected * 0.97);
    expect(sim.tOut[0]).toBeLessThan(expected * 1.05 + 0.5);
  });
});

describe('door flow against published figures', () => {
  // Fire-safety design guides (SFPE Handbook) use a maximum specific flow of about 1.3 people per
  // second per metre of door width. The model must land between 1.1 and 1.5 for ordinary doors.
  for (const width of [0.75, 1.0, 1.5, 2.0]) {
    test(`a ${width} m door passes 1.1 to 1.5 people/s per metre`, () => {
      for (const seed of [1, 2, 3]) {
        const m = measureFlow(doorRoom(width, 150), seed);
        expect(m.res.finished).toBe(true);
        expect(m.specific).toBeGreaterThan(1.1);
        expect(m.specific).toBeLessThan(1.5);
      }
    });
  }

  test('doubling the door width roughly doubles the flow', () => {
    const f1 = [1, 2, 3].map((s) => measureFlow(doorRoom(1.0, 150), s).flow);
    const f2 = [1, 2, 3].map((s) => measureFlow(doorRoom(2.0, 150), s).flow);
    const mean = (a: number[]) => a.reduce((p, q) => p + q, 0) / a.length;
    const ratio = mean(f2) / mean(f1);
    expect(ratio).toBeGreaterThan(1.6);
    expect(ratio).toBeLessThan(2.4);
  });
});

describe('model behaviour', () => {
  test('same seed, same result', () => {
    const a = new Sim(TEMPLATES[0].build(), { seed: 7 });
    const b = new Sim(TEMPLATES[0].build(), { seed: 7 });
    a.runToEnd();
    b.runToEnd();
    expect(a.results()).toEqual(b.results());
  });

  test('a sealed room reports everyone trapped instead of running forever', () => {
    const layout = doorRoom(1.0, 40);
    layout.doors[0].locked = true;
    const sim = new Sim(layout, { seed: 1 });
    expect(sim.done).toBe(true);
    const r = sim.results();
    expect(r.noExit).toBe(true);
    expect(r.trapped).toBe(40);
    expect(r.clearance).toBeNull();
  });

  test('a room behind a wall with no opening is trapped, the rest still leave', () => {
    const layout = doorRoom(1.5, 60);
    layout.walls.push({ id: 'w', x1: 0, y1: 4, x2: 12, y2: 4 });
    const sim = new Sim(layout, { seed: 1 });
    sim.runToEnd();
    const r = sim.results();
    expect(r.trapped).toBeGreaterThan(0);
    expect(r.out + r.trapped).toBe(r.total);
    expect(r.clearance).toBeNull();
  });

  test('an opening in an internal wall lets people through', () => {
    const layout = doorRoom(1.5, 60);
    layout.walls.push({ id: 'w', x1: 0, y1: 4, x2: 12, y2: 4 });
    layout.doors.push({ id: 'o', x: 3, y: 4, width: 1.5, locked: false });
    const sim = new Sim(layout, { seed: 1 });
    sim.runToEnd();
    const r = sim.results();
    expect(r.trapped).toBe(0);
    expect(r.finished).toBe(true);
  });

  test('a room with slow walkers takes longer to empty', () => {
    const base = new Sim(doorRoom(1.5, 80), { seed: 4 });
    base.runToEnd();
    const slowLayout = doorRoom(1.5, 80);
    slowLayout.slowShare = 0.5;
    const slow = new Sim(slowLayout, { seed: 4 });
    slow.runToEnd();
    expect(slow.results().clearance!).toBeGreaterThan(base.results().clearance!);
  });

  test('every template empties completely and unlocking its locked exit makes it faster', () => {
    for (const t of TEMPLATES) {
      const before = new Sim(t.build(), { seed: 1 });
      before.runToEnd();
      const rb = before.results();
      expect(rb.finished, t.id).toBe(true);
      expect(rb.clearance, t.id).not.toBeNull();
      const layout = t.build();
      const locked = layout.doors.filter((d) => d.locked);
      if (!locked.length) continue;
      locked.forEach((d) => (d.locked = false));
      const after = new Sim(layout, { seed: 1 });
      after.runToEnd();
      expect(after.results().clearance!, t.id).toBeLessThan(rb.clearance!);
    }
  });
});
