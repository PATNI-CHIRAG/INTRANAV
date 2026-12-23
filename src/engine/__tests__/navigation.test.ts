import { describe, expect, it } from 'vitest';
import { DEMO_BUILDING } from '../../data/demoBuilding';
import {
  buildingToPlan,
  buildingToThree,
  planToBuilding,
} from '../coordinates';
import { computeRoutes, DEFAULT_PREFERENCES } from '../routing';
import {
  computeRouteProgress,
  findNearbyElevator,
  getStairLayout,
  hasArrivedAtDestination,
  isWalkablePoint,
  snapLocationToGraph,
  stepPersonWithStairs,
  tryMoveWalkable,
  type WalkablePersonState,
} from '../snapping';
import { validateBuilding } from '../validation';

describe('DEMO_BUILDING validation', () => {
  it('passes validation with zero errors or warnings', () => {
    const issues = validateBuilding(DEMO_BUILDING);
    expect(issues).toEqual([]);
  });

  it('catches missing landings or invalid edge lengths when mutated', () => {
    const broken = structuredClone(DEMO_BUILDING);
    broken.edges[0].horizontalMeters = 999;
    broken.connectors[0].landings.pop();
    const issues = validateBuilding(broken);
    expect(issues.some((i) => i.code === 'EDGE_LENGTH_MISMATCH')).toBe(true);
    expect(issues.some((i) => i.code === 'CONNECTOR_MISSING_LANDING_NODE' || i.message.length > 0)).toBe(true);
  });
});

describe('Coordinate transforms', () => {
  it('round-trips planToBuilding and buildingToPlan cleanly with rotation and offset', () => {
    const transform = {
      originOffset: { x: 10, y: 5 },
      rotationDeg: 30,
      scaleToMeters: 0.5,
    };
    const raw = { x: 12, y: 8 };
    const b = planToBuilding(raw, transform);
    const back = buildingToPlan(b, transform);
    expect(back.x).toBeCloseTo(raw.x, 6);
    expect(back.y).toBeCloseTo(raw.y, 6);
  });

  it('maps physical floor elevation z into Three.js Y-up space without using floor index', () => {
    const floor4 = DEMO_BUILDING.floors.find((f) => f.id === 'floor-4')!;
    expect(floor4.elevationMeters).toBe(16);
    const threePos = buildingToThree(
      { x: 30, y: 20, z: floor4.elevationMeters },
      DEMO_BUILDING.bounds
    );
    expect(threePos.x).toBeCloseTo(0, 6);
    expect(threePos.y).toBe(16);
    expect(threePos.z).toBeCloseTo(0, 6);
  });

  it('defines five floors (G..4) across 60 x 40 m bounds at 4 m floor intervals', () => {
    expect(DEMO_BUILDING.bounds).toEqual({ minX: 0, minY: 0, maxX: 60, maxY: 40 });
    expect(DEMO_BUILDING.floors.map((f) => [f.id, f.elevationMeters])).toEqual([
      ['floor-g', 0],
      ['floor-1', 4],
      ['floor-2', 8],
      ['floor-3', 12],
      ['floor-4', 16],
    ]);
  });
});

