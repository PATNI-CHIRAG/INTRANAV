# INTRANAV — Active Floor and 2D Person Prompt

Paste this into the existing INTRANAV Antigravity project. This is a focused update to the current app.

---

Review the current source and running preview, then make **only the two changes below**. Keep the existing project, navigation behavior, coordinate system, graph routing, keyboard movement, and 3D/2D layout. Do not rebuild the app or add unrelated controls.

## 1. Show only the person’s current floor in 3D

The current 3D code dims other floor groups, so they remain visible. Change the rendering so **only the floor the person is physically on is visible**:

- On Ground Floor, render only Ground Floor. On Floor 1, render only Floor 1; likewise for every other floor.
- Use the person’s actual current `floorId` from the shared location/person state to choose the visible floor. Do not show other floors as transparent, wireframe, or ghosted layers.
- Hide all other-floor building pieces and route segments. Keep the current floor’s rooms, walls, corridors, and relevant stair/elevator landing visible so the person and route make sense.
- Update the visible floor immediately when the person moves through a stair or elevator transition. Keep the 3D camera focused on that floor and the person.
- Remove the **Cutaway / Solid All** toggle because there should be one clear floor view.

Reuse the existing per-floor Three.js groups and coordinate transforms. Do not change building coordinates or floor elevations.

## 2. Replace the 2D dot and cone with a human figure

The current 2D map marks the person with an orange dot, a cone-shaped heading indicator, and sometimes an uncertainty ring. Replace that marker with a small, clear **human-shaped person icon** drawn as inline SVG or a local vector asset:

- It should read as a person at normal map zoom, with a head, body, arms/legs, and a visible face/front so the person’s facing direction is understandable.
- Rotate the person icon using the existing heading value. Keep it centered at the person’s exact map coordinates so movement in 3D matches movement on the 2D floor plan.
- Remove the orange/red dot, the cone/fan shape, and the uncertainty halo/ring from the 2D location marker. Do not replace them with another dot or cone. A small “YOU” label is fine if useful.
- Keep the person icon visible only on the 2D floor currently occupied by the person. If the map is showing another floor, keep its normal floor view and make the current-floor button identify where the person is.
- Keep the icon legible against room fills and route lines without obscuring the path.

## Keep the existing behavior

The app already has a shared person position, floor-aware coordinates, manual movement controls, and route calculations. Preserve them. Moving the person or changing floors must keep the 3D avatar, 2D person icon, current-floor indicator, and route position synchronized. Do not change the routing algorithm, sample building geometry, or coordinate definitions for this visual update.

## Check before finishing

Preview the app with the person on Ground Floor and on another floor. Confirm that only the occupied floor appears in 3D, and that the 2D human icon moves and rotates with the person without any dot, cone, or halo. Run the existing project checks if available, then briefly list the files changed and what you verified.
