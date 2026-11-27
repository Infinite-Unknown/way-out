import type { Crowd, Door, Layout, Obstacle, Wall } from './types';

export interface Template {
  id: string;
  name: string;
  blurb: string;
  build: () => Layout;
}

let uid = 0;
const id = (p: string) => `${p}${++uid}`;

function chairBlock(x: number, y: number, w: number, rows: number, perRow: number, obstacles: Obstacle[], crowds: Crowd[]) {
  // a chair row is 0.5 m deep with a 0.5 m seated gap in front of it
  for (let r = 0; r < rows; r++) {
    obstacles.push({ id: id('o'), kind: 'chairs', x, y: y + r + 0.5, w, h: 0.5 });
  }
  crowds.push({ id: id('c'), x, y, w, h: rows, count: rows * perRow });
}

function assemblyHall(): Layout {
  uid = 0;
  const obstacles: Obstacle[] = [{ id: id('o'), kind: 'stage', x: 4, y: 0, w: 16, h: 3 }];
  const crowds: Crowd[] = [];
  chairBlock(2, 5, 9, 9, 17, obstacles, crowds);
  chairBlock(13, 5, 9, 9, 17, obstacles, crowds);
  const doors: Door[] = [
    { id: id('d'), x: 12, y: 16, width: 2, locked: false, name: 'Main doors' },
    { id: id('d'), x: 0, y: 4, width: 1, locked: false, name: 'Stage left' },
    { id: id('d'), x: 24, y: 9, width: 1.5, locked: true, name: 'Side door' },
  ];
  return { name: 'School assembly hall', width: 24, height: 16, walls: [], doors, obstacles, crowds };
}

function communityHall(): Layout {
  uid = 0;
  const obstacles: Obstacle[] = [
    { id: id('o'), kind: 'block', x: 0, y: 0, w: 5, h: 4 }, // kitchen
    { id: id('o'), kind: 'stage', x: 12, y: 0, w: 8, h: 2 },
  ];
  const crowds: Crowd[] = [];
  // eight-seat tables, 1.5 m square, on a 3.5 m grid
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 5; c++) {
      if (r === 0 && c === 0) continue;
      const tx = 1.75 + c * 3.5;
      const ty = 4 + r * 3.25;
      obstacles.push({ id: id('o'), kind: 'table', x: tx, y: ty, w: 1.5, h: 1.5 });
      crowds.push({ id: id('c'), x: tx - 0.75, y: ty - 0.75, w: 3, h: 3, count: 10 });
    }
  }
  const doors: Door[] = [
    { id: id('d'), x: 10, y: 14, width: 1.75, locked: false, name: 'Front doors' },
    { id: id('d'), x: 20, y: 6, width: 1, locked: false, name: 'Fire exit' },
  ];
  return { name: 'Community hall dinner', width: 20, height: 14, walls: [], doors, obstacles, crowds };
}

function classroomBlock(): Layout {
  uid = 0;
  const W = 30;
  const walls: Wall[] = [
    { id: id('w'), x1: 0, y1: 5, x2: W, y2: 5 },
    { id: id('w'), x1: 0, y1: 7.5, x2: W, y2: 7.5 },
  ];
  const doors: Door[] = [];
  const obstacles: Obstacle[] = [];
  const crowds: Crowd[] = [];
  for (let k = 1; k < 4; k++) {
    walls.push({ id: id('w'), x1: k * 7.5, y1: 0, x2: k * 7.5, y2: 5 });
    walls.push({ id: id('w'), x1: k * 7.5, y1: 7.5, x2: k * 7.5, y2: 12.5 });
  }
  for (let k = 0; k < 4; k++) {
    const x0 = k * 7.5;
    // classroom doors open onto the corridor, near one corner like most schools
    doors.push({ id: id('d'), x: x0 + 6, y: 5, width: 1, locked: false });
    doors.push({ id: id('d'), x: x0 + 6, y: 7.5, width: 1, locked: false });
    for (const [y0, flip] of [
      [0, false],
      [7.5, true],
    ] as const) {
      for (let r = 0; r < 3; r++) {
        const dy = flip ? 4 - r * 1.25 - 0.5 : 1 + r * 1.25;
        obstacles.push({ id: id('o'), kind: 'table', x: x0 + 1, y: y0 + dy, w: 4.5, h: 0.5 });
      }
      crowds.push({ id: id('c'), x: x0 + 0.5, y: y0 + 0.5, w: 6, h: 4, count: 28 });
    }
  }
  doors.push({ id: id('d'), x: 0, y: 6.25, width: 1.5, locked: false, name: 'West stairs' });
  doors.push({ id: id('d'), x: W, y: 6.25, width: 1.5, locked: true, name: 'East stairs' });
  return { name: 'Classroom block', width: W, height: 12.5, walls, doors, obstacles, crowds };
}

export const TEMPLATES: Template[] = [
  { id: 'hall', name: 'School assembly hall', blurb: '306 students, stage, chair rows', build: assemblyHall },
  { id: 'community', name: 'Community hall dinner', blurb: '140 guests at round tables', build: communityHall },
  { id: 'classrooms', name: 'Classroom block', blurb: '8 classrooms off one corridor', build: classroomBlock },
];

export function blankLayout(): Layout {
  return {
    name: 'My room',
    width: 16,
    height: 10,
    walls: [],
    doors: [{ id: newId('d'), x: 8, y: 10, width: 1.5, locked: false }],
    obstacles: [],
    crowds: [],
  };
}

let fresh = 0;
export function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${(++fresh).toString(36)}`;
}