describe('Multi-floor routing & alternatives to Room 202', () => {
  const room202 = DEMO_BUILDING.rooms.find((r) => r.id === 'poi-202')!;

  it('finds best route plus two distinct alternatives from Main Entrance to Room 202', () => {
    const result = computeRoutes(
      DEMO_BUILDING,
      DEMO_BUILDING.defaultStartNodeId,
      room202,
      DEFAULT_PREFERENCES
    );
    expect(result.blockedReason).toBeUndefined();
    expect(result.routes.length).toBeGreaterThanOrEqual(2);
    expect(result.routes.length).toBeLessThanOrEqual(3);

    // Ensure routes use distinct vertical connectors (no duplicate alternatives)
    const connSets = result.routes.map((r) => r.connectorsUsed.map((c) => c.id).join(','));
    expect(new Set(connSets).size).toBe(result.routes.length);

    // Verify distance breakdown consistency
    for (const r of result.routes) {
      expect(r.totalMeters).toBeCloseTo(r.horizontalMeters + r.verticalMeters, 1);
      expect(r.verticalMeters).toBe(8);
      expect(r.floorsCrossed[0]).toBe('floor-g');
      expect(r.floorsCrossed[r.floorsCrossed.length - 1]).toBe('floor-2');
      expect(r.steps[r.steps.length - 1].action).toBe('arrive');
      expect(r.steps[r.steps.length - 1].instruction).toContain('Room 202');
    }
  });

  it('respects step-free constraint by excluding stairs', () => {
    const result = computeRoutes(
      DEMO_BUILDING,
      DEMO_BUILDING.defaultStartNodeId,
      room202,
      { ...DEFAULT_PREFERENCES, stepFreeOnly: true }
    );
    expect(result.routes.length).toBeGreaterThanOrEqual(1);
    for (const r of result.routes) {
      expect(r.accessible).toBe(true);
      expect(r.connectorsUsed.every((c) => c.type === 'elevator')).toBe(true);
    }
  });

  it('explains impossibility and offers fallback stair routes when elevator is closed under step-free mode', () => {
    const result = computeRoutes(
      DEMO_BUILDING,
      DEMO_BUILDING.defaultStartNodeId,
      room202,
      { ...DEFAULT_PREFERENCES, stepFreeOnly: true },
      { 'conn-elev-main': false }
    );
    expect(result.routes.length).toBe(0);
    expect(result.blockedReason).toContain('Main Elevator');
    expect(result.fallbackRoutes && result.fallbackRoutes.length).toBeGreaterThan(0);
  });

  it('keeps preferElevator as soft preference so stairs still work when elevator is unavailable', () => {
    const result = computeRoutes(
      DEMO_BUILDING,
      DEMO_BUILDING.defaultStartNodeId,
      room202,
      { ...DEFAULT_PREFERENCES, preferElevator: true },
      { 'conn-elev-main': false }
    );
    expect(result.routes.length).toBeGreaterThanOrEqual(1);
    expect(result.routes[0].connectorsUsed[0].type).toBe('stairs');
  });

  it('routes non-adjacently from Ground to Floor 4 via direct elevator + stair alternatives and reroutes when elevator closes', () => {
    const obsDeck = DEMO_BUILDING.rooms.find((r) => r.id === 'poi-405')!;
    const res = computeRoutes(
      DEMO_BUILDING,
      DEMO_BUILDING.defaultStartNodeId,
      obsDeck,
      DEFAULT_PREFERENCES
    );
    expect(res.blockedReason).toBeUndefined();
    expect(res.routes.length).toBe(3);

    const best = res.routes[0];
    expect(best.connectorsUsed.map((c) => c.type)).toEqual(['elevator']);
    expect(best.verticalMeters).toBe(16);
    expect(best.edgeIds).toContain('v-elev-g-4');
    // Includes 8 s elevator waiting/boarding + 14 s cab travel (22 s) + walking seconds
    expect(best.estimatedSeconds).toBeGreaterThan(35);
    expect(best.steps.some((s) => s.action === 'elevator-up' && s.targetFloorId === 'floor-4')).toBe(true);

    const stairAlts = res.routes.slice(1);
    expect(stairAlts.every((r) => r.connectorsUsed.every((c) => c.type === 'stairs'))).toBe(true);
    expect(new Set(stairAlts.map((r) => r.connectorsUsed[0].id)).size).toBe(2);

    const rerouted = computeRoutes(
      DEMO_BUILDING,
      DEMO_BUILDING.defaultStartNodeId,
      obsDeck,
      DEFAULT_PREFERENCES,
      { 'conn-elev-main': false }
    );
    expect(rerouted.blockedReason).toBeUndefined();
    expect(rerouted.routes.length).toBeGreaterThanOrEqual(2);
    expect(rerouted.routes.length).toBeLessThanOrEqual(3);
    expect(rerouted.routes.every((r) => r.connectorsUsed.every((c) => c.type === 'stairs'))).toBe(true);
  });
});

