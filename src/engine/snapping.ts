import type {
  Building,
  Connector,
  ElevatorTransitionInfo,
  Floor,
  LocationEstimate,
  LocationSourceKind,
  Point2D,
  RoomPOI,
  Route,
  StairTransitionInfo,
  WallSegment,
} from '../types/navigation';
import {
  distance2D,
  getFloorById,
  getRoomDestinationPoint,
  isPointInBounds,
  isPointInPolygon,
  isPointInsidePolygonStrict,
  projectPointToSegment,
} from './coordinates';

export const DEFAULT_MAX_SNAP_METERS = 4.5;
export const UNCERTAIN_RADIUS_THRESHOLD_METERS = 6.0;
export const UNCERTAIN_CONFIDENCE_THRESHOLD = 0.45;
export const ARRIVAL_TOLERANCE_METERS = 1.1;

/**
 * Snaps an incoming (rawX, rawY, floorId) position estimate to the nearest valid
 * walkable graph edge on the same floor, subject to maxSnapDistanceMeters.
 */
export function snapLocationToGraph(
  building: Building,
  params: {
    rawX: number;
    rawY: number;
    floorId: string;
    headingRad?: number;
    confidence?: number;
    uncertaintyMeters?: number;
    source: LocationSourceKind;
    sourceLabel: string;
    maxSnapDistanceMeters?: number;
    timestampMs?: number;
  }
): LocationEstimate {
  const maxSnap = params.maxSnapDistanceMeters ?? DEFAULT_MAX_SNAP_METERS;
  const confidence = params.confidence ?? 0.95;
  const uncertaintyMeters = params.uncertaintyMeters ?? 1.0;
  const floorExists = building.floors.some((f) => f.id === params.floorId);
  const inBounds = isPointInBounds({ x: params.rawX, y: params.rawY }, building.bounds, 1.5);

  const nodeMap = new Map(building.nodes.map((n) => [n.id, n]));

  let bestDistance = Infinity;
  let bestPoint = { x: params.rawX, y: params.rawY };
  let bestEdgeId: string | undefined;
  let bestNodeId: string | undefined;
  let inferredHeading = params.headingRad ?? Math.PI / 2;

  if (floorExists) {
    for (const edge of building.edges) {
      if (edge.floorId !== params.floorId) continue;
      const a = nodeMap.get(edge.from);
      const b = nodeMap.get(edge.to);
      if (!a || !b) continue;

      const proj = projectPointToSegment({ x: params.rawX, y: params.rawY }, a, b);
      if (proj.distance < bestDistance) {
        bestDistance = proj.distance;
        bestPoint = proj.closest;
        bestEdgeId = edge.id;
        bestNodeId = proj.t < 0.5 ? a.id : b.id;
        if (params.headingRad === undefined) {
          inferredHeading = Math.atan2(b.y - a.y, b.x - a.x);
        }
      }
    }

    // Fallback to nearest node on that floor if no edge matched
    if (!bestEdgeId) {
      for (const node of building.nodes) {
        if (node.floorId !== params.floorId) continue;
        const d = distance2D({ x: params.rawX, y: params.rawY }, node);
        if (d < bestDistance) {
          bestDistance = d;
          bestPoint = { x: node.x, y: node.y };
          bestNodeId = node.id;
        }
      }
    }
  }

  let isUncertain = false;
  let uncertaintyReason: string | undefined;

  if (!floorExists) {
    isUncertain = true;
    uncertaintyReason = 'Floor could not be matched to the mapped building.';
  } else if (!inBounds) {
    isUncertain = true;
    uncertaintyReason = 'Position estimate falls outside the mapped building footprint.';
  } else if (bestDistance > maxSnap) {
    isUncertain = true;
    uncertaintyReason = `Estimate is ${bestDistance.toFixed(1)} m from the nearest walkable corridor (max snap ${maxSnap} m).`;
  } else if (uncertaintyMeters > UNCERTAIN_RADIUS_THRESHOLD_METERS) {
    isUncertain = true;
    uncertaintyReason = `High horizontal uncertainty (±${Math.round(uncertaintyMeters)} m).`;
  } else if (confidence < UNCERTAIN_CONFIDENCE_THRESHOLD) {
    isUncertain = true;
    uncertaintyReason = 'Low positioning confidence.';
  }

  return {
    rawX: params.rawX,
    rawY: params.rawY,
    floorId: params.floorId,
    snappedX: bestDistance <= maxSnap ? bestPoint.x : params.rawX,
    snappedY: bestDistance <= maxSnap ? bestPoint.y : params.rawY,
    snappedNodeId: bestDistance <= maxSnap ? bestNodeId : undefined,
    snappedEdgeId: bestDistance <= maxSnap ? bestEdgeId : undefined,
    snapDistanceMeters: Number((Number.isFinite(bestDistance) ? bestDistance : 999).toFixed(2)),
    headingRad: inferredHeading,
    confidence,
    uncertaintyMeters,
    isUncertain,
    uncertaintyReason,
    source: params.source,
    sourceLabel: params.sourceLabel,
    timestampMs: params.timestampMs ?? Date.now(),
  };
}

