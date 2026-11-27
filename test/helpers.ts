import type { Layout } from '../src/engine/types';
import { Sim } from '../src/engine/sim';

export function doorRoom(doorWidth: number, people = 120): Layout {
  return {
    name: 'test room',
    width: 12,
    height: 10,
    walls: [],
    doors: [{ id: 'd', x: 6, y: 10, width: doorWidth, locked: false }],
    obstacles: [],
    crowds: [{ id: 'c', x: 1, y: 1, w: 10, h: 6, count: people }],
  };
}

/** specific flow (people / s / m clear width) between the 20th and 80th percentile exit times */
export function measureFlow(layout: Layout, seed = 1) {
  const sim = new Sim(layout, { seed });
  sim.runToEnd();
  const times: number[] = [];
  for (let a = 0; a < sim.n; a++) if (sim.tOut[a] >= 0) times.push(sim.tOut[a]);
  times.sort((p, q) => p - q);
  const i0 = Math.floor(times.length * 0.2);
  const i1 = Math.floor(times.length * 0.8);
  const flow = (i1 - i0) / (times[i1] - times[i0]);
  const width = sim.grid.exits[0].clearWidth;
  return { flow, specific: flow / width, width, sim, res: sim.results() };
}