describe('Location snapping and route progress', () => {
  const room202 = DEMO_BUILDING.rooms.find((r) => r.id === 'poi-202')!;

  it('snaps nearby corridor readings cleanly and flags distant readings as uncertain', () => {
    const valid = snapLocationToGraph(DEMO_BUILDING, {
      rawX: 30.4,
      rawY: 8.5,
      floorId: 'floor-g',
      confidence: 0.92,
      uncertaintyMeters: 1.2,
      source: 'simulated',
      sourceLabel: 'Demo Simulator',
    });
    expect(valid.isUncertain).toBe(false);
    expect(valid.snappedX).toBeCloseTo(30.0, 2);

    const outside = snapLocationToGraph(DEMO_BUILDING, {
      rawX: 95,
      rawY: 60,
      floorId: 'floor-g',
      confidence: 0.9,
      uncertaintyMeters: 2,
      source: 'browser-geolocation',
      sourceLabel: 'Browser Geolocation',
    });
    expect(outside.isUncertain).toBe(true);
    expect(outside.uncertaintyReason).toBeDefined();
  });

  it('tracks route progress accurately along the chosen path', () => {
    const res = computeRoutes(
      DEMO_BUILDING,
      DEMO_BUILDING.defaultStartNodeId,
      room202,
      DEFAULT_PREFERENCES
    );
    const route = res.routes[0];
    const snapped = snapLocationToGraph(DEMO_BUILDING, {
      rawX: 30,
      rawY: 8.2,
      floorId: 'floor-g',
      source: 'simulated',
      sourceLabel: 'Demo Simulator',
    });
    const progress = computeRouteProgress(DEMO_BUILDING, route, snapped);
    expect(progress.onRoute).toBe(true);
    expect(progress.progressMeters).toBeCloseTo(7.0, 1);
    expect(progress.remainingTotalMeters).toBeCloseTo(route.totalMeters - 7.0, 1);
  });
});