export interface RouteProgressSnapshot {
  progressMeters: number;
  remainingHorizontalMeters: number;
  remainingVerticalMeters: number;
  remainingTotalMeters: number;
  remainingSeconds: number;
  activeStepIndex: number;
  completedFraction: number;
  onRoute: boolean;
}

/**
 * Tracks progress along the active route using the user's snapped floor & position,
 * biasing toward `previousProgressMeters` so parallel corridors do not jump progress.
 */
export function computeRouteProgress(
  building: Building,
  route: Route,
  estimate: LocationEstimate,
  previousProgressMeters?: number
): RouteProgressSnapshot {
  if (route.edgeIds.length === 0 || route.totalMeters <= 0) {
    return {
      progressMeters: 0,
      remainingHorizontalMeters: 0,
      remainingVerticalMeters: 0,
      remainingTotalMeters: 0,
      remainingSeconds: 0,
      activeStepIndex: Math.max(0, route.steps.length - 1),
      completedFraction: 1,
      onRoute: true,
    };
  }

  const nodeMap = new Map(building.nodes.map((n) => [n.id, n]));
  const edgeMap = new Map(building.edges.map((e) => [e.id, e]));

  // If user is mid-elevator ride, track progress along the matching elevator edge
  if (estimate.elevatorTransition) {
    const et = estimate.elevatorTransition;
    let cumMeters = 0;
    let cumSeconds = 0;
    for (let i = 0; i < route.edgeIds.length; i++) {
      const edge = edgeMap.get(route.edgeIds[i])!;
      if (edge.connectorId === et.connectorId) {
        const fromNode = nodeMap.get(route.nodeIds[i])!;
        const toNode = nodeMap.get(route.nodeIds[i + 1])!;
        if (fromNode.floorId === et.fromFloorId && toNode.floorId === et.toFloorId) {
          const t = Math.max(0, Math.min(1, et.progress));
          const progressMeters = cumMeters + edge.lengthMeters * t;
          const elapsedSeconds = cumSeconds + edge.estimatedSeconds * t;
          return buildSnapshotFromProgress(route, edgeMap, progressMeters, elapsedSeconds, true);
        }
      }
      cumMeters += edge.lengthMeters;
      cumSeconds += edge.estimatedSeconds;
    }
  }

  // If user is mid-stair climb/descent, track progress along the matching stair edge
  if (estimate.stairTransition) {
    const st = estimate.stairTransition;
    const spanZ = Math.max(0.01, Math.abs(st.zHigh - st.zLow));
    const fromElev = building.floors.find((f) => f.id === st.fromFloorId)?.elevationMeters;
    const startZ = fromElev ?? st.zLow;
    const localProgress = Math.max(0, Math.min(1, Math.abs(st.elevationMeters - startZ) / spanZ));

    let cumMeters = 0;
    let cumSeconds = 0;
    for (let i = 0; i < route.edgeIds.length; i++) {
      const edge = edgeMap.get(route.edgeIds[i])!;
      if (edge.connectorId === st.connectorId) {
        const fromNode = nodeMap.get(route.nodeIds[i])!;
        const toNode = nodeMap.get(route.nodeIds[i + 1])!;
        if (fromNode.floorId === st.fromFloorId && toNode.floorId === st.toFloorId) {
          const progressMeters = cumMeters + edge.lengthMeters * localProgress;
          const elapsedSeconds = cumSeconds + edge.estimatedSeconds * localProgress;
          return buildSnapshotFromProgress(route, edgeMap, progressMeters, elapsedSeconds, true);
        }
      }
      cumMeters += edge.lengthMeters;
      cumSeconds += edge.estimatedSeconds;
    }
  }

  // If user is mid-transition inside a vertical connector, locate that exact edge
  if (estimate.activeTransition) {
    let cumMeters = 0;
    let cumSeconds = 0;
    for (let i = 0; i < route.edgeIds.length; i++) {
      const edge = edgeMap.get(route.edgeIds[i])!;
      if (
        edge.connectorId === estimate.activeTransition.connectorId &&
        (route.nodeIds[i] !== route.nodeIds[i + 1])
      ) {
        const fromNode = nodeMap.get(route.nodeIds[i])!;
        const toNode = nodeMap.get(route.nodeIds[i + 1])!;
        if (
          fromNode.floorId === estimate.activeTransition.fromFloorId &&
          toNode.floorId === estimate.activeTransition.toFloorId
        ) {
          const t = Math.max(0, Math.min(1, estimate.activeTransition.progress));
          const progressMeters = cumMeters + edge.lengthMeters * t;
          const elapsedSeconds = cumSeconds + edge.estimatedSeconds * t;
          return buildSnapshotFromProgress(route, edgeMap, progressMeters, elapsedSeconds, true);
        }
      }
      cumMeters += edge.lengthMeters;
      cumSeconds += edge.estimatedSeconds;
    }
  }

  let bestScore = Infinity;
  let bestProgressMeters = previousProgressMeters ?? 0;
  let bestElapsedSeconds = 0;
  let bestSnapDist = Infinity;

  let cumMeters = 0;
  let cumSeconds = 0;

  for (let i = 0; i < route.edgeIds.length; i++) {
    const edge = edgeMap.get(route.edgeIds[i])!;
    const a = nodeMap.get(route.nodeIds[i])!;
    const b = nodeMap.get(route.nodeIds[i + 1])!;

    if (a.floorId === estimate.floorId && b.floorId === estimate.floorId) {
      const proj = projectPointToSegment(
        { x: estimate.snappedX, y: estimate.snappedY },
        a,
        b
      );
      const candMeters = cumMeters + edge.lengthMeters * proj.t;
      const candSeconds = cumSeconds + edge.estimatedSeconds * proj.t;

      // Penalize large discontinuous jumps along the route when previousProgressMeters is known
      const continuityPenalty =
        previousProgressMeters !== undefined
          ? Math.abs(candMeters - previousProgressMeters) * 0.25
          : 0;
      const score = proj.distance + continuityPenalty;

      if (score < bestScore) {
        bestScore = score;
        bestSnapDist = proj.distance;
        bestProgressMeters = candMeters;
        bestElapsedSeconds = candSeconds;
      }
    }

    cumMeters += edge.lengthMeters;
    cumSeconds += edge.estimatedSeconds;
  }

  const onRoute = bestSnapDist <= DEFAULT_MAX_SNAP_METERS;
  return buildSnapshotFromProgress(
    route,
    edgeMap,
    bestProgressMeters,
    bestElapsedSeconds,
    onRoute
  );
}

