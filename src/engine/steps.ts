import type {
  Building,
  FloorSegmentSummary,
  GraphEdge,
  GraphNode,
  RoomPOI,
  RouteStep,
  StepAction,
} from '../types/navigation';

function roundDistance(meters: number): number {
  if (meters < 1) return Math.round(meters * 10) / 10;
  return Math.round(meters);
}

function getTurnAction(
  prevVec: { dx: number; dy: number },
  nextVec: { dx: number; dy: number }
): StepAction {
  const len1 = Math.hypot(prevVec.dx, prevVec.dy);
  const len2 = Math.hypot(nextVec.dx, nextVec.dy);
  if (len1 < 1e-6 || len2 < 1e-6) return 'straight';

  const ux1 = prevVec.dx / len1;
  const uy1 = prevVec.dy / len1;
  const ux2 = nextVec.dx / len2;
  const uy2 = nextVec.dy / len2;

  const dot = Math.max(-1, Math.min(1, ux1 * ux2 + uy1 * uy2));
  const angleDeg = (Math.acos(dot) * 180) / Math.PI;
  // Cross product in canonical (x=East, y=North) frame: >0 = CCW = left turn, <0 = CW = right turn
  const cross = ux1 * uy2 - uy1 * ux2;

  if (angleDeg < 26) return 'straight';
  if (angleDeg < 55) return cross >= 0 ? 'slight-left' : 'slight-right';
  return cross >= 0 ? 'turn-left' : 'turn-right';
}

function formatTurnPhrase(action: StepAction, distMeters: number, landmark?: string): string {
  const d = roundDistance(distMeters);
  const distText = d >= 1 ? `${d} m` : `${d.toFixed(1)} m`;
  const targetSuffix = landmark ? ` toward ${landmark}` : '';

  switch (action) {
    case 'start':
      return `Head straight ${distText}${targetSuffix}`;
    case 'straight':
      return `Walk straight ${distText}${targetSuffix}`;
    case 'slight-left':
      return `Bear left and walk ${distText}${targetSuffix}`;
    case 'slight-right':
      return `Bear right and walk ${distText}${targetSuffix}`;
    case 'turn-left':
      return `Turn left and walk ${distText}${targetSuffix}`;
    case 'turn-right':
      return `Turn right and walk ${distText}${targetSuffix}`;
    default:
      return `Walk ${distText}${targetSuffix}`;
  }
}

