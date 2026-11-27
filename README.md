# Way Out

**A fire-drill simulator for any hall.** Sketch the room, fill it with people, press Run, and watch them leave. Way Out tells you how long the room takes to empty, where people get crushed together, and which exit each part of the room should use. Change one thing, like unlocking a side door, and compare before and after side by side. Then print a one-page drill plan to pin up by the door.

![The school hall template: before and after unlocking the side door](assets/e2e/03-compare.png)

## Why

Schools, community halls and places of worship fill rooms with people every week. Very few of them know how fast those rooms empty or where people will get stuck, and a fire engineer costs money they do not have. Way Out is free, runs in any browser and needs no account, so a caretaker, a teacher or an event organiser can check a room in a few minutes.

> Way Out is a planning aid, not a certified fire-safety assessment. It models walking to the exits, not smoke, stairs, alarms or panic.

## What it does

- **Three ready rooms** so the first screen is never empty: a school assembly hall (306 students, a stage, rows of chairs, one locked side door), a community hall dinner (140 guests at tables) and a classroom block (224 people, eight classrooms off one corridor, one locked stair door).
- **Draw your own**: walls, doors (a door in an outside wall is an exit, a door in an inside wall is an opening), chairs, tables and stages, and the areas where people are. Undo and redo, keyboard shortcuts, room size and the share of slow walkers.
- **Run the evacuation** live at 1x, 4x or 10x. A heat layer turns amber and red where people are packed tight. Results: time until the last person is out, time until 90% are out, the busiest exit and the worst crush point (ringed on the plan).
- **Try a change**: the plan is copied, you change the copy, and both versions run side by side with the same people and the same random seed. A chip shows the time saved.
- **Drill plan**: each exit's catchment area in its own colour, with arrows along the walking route, and a print layout that fits one A4 page.
- **Share** a room as a link. Rooms are also kept in the browser between visits.
- **Trapped people are reported**, not hidden: if part of the room has no route to an open exit, those people are drawn in red and counted.

| Result | Drill plan | Printed page |
|---|---|---|
| ![Result](assets/e2e/02-result.png) | ![Drill plan](assets/e2e/04-drill-plan.png) | ![Print](assets/e2e/05-print.png) |

## How the model works

- The floor is a grid of 25 cm cells. A shortest-walking-distance field to the nearest open exit is computed with Dijkstra's algorithm (8 neighbours, no corner cutting, a small extra cost next to walls so routes keep off them). It also records which exit each cell drains to, which is where the drill-plan colours come from.
- Each person is a disc 46 cm across with their own preferred walking speed (mean 1.34 m/s, or about 0.7 m/s for the share of slow walkers you set).
- People walk down the distance field. Their speed follows a collision-free speed model: they keep a time gap of about one second to the person directly ahead of them, and they step aside from people who get too close, so queues and fans form at doors and aisles by themselves. Only someone nearer the exit can hold you up, which stops two people at a merge from waiting for each other forever.
- Overlaps with people and walls are resolved geometrically each step; whoever is nearer the exit keeps their place.
- Fixed 0.05 s time step and a seeded random number generator: the same room always gives the same result, so before and after comparisons are fair.

### How we checked it

`npm test` runs these checks on the engine:

- A lone person crosses 20 m of open floor in distance / speed (within 5%).
- Door flow: a crowd of 150 leaves a room through one door. The measured flow per metre of door width, over the middle 60% of the crowd, three seeds each:

  | Door width | Measured flow (people / s / m) |
  |---|---|
  | 0.75 m | 1.28 to 1.43 |
  | 1.0 m | 1.27 to 1.32 |
  | 1.5 m | 1.27 to 1.34 |
  | 2.0 m | 1.23 to 1.28 |

  Fire-safety design guides use about 1.3 people per second per metre of door width as the maximum flow through a doorway. The test fails if any door leaves the 1.1 to 1.5 band.
- Doubling a door's width roughly doubles the flow (ratio between 1.6 and 2.4).
- The same seed gives the same result.
- A room with every exit locked reports everyone trapped instead of running forever; people behind a wall with no opening are reported trapped while the rest still leave; an inside door lets them through.
- Every template empties completely, and unlocking its locked exit makes it faster.

`scripts/e2e.mjs` drives the built app in a real browser (18 checks): the hall run, try a change, unlock the side door by double-click, run both, the delta chip, the drill plan, printing, drawing a room from blank, undo and redo, trapped people, room size and slow walkers, the share link, no sideways scrolling at 375 px and no console errors.

## Run it

Requires Node 20 or newer.

```bash
npm install
npm run dev        # http://localhost:5183
npm test           # engine tests
npm run build      # static site in dist/
npm run preview    # serve dist/ on http://localhost:4173
node scripts/e2e.mjs http://localhost:4173/   # browser checks (needs a local Chromium for Playwright)
```

No environment variables, keys or accounts. The built site is static and can be hosted anywhere.

## Tech

TypeScript, Vite and the Canvas 2D API, no framework. The simulation engine (`src/engine/`) has no DOM dependencies. Fonts: Barlow and Barlow Condensed (SIL Open Font License) via Fontsource. Icons: Lucide (ISC). Tests: Vitest. Browser checks: Playwright.

## Limits

- Walking only: no smoke, no stairs, no lifts, no alarm delay or the time people take to react before they move.
- One floor at a time, axis-aligned walls, rectangular furniture.
- Everyone heads for the nearest open exit by walking distance. Real people often go back the way they came in, so real drills can be slower than the plan.
- The numbers are for comparing layouts and planning drills, not for certifying a building.

## Licence

MIT. See [LICENSE](LICENSE).