function buildSnapshotFromProgress(
  route: Route,
  edgeMap: Map<string, { horizontalMeters: number; verticalMeters: number; lengthMeters: number; estimatedSeconds: number }>,
  progressMeters: number,
  elapsedSeconds: number,
  onRoute: boolean
): RouteProgressSnapshot {
  const clampedProgress = Math.max(0, Math.min(route.totalMeters, progressMeters));

  // Compute remaining horizontal & vertical breakdown accurately from current progress
  let cum = 0;
  let remHoriz = 0;
  let remVert = 0;
  for (const eid of route.edgeIds) {
    const edge = edgeMap.get(eid)!;
    const edgeEnd = cum + edge.lengthMeters;
    if (edgeEnd <= clampedProgress) {
      // Completed
    } else if (cum >= clampedProgress) {
      remHoriz += edge.horizontalMeters;
      remVert += edge.verticalMeters;
    } else {
      const remainingFrac = 1 - (clampedProgress - cum) / Math.max(1e-6, edge.lengthMeters);
      remHoriz += edge.horizontalMeters * remainingFrac;
      remVert += edge.verticalMeters * remainingFrac;
    }
    cum = edgeEnd;
  }

  let activeStepIndex = route.steps.length - 1;
  for (let s = 0; s < route.steps.length; s++) {
    const step = route.steps[s];
    if (clampedProgress <= step.endRouteMeters + 0.05) {
      activeStepIndex = s;
      break;
    }
  }

  return {
    progressMeters: Number(clampedProgress.toFixed(1)),
    remainingHorizontalMeters: Number(remHoriz.toFixed(1)),
    remainingVerticalMeters: Number(remVert.toFixed(1)),
    remainingTotalMeters: Number((remHoriz + remVert).toFixed(1)),
    remainingSeconds: Math.max(0, Math.round(route.estimatedSeconds - elapsedSeconds)),
    activeStepIndex,
    completedFraction: route.totalMeters > 0 ? clampedProgress / route.totalMeters : 1,
    onRoute,
  };
}

