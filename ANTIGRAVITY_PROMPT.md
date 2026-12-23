# INTRANAV — Simple Antigravity Update Prompt

Paste everything below into the existing INTRANAV project in Antigravity.

---

You are updating my existing INTRANAV project. **First inspect the current source code and the running app, then simplify and improve what is already there. Do not start a second project or replace the whole app.** Keep the existing React, TypeScript, Vite, Three.js setup and reuse the working building data, coordinates, map, and routing modules where they help. Remove or redesign the parts that make the experience feel crowded.

## What I want

A very simple indoor navigation screen with two main views:

- **Left: 3D building.** Show a clear multi-floor building and one visible person/avatar. I can move the person with the keyboard (W/A/S/D or arrow keys) and simple on-screen direction buttons. The person must stay on walkable corridors and pass through doors, stairs, or elevators rather than walking through walls.
- **Right: 2D floor map.** Show the matching floor plan, the same person’s current position and direction, the destination, and the selected route. Include simple floor buttons such as G, 1, and 2. Make the person’s current floor obvious.

Keep the two views side by side on a normal desktop screen and give them most of the screen. Put the controls in a small, clear row above them—**do not put a tall dashboard/sidebar between the user and the maps**. On a phone, show a simple 3D / 2D switch so each view remains usable.

## Simple user flow

When the app first opens or is reset, place the demo person at Main Entrance, show the matching start floor, leave the destination as a clear “Choose destination” placeholder, and show no stale route or nearly completed simulation. Keep Room 202 easy to find as the example destination.

1. The user selects a **start floor**, then chooses a named current location on that floor (for example Main Entrance) or clicks a point on the 2D map.
2. The user selects a **destination floor** and a room/location (for example Room 202). Searchable location fields are fine; keep them compact.
3. The app resolves each selection to that floor’s mapped coordinates and walkable graph. Show the shortest route first and up to two genuinely different available alternatives. Show each route’s total distance in meters, floors crossed, and stairs/elevator used. Selecting a route highlights it in both views.
4. Moving the person in 3D updates the person marker on the 2D map immediately. For example, moving 5 m west in the 3D building must move the marker by 5 m west in the floor map. If the person is following a route, update remaining distance and recalculate from the new position when needed.

## Coordinates and path finding

Use the existing building data and coordinate modules if correct. Keep one shared, documented coordinate system: **x = east/west, y = north/south, and z = physical floor elevation, all in meters**. A selected floor determines which floor map and elevation apply; then the selected room, entrance, or map point supplies its x/y position. Convert this same position into both the Three.js scene and the 2D map. Never give the 3D model and 2D map separate scales or unrelated coordinates.

Route through the existing walkable graph, not a straight line through rooms or walls. Use the shortest valid path as the default and find distinct valid alternatives when they exist. Stairs and elevators must be explicit links between floor landings. Calculate displayed distance from the mapped path segments and label units clearly. If a location is not connected or the map does not contain a valid path, explain that instead of drawing a fake route.

Keep the coordinate/map data editable so I can later replace the sample building with my building’s measured floor plans and coordinates. Clearly label the current building as demo/sample data. The movement in this version can be manual/demo movement; do not pretend browser GPS provides accurate indoor positioning and do not add complicated hardware or backend work.

## Keep the interface focused

Prioritize only: start location, destination, Find Route, shortest route, alternate routes, current floor, and moving the person. Simplify or remove the crowded category filters, preference switches, connector administration, long instruction lists, extra simulator settings, and redundant buttons unless one is essential to this flow. Keep useful camera controls, but make the default 3D view show the building and person clearly from a helpful angle. Make the route, person, and destination easy to distinguish in both views.

## Finish

First tell me briefly which existing files you plan to keep and simplify. Then implement the update in this project. Keep changes focused, make the interface easy for a first-time user, and preserve working routing/coordinate logic instead of rewriting it unnecessarily. Finally, run the project’s existing build/checks if available and summarize what changed, how I use it, and any limitations. Do not claim a check passed unless you ran it.

### Done means

I can choose a start floor and current location, choose a destination on another floor, see the shortest route highlighted first plus other valid routes with distances, and move the person in the 3D view while the same position moves by the matching coordinates on the 2D floor map.