export function buildRouteStepsAndSummaries(
  building: Building,
  nodeIds: string[],
  edgeIds: string[],
  destinationRoom?: RoomPOI
): { steps: RouteStep[]; floorSummaries: FloorSegmentSummary[] } {
  const nodeMap = new Map(building.nodes.map((n) => [n.id, n]));
  const edgeMap = new Map(building.edges.map((e) => [e.id, e]));
  const floorMap = new Map(building.floors.map((f) => [f.id, f]));
  const connectorMap = new Map(building.connectors.map((c) => [c.id, c]));

  const steps: RouteStep[] = [];
  const floorSummaries: FloorSegmentSummary[] = [];

  if (nodeIds.length === 0) {
    return { steps, floorSummaries };
  }

  // Handle trivial same-node route
  if (edgeIds.length === 0) {
    const node = nodeMap.get(nodeIds[0])!;
    const floor = floorMap.get(node.floorId)!;
    const destName = destinationRoom?.name ?? node.label ?? 'Destination';
    steps.push({
      id: 'step-0',
      index: 0,
      floorId: floor.id,
      floorName: floor.name,
      action: 'arrive',
      instruction: `You are already at ${destName}.`,
      distanceMeters: 0,
      verticalMeters: 0,
      estimatedSeconds: 0,
      nodeIds: [node.id],
      edgeIds: [],
      startRouteMeters: 0,
      endRouteMeters: 0,
    });
    floorSummaries.push({
      floorId: floor.id,
      floorName: floor.name,
      shortLabel: floor.shortLabel,
      elevationMeters: floor.elevationMeters,
      distanceMeters: 0,
      estimatedSeconds: 0,
      nodeIds: [node.id],
    });
    return { steps, floorSummaries };
  }

  // Group edges into flat segments vs vertical connector edges
  let cumulativeMeters = 0;
  let prevHorizontalVec: { dx: number; dy: number } | null = null;
  let isFirstStep = true;

  // Track floor summaries sequentially
  const startFloor = floorMap.get(nodeMap.get(nodeIds[0])!.floorId)!;
  let currentSummary: FloorSegmentSummary = {
    floorId: startFloor.id,
    floorName: startFloor.name,
    shortLabel: startFloor.shortLabel,
    elevationMeters: startFloor.elevationMeters,
    distanceMeters: 0,
    estimatedSeconds: 0,
    nodeIds: [nodeIds[0]],
  };

  let i = 0;
  while (i < edgeIds.length) {
    const edge = edgeMap.get(edgeIds[i])!;
    const fromNode = nodeMap.get(nodeIds[i])!;
    const toNode = nodeMap.get(nodeIds[i + 1])!;
    const fromFloor = floorMap.get(fromNode.floorId)!;
    const toFloor = floorMap.get(toNode.floorId)!;

    // Vertical connector transition
    if (fromNode.floorId !== toNode.floorId) {
      const connector = edge.connectorId ? connectorMap.get(edge.connectorId) : undefined;
      const goingUp = toFloor.elevationMeters > fromFloor.elevationMeters;
      const action: StepAction =
        edge.kind === 'elevator'
          ? goingUp
            ? 'elevator-up'
            : 'elevator-down'
          : goingUp
            ? 'stairs-up'
            : 'stairs-down';

      const elevDelta = toFloor.elevationMeters - fromFloor.elevationMeters;
      const signStr = elevDelta >= 0 ? `+${elevDelta}` : `${elevDelta}`;
      const connName = connector?.name ?? (edge.kind === 'elevator' ? 'Elevator' : 'Stairs');
      const verb = edge.kind === 'elevator' ? 'Take' : goingUp ? 'Walk up' : 'Walk down';

      const startMeters = cumulativeMeters;
      cumulativeMeters += edge.lengthMeters;

      steps.push({
        id: `step-${steps.length}`,
        index: steps.length,
        floorId: fromFloor.id,
        floorName: fromFloor.name,
        targetFloorId: toFloor.id,
        targetFloorName: toFloor.name,
        action,
        instruction: `${verb} ${connName} ${goingUp ? 'up' : 'down'} to ${toFloor.name}`,
        detail: `${signStr} m elevation · ~${Math.round(edge.estimatedSeconds)} s`,
        distanceMeters: edge.horizontalMeters,
        verticalMeters: edge.verticalMeters,
        estimatedSeconds: edge.estimatedSeconds,
        nodeIds: [fromNode.id, toNode.id],
        edgeIds: [edge.id],
        startRouteMeters: startMeters,
        endRouteMeters: cumulativeMeters,
        connectorId: connector?.id,
      });

      currentSummary.outgoingTransition = {
        connectorId: connector?.id ?? edge.connectorId ?? 'connector',
        connectorName: connName,
        connectorType: connector?.type ?? (edge.kind === 'elevator' ? 'elevator' : 'stairs'),
        toFloorId: toFloor.id,
        toFloorName: toFloor.name,
        verticalDeltaMeters: elevDelta,
        accessible: edge.accessible,
      };
      floorSummaries.push(currentSummary);

      currentSummary = {
        floorId: toFloor.id,
        floorName: toFloor.name,
        shortLabel: toFloor.shortLabel,
        elevationMeters: toFloor.elevationMeters,
        distanceMeters: 0,
        estimatedSeconds: 0,
        nodeIds: [toNode.id],
      };

      // Reset horizontal reference vector after exiting an elevator/stair landing
      prevHorizontalVec = null;
      i += 1;
      continue;
    }

    // Horizontal segment on the same floor: merge consecutive nearly-collinear edges
    const segStartNode: GraphNode = fromNode;
    let segEndNode: GraphNode = toNode;
    const segNodeIds = [fromNode.id, toNode.id];
    const segEdgeIds = [edge.id];
    let segDist = edge.horizontalMeters;
    let segSeconds = edge.estimatedSeconds;
    let segVec = { dx: toNode.x - fromNode.x, dy: toNode.y - fromNode.y };

    const action: StepAction = isFirstStep
      ? 'start'
      : prevHorizontalVec
        ? getTurnAction(prevHorizontalVec, segVec)
        : 'straight';

    let j = i + 1;
    while (j < edgeIds.length) {
      const nextEdge: GraphEdge = edgeMap.get(edgeIds[j])!;
      const nFrom = nodeMap.get(nodeIds[j])!;
      const nTo = nodeMap.get(nodeIds[j + 1])!;
      if (nFrom.floorId !== nTo.floorId) break;

      const nextVec = { dx: nTo.x - nFrom.x, dy: nTo.y - nFrom.y };
      const nextTurn = getTurnAction(segVec, nextVec);
      if (nextTurn !== 'straight') break;

      segEdgeIds.push(nextEdge.id);
      segNodeIds.push(nTo.id);
      segDist += nextEdge.horizontalMeters;
      segSeconds += nextEdge.estimatedSeconds;
      segEndNode = nTo;
      segVec = { dx: nTo.x - segStartNode.x, dy: nTo.y - segStartNode.y };
      j += 1;
    }

    const isLastSegment = j >= edgeIds.length;
    const nextConnector =
      !isLastSegment && edgeMap.get(edgeIds[j])?.connectorId
        ? connectorMap.get(edgeMap.get(edgeIds[j])!.connectorId!)
        : undefined;

    const landmarkHint = isLastSegment
      ? destinationRoom?.name ?? segEndNode.label
      : nextConnector?.name ?? segEndNode.label;

    const startMeters = cumulativeMeters;
    cumulativeMeters += segDist;

    let instruction = formatTurnPhrase(action, segDist, landmarkHint);
    if (isFirstStep && segStartNode.kind === 'entrance') {
      instruction = `Enter via ${segStartNode.label ?? 'Main Entrance'} and walk ${roundDistance(segDist)} m${landmarkHint ? ` toward ${landmarkHint}` : ''}`;
    }

    steps.push({
      id: `step-${steps.length}`,
      index: steps.length,
      floorId: fromFloor.id,
      floorName: fromFloor.name,
      action,
      instruction,
      distanceMeters: Number(segDist.toFixed(1)),
      verticalMeters: 0,
      estimatedSeconds: Number(segSeconds.toFixed(1)),
      nodeIds: segNodeIds,
      edgeIds: segEdgeIds,
      startRouteMeters: startMeters,
      endRouteMeters: cumulativeMeters,
    });

    currentSummary.distanceMeters += segDist;
    currentSummary.estimatedSeconds += segSeconds;
    for (const nid of segNodeIds.slice(1)) {
      currentSummary.nodeIds.push(nid);
    }

    prevHorizontalVec = segVec;
    isFirstStep = false;
    i = j;
  }

  // Push final floor summary
  floorSummaries.push(currentSummary);

  // Append explicit arrival step
  const lastNode = nodeMap.get(nodeIds[nodeIds.length - 1])!;
  const lastFloor = floorMap.get(lastNode.floorId)!;
  const destLabel = destinationRoom?.name ?? lastNode.label ?? 'Destination';
  const sidePhrase =
    destinationRoom?.arrivalSideHint === 'left'
      ? ' is on your left.'
      : destinationRoom?.arrivalSideHint === 'right'
        ? ' is on your right.'
        : ' is directly ahead.';

  steps.push({
    id: `step-${steps.length}`,
    index: steps.length,
    floorId: lastFloor.id,
    floorName: lastFloor.name,
    action: 'arrive',
    instruction: `${destLabel}${sidePhrase}`,
    detail: destinationRoom?.subtitle,
    distanceMeters: 0,
    verticalMeters: 0,
    estimatedSeconds: 0,
    nodeIds: [lastNode.id],
    edgeIds: [],
    startRouteMeters: cumulativeMeters,
    endRouteMeters: cumulativeMeters,
  });

  return { steps, floorSummaries };
}