function getSolidWallSpans(wall: WallSegment): Array<{ a: Point2D; b: Point2D }> {
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.05) return [];

  const ux = dx / len;
  const uy = dy / len;
  const openings = [...(wall.openings ?? [])].sort((a, b) => a.offsetMeters - b.offsetMeters);
  const spans: Array<{ a: Point2D; b: Point2D }> = [];
  let cursor = 0;

  for (const op of openings) {
    const startGap = Math.max(0, op.offsetMeters);
    const endGap = Math.min(len, op.offsetMeters + op.widthMeters);
    if (startGap - cursor > 0.05) {
      spans.push({
        a: { x: wall.start.x + ux * cursor, y: wall.start.y + uy * cursor },
        b: { x: wall.start.x + ux * startGap, y: wall.start.y + uy * startGap },
      });
    }
    cursor = Math.max(cursor, endGap);
  }
  if (len - cursor > 0.05) {
    spans.push({
      a: { x: wall.start.x + ux * cursor, y: wall.start.y + uy * cursor },
      b: { x: wall.end.x, y: wall.end.y },
    });
  }
  return spans;
}

function ccw(A: Point2D, B: Point2D, C: Point2D): number {
  return (C.y - A.y) * (B.x - A.x) - (B.y - A.y) * (C.x - A.x);
}