describe('Walkable corridor movement and wall/door collision', () => {
  it('allows moving 5 m west along the central spine without crossing walls', () => {
    const res = tryMoveWalkable(DEMO_BUILDING, 'floor-g', { x: 30, y: 20.0 }, -5, 0);
    expect(res.moved).toBe(true);
    expect(res.position.x).toBeCloseTo(25, 2);
    expect(res.position.y).toBeCloseTo(20.0, 2);
  });

  it('allows entering Room 202 through its doorway at x=42.25 but blocks walking through its solid wall at x=38', () => {
    const viaDoor = tryMoveWalkable(DEMO_BUILDING, 'floor-2', { x: 42.25, y: 18.4 }, 0, -1.2);
    expect(viaDoor.moved).toBe(true);
    expect(viaDoor.position.y).toBeLessThan(18.0);

    const viaWall = tryMoveWalkable(DEMO_BUILDING, 'floor-2', { x: 38, y: 18.4 }, 0, -1.2);
    expect(viaWall.moved).toBe(false);
    expect(viaWall.blockedByWall).toBe(true);
    expect(viaWall.position.y).toBeGreaterThanOrEqual(18.0);
  });

  it('detects Main Elevator landing across all 5 floors with correct Up/Down boundaries and ignores staircases', () => {
    const onGround = findNearbyElevator(DEMO_BUILDING, 'floor-g', { x: 30, y: 24.5 });
    expect(onGround).not.toBeNull();
    expect(onGround!.upFloorId).toBe('floor-1');
    expect(onGround!.downFloorId).toBeUndefined();

    const onFloor2 = findNearbyElevator(DEMO_BUILDING, 'floor-2', { x: 30, y: 24.5 });
    expect(onFloor2!.upFloorId).toBe('floor-3');
    expect(onFloor2!.downFloorId).toBe('floor-1');

    const onFloor4 = findNearbyElevator(DEMO_BUILDING, 'floor-4', { x: 30, y: 24.5 });
    expect(onFloor4!.upFloorId).toBeUndefined();
    expect(onFloor4!.downFloorId).toBe('floor-3');

    const nearStairs = findNearbyElevator(DEMO_BUILDING, 'floor-g', { x: 8.25, y: 25.8 });
    expect(nearStairs).toBeNull();
  });

  it('climbs U-shaped West Grand Stairs continuously across all 5 floors (z = 2, 6, 10, 14 m) and back down', () => {
    const westStairs = DEMO_BUILDING.connectors.find((c) => c.id === 'conn-stairs-west')!;
    const layout = getStairLayout(westStairs);

    let person: WalkablePersonState = {
      x: 9.1,
      y: 26.8,
      z: 0,
      floorId: 'floor-g',
      headingRad: Math.PI / 2,
    };

    const climbTargets = [
      { from: 'floor-g', to: 'floor-1', zMid: 2.0, zEnd: 4 },
      { from: 'floor-1', to: 'floor-2', zMid: 6.0, zEnd: 8 },
      { from: 'floor-2', to: 'floor-3', zMid: 10.0, zEnd: 12 },
      { from: 'floor-3', to: 'floor-4', zMid: 14.0, zEnd: 16 },
    ];

    for (const seg of climbTargets) {
      person = stepPersonWithStairs(DEMO_BUILDING, person, layout.lane1CenterX - person.x, 0).state;
      for (let i = 0; i < 6; i++) {
        person = stepPersonWithStairs(DEMO_BUILDING, person, 0, 1).state;
      }
      expect(person.stairTransition).toBeDefined();
      expect(person.floorId).toBe(seg.from); // Departure floor preserved until arrival
      expect(person.stairTransition!.toFloorId).toBe(seg.to);
      expect(person.y).toBeGreaterThanOrEqual(layout.turnY);
      expect(person.z).toBeCloseTo(seg.zMid, 2);

      person = stepPersonWithStairs(DEMO_BUILDING, person, layout.lane2CenterX - person.x, 0).state;
      expect(person.z).toBeCloseTo(seg.zMid, 2);

      for (let i = 0; i < 6; i++) {
        person = stepPersonWithStairs(DEMO_BUILDING, person, 0, -1).state;
      }
      expect(person.stairTransition).toBeUndefined();
      expect(person.floorId).toBe(seg.to);
      expect(person.z).toBe(seg.zEnd);
      expect(isWalkablePoint(DEMO_BUILDING, seg.to, { x: person.x, y: person.y }, false)).toBe(true);
    }

    // Descend back from Floor 4 (z=16 m) -> zMid=14 m -> Floor 3 (z=12 m)
    for (let i = 0; i < 6; i++) {
      person = stepPersonWithStairs(DEMO_BUILDING, person, 0, 1).state;
    }
    expect(person.stairTransition).toBeDefined();
    expect(person.floorId).toBe('floor-4');
    expect(person.z).toBeCloseTo(14.0, 2);
    person = stepPersonWithStairs(DEMO_BUILDING, person, layout.lane1CenterX - person.x, 0).state;
    for (let i = 0; i < 6; i++) {
      person = stepPersonWithStairs(DEMO_BUILDING, person, 0, -1).state;
    }
    expect(person.stairTransition).toBeUndefined();
    expect(person.floorId).toBe('floor-3');
    expect(person.z).toBe(12);
  });

  it('routes to Skyline Terrace Overlook via its corridor doorway below East Stairs and counts arrival only inside', () => {
    const terrace = DEMO_BUILDING.rooms.find((r) => r.id === 'poi-205')!;
    expect(terrace.doorPoint).toEqual({ x: 53.2, y: 21.5 });

    const floor2Result = computeRoutes(DEMO_BUILDING, 'f2-e-jct', terrace, DEFAULT_PREFERENCES);
    expect(floor2Result.blockedReason).toBeUndefined();
    const directRoute = floor2Result.routes[0];
    expect(directRoute.nodeIds).toEqual(['f2-e-jct', 'f2-205-jct', 'f2-205-door', 'f2-205-dest']);
    expect(directRoute.nodeIds).not.toContain('f2-stairs-e');

    expect(hasArrivedAtDestination(terrace, { x: 53.2, y: 21.5, floorId: 'floor-2' })).toBe(false);
    expect(hasArrivedAtDestination(terrace, { x: 53.5, y: 21.5, floorId: 'floor-2' })).toBe(false);
    expect(hasArrivedAtDestination(terrace, { x: 53.3, y: 24.0, floorId: 'floor-2' })).toBe(false);
    expect(hasArrivedAtDestination(terrace, { x: 56.2, y: 21.5, floorId: 'floor-3' })).toBe(false);

    let person: WalkablePersonState = {
      x: 51.75,
      y: 21.5,
      z: 8,
      floorId: 'floor-2',
      headingRad: 0,
    };
    person = stepPersonWithStairs(DEMO_BUILDING, person, 2.2, 0).state; // x = 53.95 (inside door, short of destination)
    expect(person.x).toBeGreaterThan(53.5);
    expect(hasArrivedAtDestination(terrace, person)).toBe(false);

    person = stepPersonWithStairs(DEMO_BUILDING, person, 2.0, 0).state; // x = 55.95 (at destination inside room)
    expect(hasArrivedAtDestination(terrace, person)).toBe(true);

    const wallBlocked = tryMoveWalkable(
      DEMO_BUILDING,
      'floor-2',
      { x: 53.0, y: 24.0 },
      1.0,
      0
    );
    expect(wallBlocked.moved).toBe(false);
    expect(wallBlocked.position.x).toBeLessThan(53.5);
  });
});
