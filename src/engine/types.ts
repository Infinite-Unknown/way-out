// Layout model. All lengths are metres. The room is the rectangle [0, width] x [0, height];
// its perimeter is a wall. A door on the perimeter is an exit; a door on an internal wall is an opening.

export interface Wall {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Door {
  id: string;
  /** centre of the door on its wall */
  x: number;
  y: number;
  width: number;
  locked: boolean;
  /** shown on the plan and in results, e.g. "Main doors" */
  name?: string;
}

export type ObstacleKind = 'chairs' | 'stage' | 'table' | 'block';

export interface Obstacle {
  id: string;
  kind: ObstacleKind;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Crowd {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  count: number;
}

export interface Layout {
  name: string;
  width: number;
  height: number;
  walls: Wall[];
  doors: Door[];
  obstacles: Obstacle[];
  crowds: Crowd[];
  /** share of people who walk slowly (children, older people, mobility aids), 0..1 */
  slowShare?: number;
}

export const CELL = 0.25; // metres per grid cell
export const MARGIN = 3; // cells of void around the room
