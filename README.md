# INTRANAV — Synchronized 3D & 2D Multi-Floor Indoor Navigation

INTRANAV is an interactive, browser-based indoor wayfinding application featuring synchronized **3D interior navigation** (Three.js) and **2D floor-plan mapping** (SVG) backed by a shared metric coordinate system and a weighted multi-floor routing graph.

> **Demo Data Notice:** The bundled **Northgate Innovation Hall** dataset (`src/data/demoBuilding.ts`) is **Demo Building / sample data** modeled in a local metric coordinate system (`meters`). It is not surveyed real-world facility geometry, and browser GPS cannot accurately locate users inside multi-floor buildings without dedicated indoor infrastructure.

---

## Live link 
https://intranav.vercel.app

## Quick Start

### Prerequisites
- Node.js `>= 18` (tested on Node `v22.14.0`)
- npm `>= 9`

### Install & Run
```bash
npm install
npm run dev
```
Open the local URL printed by Vite (typically `http://localhost:5173`).

### Available Scripts
| Command | Purpose |
| :--- | :--- |
| `npm run dev` | Start local Vite development server |
| `npm run build` | TypeScript project check (`tsc -b`) + production bundle (`vite build`) |
| `npm run preview` | Preview the built production bundle locally |
| `npm test` | Run Vitest unit & routing tests (`vitest run`) |
| `npm run typecheck` | Run strict TypeScript check (`tsc --noEmit`) |

---

## Simple Navigation Walkthrough

1. The app opens directly into **Northgate Innovation Hall (Demo Building · Sample Data)** with the person placed at **Main Entrance (Ground Floor, 0 m)** and destination set to **Choose destination** (click **Example: Room 202** or search for any room).
2. Choose a **Start Floor** and **Start Location** (or click any walkable corridor on the **2D Floor Map** to place the person there).
3. Choose a **Destination Floor** and **Destination** (e.g., **Room 202**) and click **Find Route**:
   - **SHORTEST** (solid navy line): shortest valid path (e.g., via **Main Elevator**)
   - **ALT 1 / ALT 2** (dashed teal / dotted violet): genuinely distinct valid alternatives (e.g., **East Stairs** or **West Grand Stairs**) showing total meters, floors crossed, and connector used.
4. Move the person in **3D** using **W/A/S/D** or **Arrow keys** or the on-screen directional pad (`1 m` steps). Movement obeys walkable corridors, doorways, and solid walls, updates the **2D Floor Map** marker by the exact metric delta, updates remaining distance, and recalculates if you walk off-route. When near stairs or the elevator, use the **Up / Down** floor buttons to transition between floors.

---

## Project Architecture

```text
src/
├── types/navigation.ts           # Canonical Building, Floor, RoomPOI, Graph, Route & Location types
├── data/demoBuilding.ts          # 3-floor demo building (Ground=0m, Floor 1=4m, Floor 2=8m)
├── engine/
│   ├── coordinates.ts            # planToBuilding, buildingToPlan, buildingToThree, buildingToSvg, projections
│   ├── validation.ts             # Structural validator for IDs, edge lengths, landings & floor connectivity
│   ├── routing.ts                # Metric A* + Yen's k-shortest alternatives + constraint diagnostics
│   ├── steps.ts                  # Turn-by-turn instruction & floor-itinerary generator
│   ├── snapping.ts               # Walkable edge snapping, wall/door movement & progress tracking
│   └── __tests__/navigation.test.ts
├── location/
│   └── providers.ts              # Location provider interfaces & honest adapters
├── components/
│   ├── Building3DView.tsx        # Synchronized Three.js 3D cutaway, avatar, D-pad & floor transitions
│   ├── FloorMap2D.tsx            # Synchronized interactive SVG floor plan, click-to-place & scale bar
│   └── DestinationSearch.tsx     # Compact floor-scoped destination combobox
└── App.tsx                       # Compact top control bar + shared route/floor/person state
```

For full coordinate system specifications, routing cost formulas, how to edit the sample map, and production indoor positioning requirements, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
