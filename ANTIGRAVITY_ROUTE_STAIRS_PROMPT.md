# INTRANAV — Corrected Stairs, Elevator, and Floor Transition Prompt

Use this revised prompt in the existing INTRANAV Antigravity project. It replaces the earlier stair prompt.

---

First inspect the current source and running app. Reproduce the reported stair movement and inspect the current 3D controls. Then fix the existing implementation in place. Keep the current 2D-only route display, coordinate system, building, and person icon. Do not remove elevator controls while changing stair behavior.

## 1. Keep routes on the 2D map only

- Draw shortest and alternative route lines only on the 2D floor map, floor by floor.
- Do not draw route tubes, ribbons, or vertical route stubs in the 3D view.
- Keep the person, building, destination marker, and stair/elevator structures in 3D. Stair direction signs are allowed, but they must not become a route line through the building.

## 2. Restore elevator Up/Down controls

The current 3D movement dock has no elevator floor controls, although the app help text still says to use Up/Down. Restore clear, working **Up** and **Down** controls when the person is at or near the elevator. These buttons are for the elevator only:

- Keep them visible and working; do not remove, disable, or replace them with stair controls.
- Pressing Up or Down should move the elevator cab and person together to the next available floor in that direction, with a visible ride between landings. Update floor and z only when the elevator reaches its destination.
- Hide or disable a direction only when no served floor exists in that direction. Do not show elevator buttons when the person is at a staircase.
- Keep elevator travel separate from walking up or down stairs. Do not teleport the person to a floor as a substitute for an elevator ride.

## 3. Fix stair movement so the person can complete a climb

The current project has a U-shaped stair model and stair-transition state, but the person gets stuck while climbing. Trace the movement from the corridor into the stair, up the first flight, across the half-landing, and back down/up the second flight. Fix the actual input, collision, lane-change, elevation, and landing logic so the person can complete the entire climb with the keyboard and on-screen direction pad.

- Give clear visual guidance at the stair entrance: mark the correct **UP** lane and **DOWN** lane. Show an obvious turn-around arrow at the intermediate landing, and direction cues along both flights. These cues belong on the stair itself; do not draw the navigation route in 3D.
- Let the person enter the correct lane from the corridor, climb the first flight, turn across the intermediate landing, and continue along the opposite flight. Do not require an undiscoverable pixel-perfect position or allow a center rail/collision boundary to trap the person.
- Support climbing and descending, returning to the floor they started on, and using either stair connector. Keep the avatar’s facing direction and walking animation aligned with the flight being traversed.
- During the stair transition, update x/y/z continuously and keep movement responsive. Do not teleport or freeze the avatar at the stair entrance or midpoint.

## 4. Preserve the departure floor until arrival

The current visibility logic hides every full floor model as soon as stair transition starts. Change this behavior:

- While the person is walking on a floor, show only that floor’s full model.
- Once a stair climb starts, keep the **departure floor’s full model visible** throughout the climb. Show the connected U-shaped staircase and intermediate landing as well. Keep the destination floor’s full model hidden while the person is still on the stairs.
- At the exact moment the person reaches the destination landing, switch to the destination floor’s full model and hide the previous floor model. For descending, apply the same rule in reverse.
- Do not clear the departure floor at the z=2 m or z=6 m halfway landing. For this sample building, Ground is z=0 m, Floor 1 is z=4 m, and Floor 2 is z=8 m; intermediate stair landings are z=2 m and z=6 m. Derive midpoints from actual adjacent floor elevations for other building heights.
- Show a small status such as “Ground → Floor 1 · halfway · z=2 m” while between floors. Update the floor label only after reaching the destination landing.

## 5. Keep the 2D person marker synchronized

Preserve the human-shaped 2D person icon and keep it synchronized with the 3D avatar’s x/y position and facing direction. On the map, keep the person at the stairwell while on stairs and show the transition status. Keep the route line visible only on the 2D floor map.

## 6. Verify the reported cases

Preview and verify each case before finishing:

1. Walk from Ground into the UP stair lane; climb to z=2 m, turn at the landing, and complete the climb to Floor 1 at z=4 m. The person must not get stuck.
2. Climb from Floor 1 through z=6 m and arrive on Floor 2 at z=8 m.
3. Descend the stairs back down and confirm floor visibility switches only at the final landing.
4. Use the elevator Up and Down buttons; confirm they are present at the elevator and the cab/person travel together between floors.
5. Confirm the departure floor stays visible throughout a stair climb, the destination floor appears only at arrival, and no route line is drawn in 3D while the 2D route remains visible.

Run existing project checks if available. In your final summary, state what was changed and which of the above cases you actually verified. Do not say a case passed unless you observed it working.
