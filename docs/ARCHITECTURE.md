# INTRANAV Architecture, Coordinate Model & Positioning Guide

## 1. Canonical Local Metric Coordinate System

All geometry, graph nodes, 2D SVG rendering, and 3D Three.js meshes share **one building-local metric frame**:

| Axis | Meaning | Units |
| :--- | :--- | :--- |
| **`x`** | East / Right on the 2D floor plan (`0` to `44 m` in demo) | meters (`m`) |
| **`y`** | North / Up on the 2D floor plan (`0` to `26 m` in demo) | meters (`m`) |
| **`z`** | Physical vertical elevation above Ground Floor datum | meters (`m`) |

- **Origin `(0, 0, 0)`**: Southwest exterior corner at Ground Floor slab elevation.
- **Physical Elevations**: Each `Floor` stores an explicit `elevationMeters` (`Ground = 0 m`, `Floor 1 = 4 m`, `Floor 2 = 8 m`). Floor indices/numbers are **never** treated as meters.
- **Floor Plan Transforms (`FloorTransform`)**: Each floor records `{ originOffset, rotationDeg, scaleToMeters }` and converts source-plan coordinates via `planToBuilding()` and `buildingToPlan()` in `src/engine/coordinates.ts`.
- **3D Projection (`buildingToThree`)**: Maps `(x, y, z)` to Three.js Y-up space as `(x - centerX, z, -(y - centerY))` so `+X` is East, `+Y` is vertical elevation, and `-Z` is North.
- **2D Projection (`buildingToSvg`)**: Maps `(x, y)` to SVG viewport coordinates with `+y` flipped (`maxY - y`) so North is up on screen.

---

## 2. Map Geometry vs. Routing Graph

- **Map Geometry (`FloorGeometry`)**: Stores footprint polygons, walkable corridor polygons, non-walkable obstacles (reception desk, planters, atrium voids), and wall segments with door openings.
- **Room / POI Model (`RoomPOI`)**: Each room has a display `polygon`, `labelPoint`, and an explicit `doorPoint` + `doorNodeId` on the corridor network. Routes terminate at the room's routable door node rather than cutting through walls to the polygon center.
- **Weighted Multi-Floor Graph (`GraphNode`, `GraphEdge`, `Connector`)**:
  - Horizontal edges store `horizontalMeters` derived from metric Euclidean distance and `estimatedSeconds` at `1.35 m/s` walking speed.
  - Vertical transitions (`elevator`, `stairs`, `ramp`) are explicit inter-floor edges linking matching connector landings across floors. Each carries `verticalMeters`, `horizontalMeters` (stair tread run), `estimatedSeconds` (including boarding dwell for elevators), `accessible`, and `available`.
  - Floors never connect implicitly by `(x, y)` proximity.

### Data Validation (`src/engine/validation.ts`)
`validateBuilding()` runs automatically and checks:
- Missing or duplicate IDs across floors, nodes, rooms, connectors, and edges
- Invalid or mismatched `horizontalMeters` / `verticalMeters` vs. node/floor geometry
- Connectors missing floor landings or referencing mismatched floor nodes
- Rooms missing valid door nodes on the same floor
- Disconnected floors or unreachable rooms from `defaultStartNodeId`

---

## 3. Routing Engine & Alternatives (`src/engine/routing.ts`)

1. **Best Route (Metric A\*)**:
   - Uses an admissible heuristic: `distance2D(n, goal) + |z(n) - z(goal)|` (in meters for `shortest`, or divided by max speed for `fastest`).
   - **Hard constraints vs. soft preferences**:
     - `stepFreeOnly` and `avoidStairs` strictly exclude `stairs` / non-accessible edges.
     - `preferElevator` applies soft weights (`0.65×` on elevator, `1.85×` on stairs) so stairs remain valid if an elevator is closed.
2. **Distinct Alternatives (Yen's *k*-Shortest Paths)**:
   - Computes up to `k = 14` loop-free candidate paths, prioritizes paths using distinct vertical connectors (e.g., Main Elevator vs. East Stairs vs. West Grand Stairs), and filters near-duplicate corridor overlaps (`> 78%` shared edges).
   - Displays up to 3 routes (`BEST`, `ALT 1`, `ALT 2`) using both distinct colors and line patterns (`solid`, `dashed`, `dotted`), plus clear explanations of distance/time/connector differences.
3. **Failure Diagnosis**:
   - When hard constraints or closed connectors block all routes, `computeRoutes()` identifies the exact cause (e.g., closed elevator under step-free mode) and offers nearest valid fallback routes when available.

---

## 4. Editing the Sample Building (`src/data/demoBuilding.ts`)

To modify or extend the demo building:
1. Edit or add floor definitions in `FLOORS` (keeping `elevationMeters` in physical meters).
2. Add room polygons and wall openings in `ROOMS` and `*_WALLS`, ensuring every room references a valid `doorNodeId` on the same floor.
3. Add graph nodes in `NODES` and connect them via `makeFlatEdge()` or `makeVerticalEdge()` in `EDGES`.
4. Run `npm test` — `validateBuilding(DEMO_BUILDING)` will immediately verify metric edge lengths, connector landings, and full graph reachability.

---

## 5. Location Tracking: Honest Demo vs. Real-World Requirements

INTRANAV separates positioning behind a provider/adapter boundary (`src/location/providers.ts`):
- **Deterministic Demo Simulator (`simulateRouteEstimateAtTime`)**: Smoothly advances along the chosen route at `1.35 m/s` (scaled by `1× / 1.5× / 2×`), animating corridor walking, stair climbing, and elevator cab rides.
- **Browser Geolocation (`requestBrowserGeolocation`)**: Only requested after explicit user action (**Use my location**). Because browser GPS/Wi-Fi cannot reliably determine indoor floors or sub-5 m corridor positions inside buildings, readings are honestly flagged as uncertain with their reported accuracy radius and fallback options.

### What Production Indoor Positioning Requires
To achieve real-world indoor accuracy (`1–3 m` horizontal + reliable floor detection):
1. **Facility Surveying & Georeferencing**: Surveyed architectural plans aligned to building-local `(x, y, z)` coordinates and an accurate affine transform from WGS84/site coordinates when transitioning from outdoors.
2. **Indoor RF / Visual Infrastructure**:
   - **BLE Beacons / Bluetooth 5.1 AoA** or **UWB Anchors** (sub-meter accuracy) deployed at known `(x, y, z)` coordinates, or
   - **Wi-Fi RTT (IEEE 802.11mc)** / RF fingerprinting calibrated via site walk-surveys, or
   - **QR / NFC Wayfinding Checkpoints** mounted at entrances, elevator lobbies, and corridor junctions.
3. **Sensor Fusion & Map Matching**: Client or edge fusion combining RF ranging with smartphone IMU (pedometer step-length + gyroscope heading) and barometer pressure deltas for floor transitions, constrained to walkable corridor polygons (`snapLocationToGraph`).
4. **Backend Services**: Beacon/AP registry API, live facility/elevator status feed (WebSocket/REST), and calibration/fingerprint map storage.