function segmentsIntersect(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): boolean {
  const d1 = ccw(a1, b1, b2);
  const d2 = ccw(a2, b1, b2);
  const d3 = ccw(a1, a2, b1);
  const d4 = ccw(a1, a2, b2);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function crossesSolidWall(floor: Floor, from: Point2D, to: Point2D, clearance = 0.22): boolean {
  for (const wall of floor.geometry.walls) {
    const spans = getSolidWallSpans(wall);
    for (const span of spans) {
      if (segmentsIntersect(from, to, span.a, span.b)) return true;
      const proj = projectPointToSegment(to, span.a, span.b);
      if (proj.distance < clearance) {
        const prevProj = projectPointToSegment(from, span.a, span.b);
        if (proj.distance <= prevProj.distance) return true;
      }
    }
  }
  return false;
}

/**
 * Checks whether (x, y) is a valid walkable position on `floorId`
 * (inside a corridor, doorway threshold, connector footprint, or room interior,
 * and outside obstacles and building exterior walls).
 */
export function isWalkablePoint(
  building: Building,
  floorId: string,
  point: Point2D,
  allowRoomInteriors = true
): boolean {
  const floor = getFloorById(building.floors, floorId);
  if (!floor) return false;
  if (!isPointInBounds(point, floor.geometry.bounds, -0.22)) return false;

  for (const obs of floor.geometry.obstacles) {
    if (isPointInPolygon(point, obs.polygon)) return false;
  }

  for (const walk of floor.geometry.walkableAreas) {
    if (isPointInPolygon(point, walk.polygon)) return true;
  }

  for (const conn of building.connectors) {
    if (
      conn.type === 'elevator' &&
      conn.landings.some((l) => l.floorId === floorId) &&
      isPointInPolygon(point, conn.footprint)
    ) {
      return true;
    }
  }

  if (allowRoomInteriors) {
    for (const room of building.rooms) {
      if (room.floorId === floorId && isPointInPolygon(point, room.polygon)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Attempts to move the person from `from` by `(dx, dy)` on `floorId`,
 * respecting walkable corridors, room doors, obstacles, and solid walls.
 * Slides along X or Y if a diagonal step touches a wall.
 */
export function tryMoveWalkable(
  building: Building,
  floorId: string,
  from: Point2D,
  dx: number,
  dy: number
): { position: Point2D; moved: boolean; blockedByWall: boolean } {
  const floor = getFloorById(building.floors, floorId);
  if (!floor) return { position: from, moved: false, blockedByWall: true };

  // Sub-step large deltas so fast steps cannot tunnel through thin walls
  const totalDist = Math.hypot(dx, dy);
  const steps = Math.max(1, Math.ceil(totalDist / 0.35));
  const stepDx = dx / steps;
  const stepDy = dy / steps;

  let current = { x: from.x, y: from.y };
  let movedAny = false;
  let hitWall = false;

  for (let s = 0; s < steps; s++) {
    const candidate = { x: current.x + stepDx, y: current.y + stepDy };
    const canFull =
      !crossesSolidWall(floor, current, candidate) &&
      isWalkablePoint(building, floorId, candidate, true);

    if (canFull) {
      current = candidate;
      movedAny = true;
      continue;
    }

    hitWall = true;
    // Try sliding along X or Y independently
    const candX = { x: current.x + stepDx, y: current.y };
    const candY = { x: current.x, y: current.y + stepDy };

    if (
      Math.abs(stepDx) > 1e-4 &&
      !crossesSolidWall(floor, current, candX) &&
      isWalkablePoint(building, floorId, candX, true)
    ) {
      current = candX;
      movedAny = true;
    } else if (
      Math.abs(stepDy) > 1e-4 &&
      !crossesSolidWall(floor, current, candY) &&
      isWalkablePoint(building, floorId, candY, true)
    ) {
      current = candY;
      movedAny = true;
    } else {
      break;
    }
  }

  return {
    position: {
      x: Number(current.x.toFixed(3)),
      y: Number(current.y.toFixed(3)),
    },
    moved: movedAny,
    blockedByWall: hitWall && !movedAny,
  };
}

export interface NearbyConnectorInfo {
  connector: Connector;
  upFloorId?: string;
  downFloorId?: string;
  landingPoint: Point2D;
}

/**
 * Returns the elevator connector if the person is near its landing or inside its cab.
 * Strictly ignores staircases.
 */
export function findNearbyElevator(
  building: Building,
  floorId: string,
  pos: Point2D,
  maxRadiusMeters = 2.6
): NearbyConnectorInfo | null {
  const sortedFloors = [...building.floors].sort((a, b) => a.levelOrder - b.levelOrder);
  const currentIdx = sortedFloors.findIndex((f) => f.id === floorId);
  if (currentIdx === -1) return null;

  for (const conn of building.connectors) {
    if (conn.type !== 'elevator' || !conn.available) continue;
    const landing = conn.landings.find((l) => l.floorId === floorId);
    if (!landing) continue;

    const nearLanding = distance2D(pos, landing.point) <= maxRadiusMeters;
    const insideFootprint = isPointInPolygon(pos, conn.footprint);
    if (!nearLanding && !insideFootprint) continue;

    const upFloor = sortedFloors
      .slice(currentIdx + 1)
      .find((f) => conn.landings.some((l) => l.floorId === f.id));
    const downFloor = [...sortedFloors.slice(0, currentIdx)]
      .reverse()
      .find((f) => conn.landings.some((l) => l.floorId === f.id));

    return {
      connector: conn,
      upFloorId: upFloor?.id,
      downFloorId: downFloor?.id,
      landingPoint: landing.point,
    };
  }
  return null;
}

export interface StairLayout {
  connectorId: string;
  connectorName: string;
  minX: number;
  maxX: number;
  entryY: number;
  turnY: number;
  backY: number;
  midX: number;
  lane1MinX: number;
  lane1MaxX: number;
  lane2MinX: number;
  lane2MaxX: number;
  lane1CenterX: number;
  lane2CenterX: number;
  flightRunMeters: number;
}

/**
 * Computes canonical U-shaped / zigzag two-flight stair geometry aligned to the
 * 3.0 m corridor width so exiting either flight always lands cleanly inside
 * the walkable corridor.
 */
export function getStairLayout(connector: Connector): StairLayout {
  const xs = connector.footprint.map((p) => p.x);
  const ys = connector.footprint.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  const midX = (minX + maxX) / 2;
  const turnY = maxY - 1.8;
  const dividerHalf = 0.12;

  return {
    connectorId: connector.id,
    connectorName: connector.name,
    minX,
    maxX,
    entryY: minY,
    turnY,
    backY: maxY,
    midX,
    lane1MinX: minX + 0.18,
    lane1MaxX: midX - dividerHalf,
    lane2MinX: midX + dividerHalf,
    lane2MaxX: maxX - 0.18,
    lane1CenterX: (minX + 0.18 + (midX - dividerHalf)) / 2,
    lane2CenterX: (midX + dividerHalf + (maxX - 0.18)) / 2,
    flightRunMeters: Math.max(0.5, turnY - minY),
  };
}

function computeStairElevation(
  layout: StairLayout,
  x: number,
  y: number,
  zLow: number,
  zHigh: number
): number {
  const zMid = (zLow + zHigh) / 2;
  if (y >= layout.turnY) {
    return Number(zMid.toFixed(3));
  }
  const t = Math.max(0, Math.min(1, (y - layout.entryY) / layout.flightRunMeters));
  if (x <= layout.midX) {
    // Flight 1 (West lane): rises from zLow at entryY to zMid at turnY
    return Number((zLow + t * (zMid - zLow)).toFixed(3));
  }
  // Flight 2 (East lane): rises from zMid at turnY to zHigh at entryY
  return Number((zHigh - t * (zHigh - zMid)).toFixed(3));
}

export interface WalkablePersonState {
  x: number;
  y: number;
  z: number;
  floorId: string;
  headingRad: number;
  stairTransition?: StairTransitionInfo;
  elevatorTransition?: ElevatorTransitionInfo;
}

/**
 * Moves a person by (dx, dy) across flat floor corridors/rooms AND up/down
 * two-flight U-shaped staircases, interpolating physical elevation z continuously.
 */
export function stepPersonWithStairs(
  building: Building,
  person: WalkablePersonState,
  dx: number,
  dy: number
): { state: WalkablePersonState; moved: boolean; blockedByWall: boolean; notice?: string } {
  if (person.elevatorTransition) {
    return { state: person, moved: false, blockedByWall: false };
  }

  const sortedFloors = [...building.floors].sort((a, b) => a.elevationMeters - b.elevationMeters);

  // Case A: Currently climbing or descending inside a U-shaped staircase
  if (person.stairTransition) {
    const st = person.stairTransition;
    const conn = building.connectors.find((c) => c.id === st.connectorId);
    if (!conn) {
      return { state: person, moved: false, blockedByWall: true };
    }
    const layout = getStairLayout(conn);

    const totalDist = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.ceil(totalDist / 0.25));
    const sdx = dx / steps;
    const sdy = dy / steps;

    let cx = person.x;
    let cy = person.y;
    let movedAny = false;
    let blocked = false;

    for (let i = 0; i < steps; i++) {
      let nx = Math.max(layout.lane1MinX, Math.min(layout.lane2MaxX, cx + sdx));
      let ny = Math.min(layout.backY - 0.2, cy + sdy);

      // Entering or walking along flights below turnY: keep cleanly in left or right lane around divider
      if (ny < layout.turnY) {
        if (cy >= layout.turnY) {
          // Stepping from intermediate landing down/up onto Flight 1 or Flight 2
          if (nx >= layout.midX - 0.05) {
            nx = Math.max(layout.lane2MinX, nx);
          } else {
            nx = Math.min(layout.lane1MaxX, nx);
          }
        } else if (cx <= layout.midX && nx > layout.lane1MaxX) {
          nx = layout.lane1MaxX;
          blocked = true;
        } else if (cx > layout.midX && nx < layout.lane2MinX) {
          nx = layout.lane2MinX;
          blocked = true;
        }
      }

      // Check if person exited back onto a floor landing (y <= entryY)
      if (ny <= layout.entryY) {
        const landedOnUpper = cx > layout.midX;
        const targetElev = landedOnUpper ? st.zHigh : st.zLow;
        const targetFloor =
          sortedFloors.find((f) => Math.abs(f.elevationMeters - targetElev) < 0.05) ??
          getFloorById(building.floors, landedOnUpper ? st.toFloorId : st.fromFloorId)!;

        const exitX = landedOnUpper
          ? Math.max(layout.lane2MinX, Math.min(layout.lane2MaxX, nx))
          : Math.max(layout.lane1MinX, Math.min(layout.lane1MaxX, nx));
        const exitPos = {
          x: Number(exitX.toFixed(3)),
          y: Number((layout.entryY - 0.2).toFixed(3)),
        };
        const heading = Math.atan2(exitPos.y - person.y, exitPos.x - person.x);
        return {
          state: {
            x: exitPos.x,
            y: exitPos.y,
            z: targetFloor.elevationMeters,
            floorId: targetFloor.id,
            headingRad: Math.hypot(exitPos.x - person.x, exitPos.y - person.y) > 1e-4 ? heading : -Math.PI / 2,
            stairTransition: undefined,
          },
          moved: true,
          blockedByWall: false,
        };
      }

      if (Math.abs(nx - cx) > 1e-5 || Math.abs(ny - cy) > 1e-5) {
        cx = nx;
        cy = ny;
        movedAny = true;
      } else {
        blocked = true;
      }
    }

    const nextZ = computeStairElevation(layout, cx, cy, st.zLow, st.zHigh);
    const heading =
      movedAny && Math.hypot(cx - person.x, cy - person.y) > 1e-4
        ? Math.atan2(cy - person.y, cx - person.x)
        : person.headingRad;

    return {
      state: {
        ...person,
        x: Number(cx.toFixed(3)),
        y: Number(cy.toFixed(3)),
        z: nextZ,
        headingRad: heading,
        stairTransition: {
          ...st,
          elevationMeters: nextZ,
        },
      },
      moved: movedAny,
      blockedByWall: blocked && !movedAny,
    };
  }

  // Case B: Currently standing on a floor -> check if stepping North into a staircase
  const currentFloor = getFloorById(building.floors, person.floorId);
  const currentIdx = sortedFloors.findIndex((f) => f.id === person.floorId);
  if (currentFloor && currentIdx !== -1) {
    const targetX = person.x + dx;
    const targetY = person.y + dy;

    for (const conn of building.connectors) {
      if (conn.type !== 'stairs' || !conn.available) continue;
      if (!conn.landings.some((l) => l.floorId === person.floorId)) continue;

      const layout = getStairLayout(conn);
      const nearStairX = targetX >= layout.minX - 0.1 && targetX <= layout.maxX + 0.1;
      const crossingIntoStair = person.y <= layout.entryY + 0.08 && targetY >= layout.entryY;

      if (nearStairX && crossingIntoStair) {
        const upFloor = sortedFloors
          .slice(currentIdx + 1)
          .find((f) => conn.landings.some((l) => l.floorId === f.id));
        const downFloor = [...sortedFloors.slice(0, currentIdx)]
          .reverse()
          .find((f) => conn.landings.some((l) => l.floorId === f.id));

        // On single-direction floors (Ground = UP only, Top Floor = DOWN only), guide cleanly into the active lane.
        // On middle floors (both UP and DOWN), left lane = UP, right lane = DOWN.
        let useUpper = targetX <= layout.midX;
        if (upFloor && !downFloor) {
          useUpper = true;
        } else if (!upFloor && downFloor) {
          useUpper = false;
        }

        if (useUpper && upFloor) {
          const entryX = Math.max(layout.lane1MinX, Math.min(layout.lane1MaxX, targetX));
          const entryY = Math.min(layout.turnY - 0.1, Math.max(layout.entryY + 0.18, targetY));
          const zLow = currentFloor.elevationMeters;
          const zHigh = upFloor.elevationMeters;
          const zMid = (zLow + zHigh) / 2;
          const z = computeStairElevation(layout, entryX, entryY, zLow, zHigh);
          return {
            state: {
              x: Number(entryX.toFixed(3)),
              y: Number(entryY.toFixed(3)),
              z,
              floorId: currentFloor.id,
              headingRad: Math.atan2(entryY - person.y, entryX - person.x),
              stairTransition: {
                connectorId: conn.id,
                connectorName: conn.name,
                fromFloorId: currentFloor.id,
                toFloorId: upFloor.id,
                zLow,
                zMid,
                zHigh,
                elevationMeters: z,
              },
            },
            moved: true,
            blockedByWall: false,
          };
        }

        if (!useUpper && downFloor) {
          const entryX = Math.max(layout.lane2MinX, Math.min(layout.lane2MaxX, targetX));
          const entryY = Math.min(layout.turnY - 0.1, Math.max(layout.entryY + 0.18, targetY));
          const zLow = downFloor.elevationMeters;
          const zHigh = currentFloor.elevationMeters;
          const zMid = (zLow + zHigh) / 2;
          const z = computeStairElevation(layout, entryX, entryY, zLow, zHigh);
          return {
            state: {
              x: Number(entryX.toFixed(3)),
              y: Number(entryY.toFixed(3)),
              z,
              floorId: currentFloor.id,
              headingRad: Math.atan2(entryY - person.y, entryX - person.x),
              stairTransition: {
                connectorId: conn.id,
                connectorName: conn.name,
                fromFloorId: currentFloor.id,
                toFloorId: downFloor.id,
                zLow,
                zMid,
                zHigh,
                elevationMeters: z,
              },
            },
            moved: true,
            blockedByWall: false,
          };
        }
      }
    }
  }

  // Case C: Normal flat corridor/room movement
  const flatRes = tryMoveWalkable(building, person.floorId, { x: person.x, y: person.y }, dx, dy);
  if (!flatRes.moved) {
    return { state: person, moved: false, blockedByWall: flatRes.blockedByWall };
  }

  const elev = currentFloor?.elevationMeters ?? person.z;
  return {
    state: {
      ...person,
      x: flatRes.position.x,
      y: flatRes.position.y,
      z: elev,
      headingRad: Math.atan2(flatRes.position.y - person.y, flatRes.position.x - person.x),
    },
    moved: true,
    blockedByWall: false,
  };
}

/**
 * Determines whether the person has physically arrived at the destination point
 * inside the selected room/POI. Standing outside an enclosed room's outer wall
 * or at its doorway never counts as arrival.
 */
export function hasArrivedAtDestination(
  destinationRoom: RoomPOI,
  person: Pick<
    WalkablePersonState,
    'x' | 'y' | 'floorId' | 'stairTransition' | 'elevatorTransition'
  >,
  toleranceMeters = ARRIVAL_TOLERANCE_METERS
): boolean {
  if (person.stairTransition || person.elevatorTransition) return false;
  if (person.floorId !== destinationRoom.floorId) return false;

  const destPt = getRoomDestinationPoint(destinationRoom);
  if (destinationRoom.destinationPoint) {
    if (!isPointInsidePolygonStrict(person, destinationRoom.polygon, 0.15)) {
      return false;
    }
  } else if (destinationRoom.category !== 'landmark' && !isPointInPolygon(person, destinationRoom.polygon)) {
    return false;
  }

  return distance2D(person, destPt) <= toleranceMeters;
}
