import type {
  Building,
  ConnectorType,
  GraphEdge,
  GraphNode,
  RoomPOI,
  Route,
  RoutePreferences,
  RouteSearchResult,
} from '../types/navigation';
import { distance2D, getRoomDestinationNodeId } from './coordinates';
import { buildRouteStepsAndSummaries } from './steps';

export type ConnectorAvailabilityMap = Record<string, boolean>;

export const DEFAULT_PREFERENCES: RoutePreferences = {
  optimizeFor: 'shortest',
  stepFreeOnly: false,
  avoidStairs: false,
  preferElevator: false,
};

interface InternalEdgeStep {
  toNodeId: string;
  edge: GraphEdge;
  cost: number;
}

function isEdgeAllowed(
  edge: GraphEdge,
  building: Building,
  prefs: RoutePreferences,
  connectorAvailability: ConnectorAvailabilityMap,
  ignoreAvailability = false
): boolean {
  if (!ignoreAvailability) {
    if (!edge.available) return false;
    if (edge.connectorId) {
      const conn = building.connectors.find((c) => c.id === edge.connectorId);
      const override = connectorAvailability[edge.connectorId];
      const isAvail = override !== undefined ? override : conn?.available ?? true;
      if (!isAvail) return false;
    }
  }

  if (prefs.stepFreeOnly) {
    if (!edge.accessible || edge.kind === 'stairs') return false;
  }
  if (prefs.avoidStairs && edge.kind === 'stairs') {
    return false;
  }
  return true;
}

export function computeEdgeWeight(edge: GraphEdge, prefs: RoutePreferences): number {
  // Include a subtle time factor in shortest-distance mode so elevator wait/boarding delays
  // break equal-distance ties in favor of direct rides without altering metric path lengths.
  const base =
    prefs.optimizeFor === 'shortest'
      ? edge.lengthMeters + edge.estimatedSeconds * 0.02
      : edge.estimatedSeconds;
  if (prefs.preferElevator) {
    if (edge.kind === 'elevator') return base * 0.65;
    if (edge.kind === 'stairs') return base * 1.85;
  }
  return base;
}

function buildAdjacency(
  building: Building,
  prefs: RoutePreferences,
  connectorAvailability: ConnectorAvailabilityMap,
  bannedEdges: Set<string>,
  bannedNodes: Set<string>,
  ignoreAvailability = false
): Map<string, InternalEdgeStep[]> {
  const adj = new Map<string, InternalEdgeStep[]>();
  for (const node of building.nodes) {
    if (!bannedNodes.has(node.id)) {
      adj.set(node.id, []);
    }
  }

  for (const edge of building.edges) {
    if (bannedEdges.has(edge.id)) continue;
    if (bannedNodes.has(edge.from) || bannedNodes.has(edge.to)) continue;
    if (!isEdgeAllowed(edge, building, prefs, connectorAvailability, ignoreAvailability)) continue;

    const cost = computeEdgeWeight(edge, prefs);
    adj.get(edge.from)?.push({ toNodeId: edge.to, edge, cost });
    if (edge.direction === 'both') {
      adj.get(edge.to)?.push({ toNodeId: edge.from, edge, cost });
    }
  }
  return adj;
}

interface PathCandidate {
  nodeIds: string[];
  edgeIds: string[];
  weightedCost: number;
}

/**
 * Metric-consistent A* search on the weighted multi-floor graph.
 */
export function findAStarPath(
  building: Building,
  startNodeId: string,
  goalNodeId: string,
  prefs: RoutePreferences,
  connectorAvailability: ConnectorAvailabilityMap = {},
  bannedEdges: Set<string> = new Set(),
  bannedNodes: Set<string> = new Set(),
  ignoreAvailability = false
): PathCandidate | null {
  if (bannedNodes.has(startNodeId) || bannedNodes.has(goalNodeId)) return null;
  if (startNodeId === goalNodeId) {
    return { nodeIds: [startNodeId], edgeIds: [], weightedCost: 0 };
  }

  const nodeMap = new Map<string, GraphNode>(building.nodes.map((n) => [n.id, n]));
  const floorZ = new Map<string, number>(building.floors.map((f) => [f.id, f.elevationMeters]));
  const goalNode = nodeMap.get(goalNodeId);
  if (!nodeMap.has(startNodeId) || !goalNode) return null;

  const adj = buildAdjacency(
    building,
    prefs,
    connectorAvailability,
    bannedEdges,
    bannedNodes,
    ignoreAvailability
  );

  // Admissible heuristic: lower bound on remaining cost
  const maxWalkSpeed = 1.4;
  const minVertSecPerMeter = prefs.preferElevator ? 1.0 : 1.8;
  const goalZ = floorZ.get(goalNode.floorId) ?? 0;

  const heuristic = (nodeId: string): number => {
    const n = nodeMap.get(nodeId)!;
    const hDist = distance2D(n, goalNode);
    const vDist = Math.abs((floorZ.get(n.floorId) ?? 0) - goalZ);
    if (prefs.optimizeFor === 'shortest') {
      return hDist + vDist * (prefs.preferElevator ? 0.65 : 1.0);
    }
    return hDist / maxWalkSpeed + vDist * minVertSecPerMeter;
  };

  const gScore = new Map<string, number>([[startNodeId, 0]]);
  const fScore = new Map<string, number>([[startNodeId, heuristic(startNodeId)]]);
  const cameFrom = new Map<string, { prevNodeId: string; edgeId: string }>();
  const openSet = new Set<string>([startNodeId]);
  const closedSet = new Set<string>();

  while (openSet.size > 0) {
    let current = '';
    let bestF = Infinity;
    for (const nid of openSet) {
      const f = fScore.get(nid) ?? Infinity;
      if (f < bestF) {
        bestF = f;
        current = nid;
      }
    }

    if (!current) break;
    if (current === goalNodeId) {
      const nodeIds: string[] = [current];
      const edgeIds: string[] = [];
      let trace = current;
      while (cameFrom.has(trace)) {
        const step = cameFrom.get(trace)!;
        edgeIds.unshift(step.edgeId);
        nodeIds.unshift(step.prevNodeId);
        trace = step.prevNodeId;
      }
      return {
        nodeIds,
        edgeIds,
        weightedCost: gScore.get(goalNodeId) ?? 0,
      };
    }

    openSet.delete(current);
    closedSet.add(current);

    const currentG = gScore.get(current) ?? Infinity;
    for (const neighbor of adj.get(current) ?? []) {
      if (closedSet.has(neighbor.toNodeId)) continue;
      const tentativeG = currentG + neighbor.cost;
      if (tentativeG < (gScore.get(neighbor.toNodeId) ?? Infinity)) {
        cameFrom.set(neighbor.toNodeId, { prevNodeId: current, edgeId: neighbor.edge.id });
        gScore.set(neighbor.toNodeId, tentativeG);
        fScore.set(neighbor.toNodeId, tentativeG + heuristic(neighbor.toNodeId));
        openSet.add(neighbor.toNodeId);
      }
    }
  }

  return null;
}

/**
 * Generates up to k distinct loop-free shortest paths via Yen's algorithm.
 */
export function findYenKShortestPaths(
  building: Building,
  startNodeId: string,
  goalNodeId: string,
  prefs: RoutePreferences,
  connectorAvailability: ConnectorAvailabilityMap = {},
  k = 8
): PathCandidate[] {
  const first = findAStarPath(building, startNodeId, goalNodeId, prefs, connectorAvailability);
  if (!first) return [];

  const accepted: PathCandidate[] = [first];
  const candidates: PathCandidate[] = [];
  const edgeMap = new Map(building.edges.map((e) => [e.id, e]));

  const pathKey = (p: PathCandidate) => p.nodeIds.join('>');
  const seenKeys = new Set<string>([pathKey(first)]);

  for (let kth = 1; kth < k; kth++) {
    const prevPath = accepted[kth - 1];

    for (let i = 0; i < prevPath.nodeIds.length - 1; i++) {
      const spurNode = prevPath.nodeIds[i];
      const rootNodes = prevPath.nodeIds.slice(0, i + 1);
      const rootEdges = prevPath.edgeIds.slice(0, i);

      const bannedEdges = new Set<string>();
      const bannedNodes = new Set<string>(rootNodes.slice(0, -1));

      for (const path of accepted) {
        if (
          path.nodeIds.length > i &&
          path.nodeIds.slice(0, i + 1).join('>') === rootNodes.join('>')
        ) {
          if (path.edgeIds[i]) {
            bannedEdges.add(path.edgeIds[i]);
          }
        }
      }

      const spurPath = findAStarPath(
        building,
        spurNode,
        goalNodeId,
        prefs,
        connectorAvailability,
        bannedEdges,
        bannedNodes
      );

      if (spurPath) {
        const combinedNodes = [...rootNodes.slice(0, -1), ...spurPath.nodeIds];
        const combinedEdges = [...rootEdges, ...spurPath.edgeIds];
        const key = combinedNodes.join('>');
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          const totalWeight = combinedEdges.reduce((sum, eid) => {
            const edge = edgeMap.get(eid)!;
            return sum + computeEdgeWeight(edge, prefs);
          }, 0);
          candidates.push({
            nodeIds: combinedNodes,
            edgeIds: combinedEdges,
            weightedCost: totalWeight,
          });
        }
      }
    }

    if (candidates.length === 0) break;
    candidates.sort((a, b) => a.weightedCost - b.weightedCost);
    accepted.push(candidates.shift()!);
  }

  return accepted;
}

function hydrateRoute(
  building: Building,
  candidate: PathCandidate,
  rank: number,
  badge: Route['badge'],
  destinationRoom?: RoomPOI,
  referenceBest?: Route
): Route {
  const edgeMap = new Map(building.edges.map((e) => [e.id, e]));
  const nodeMap = new Map(building.nodes.map((n) => [n.id, n]));
  const connectorMap = new Map(building.connectors.map((c) => [c.id, c]));

  let horizontalMeters = 0;
  let verticalMeters = 0;
  let estimatedSeconds = 0;
  let accessible = true;

  const floorsCrossed: string[] = [];
  const seenFloors = new Set<string>();
  const connectorsUsed: Array<{ id: string; name: string; type: ConnectorType }> = [];
  const seenConnectors = new Set<string>();

  for (const nid of candidate.nodeIds) {
    const node = nodeMap.get(nid);
    if (node && !seenFloors.has(node.floorId)) {
      seenFloors.add(node.floorId);
      floorsCrossed.push(node.floorId);
    }
  }

  for (const eid of candidate.edgeIds) {
    const edge = edgeMap.get(eid)!;
    horizontalMeters += edge.horizontalMeters;
    verticalMeters += edge.verticalMeters;
    estimatedSeconds += edge.estimatedSeconds;
    if (!edge.accessible) accessible = false;

    if (edge.connectorId && !seenConnectors.has(edge.connectorId)) {
      seenConnectors.add(edge.connectorId);
      const conn = connectorMap.get(edge.connectorId);
      if (conn) {
        connectorsUsed.push({ id: conn.id, name: conn.name, type: conn.type });
      }
    }
  }

  const totalMeters = Number((horizontalMeters + verticalMeters).toFixed(1));
  const { steps, floorSummaries } = buildRouteStepsAndSummaries(
    building,
    candidate.nodeIds,
    candidate.edgeIds,
    destinationRoom
  );

  const connLabel =
    connectorsUsed.length > 0
      ? connectorsUsed.map((c) => c.name).join(' + ')
      : 'Same-floor corridor';

  let label = connLabel;
  let summaryReason = '';

  if (badge === 'FALLBACK') {
    label = `Fallback via ${connLabel}`;
    summaryReason = 'Requires stairs (available when step-free restriction is relaxed)';
  } else if (rank === 0) {
    label = connectorsUsed.length > 0 ? `Via ${connLabel}` : 'Direct Corridor Route';
    const tags: string[] = [];
    if (accessible) tags.push('Step-free');
    if (connectorsUsed.some((c) => c.type === 'elevator')) tags.push('Elevator');
    else if (connectorsUsed.some((c) => c.type === 'stairs')) tags.push('Stairs');
    else tags.push('Same floor');
    tags.push('Recommended');
    summaryReason = tags.join(' · ');
  } else if (referenceBest) {
    label = connectorsUsed.length > 0 ? `Via ${connLabel}` : 'Alternate Corridor';
    const distDiff = Math.round(totalMeters - referenceBest.totalMeters);
    const timeDiff = Math.round(estimatedSeconds - referenceBest.estimatedSeconds);
    const diffs: string[] = [];
    if (accessible && !referenceBest.accessible) diffs.push('Step-free accessible');
    else if (!accessible) diffs.push('Uses stairs');
    if (distDiff > 1) diffs.push(`+${distDiff} m longer`);
    else if (distDiff < -1) diffs.push(`${Math.abs(distDiff)} m shorter`);
    if (timeDiff > 2) diffs.push(`+${timeDiff} s`);
    else if (timeDiff < -2) diffs.push(`${Math.abs(timeDiff)} s faster`);
    if (diffs.length === 0) diffs.push('Alternate corridor branch');
    summaryReason = diffs.join(' · ');
  }

  const linePatterns: Route['linePattern'][] = ['solid', 'dashed', 'dotted'];

  return {
    id: `route-${badge.toLowerCase().replace(/\s+/g, '-')}-${rank}`,
    label,
    badge,
    rank,
    linePattern: badge === 'FALLBACK' ? 'dashed' : linePatterns[rank] ?? 'dotted',
    nodeIds: candidate.nodeIds,
    edgeIds: candidate.edgeIds,
    steps,
    floorSummaries,
    horizontalMeters: Number(horizontalMeters.toFixed(1)),
    verticalMeters: Number(verticalMeters.toFixed(1)),
    totalMeters,
    estimatedSeconds: Math.round(estimatedSeconds),
    weightedCost: Number(candidate.weightedCost.toFixed(2)),
    accessible,
    floorsCrossed,
    connectorsUsed,
    summaryReason,
  };
}

function getConnectorSignature(building: Building, edgeIds: string[]): string {
  const edgeMap = new Map(building.edges.map((e) => [e.id, e]));
  const conns: string[] = [];
  for (const eid of edgeIds) {
    const cid = edgeMap.get(eid)?.connectorId;
    if (cid && conns[conns.length - 1] !== cid) {
      conns.push(cid);
    }
  }
  return conns.join('|') || 'flat';
}

function edgeOverlapRatio(a: string[], b: string[]): number {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size === 0 || setB.size === 0) return 1;
  let shared = 0;
  for (const id of setA) {
    if (setB.has(id)) shared++;
  }
  return shared / Math.max(setA.size, setB.size);
}

function hasConsecutiveSameConnector(building: Building, edgeIds: string[]): boolean {
  const edgeMap = new Map(building.edges.map((e) => [e.id, e]));
  let prevConn: string | undefined;
  for (const eid of edgeIds) {
    const conn = edgeMap.get(eid)?.connectorId;
    if (conn && conn === prevConn) return true;
    prevConn = conn;
  }
  return false;
}

/**
 * Computes the best route plus up to 2 distinct loop-free alternatives.
 * Separates hard constraints from soft preferences and diagnoses impossible constraints.
 */
export function computeRoutes(
  building: Building,
  startNodeId: string,
  destinationRoom: RoomPOI,
  prefs: RoutePreferences,
  connectorAvailability: ConnectorAvailabilityMap = {}
): RouteSearchResult {
  const goalNodeId = getRoomDestinationNodeId(destinationRoom);
  const rawPaths = findYenKShortestPaths(
    building,
    startNodeId,
    goalNodeId,
    prefs,
    connectorAvailability,
    20
  );

  // Across multi-floor buildings, pairwise elevator edges can fill Yen's top-k before stair options
  // are explored. Also search with elevator connectors disabled so stair alternatives appear.
  let candidatePool = rawPaths.filter((p) => !hasConsecutiveSameConnector(building, p.edgeIds));
  if (candidatePool.length === 0) candidatePool = rawPaths;

  if (!prefs.stepFreeOnly && !prefs.avoidStairs && rawPaths.length > 0) {
    const stairOnlyAvail: ConnectorAvailabilityMap = { ...connectorAvailability };
    for (const c of building.connectors) {
      if (c.type === 'elevator') stairOnlyAvail[c.id] = false;
    }
    const stairPaths = findYenKShortestPaths(
      building,
      startNodeId,
      goalNodeId,
      prefs,
      stairOnlyAvail,
      8
    );
    const seenKeys = new Set(candidatePool.map((p) => p.nodeIds.join('>')));
    for (const sp of stairPaths) {
      const k = sp.nodeIds.join('>');
      if (!seenKeys.has(k)) {
        seenKeys.add(k);
        candidatePool.push(sp);
      }
    }
    candidatePool.sort((a, b) => a.weightedCost - b.weightedCost);
  }

  if (candidatePool.length > 0) {
    const distinct: PathCandidate[] = [];
    const seenConnectorSigs = new Set<string>();

    // Pass 1a: Prefer clean single-connector vertical choices first (e.g. Elevator vs East Stairs vs West Stairs)
    for (const candidate of candidatePool) {
      const sig = getConnectorSignature(building, candidate.edgeIds);
      const numConnectors = sig === 'flat' ? 0 : sig.split('|').length;
      if (numConnectors <= 1 && !seenConnectorSigs.has(sig)) {
        distinct.push(candidate);
        seenConnectorSigs.add(sig);
      }
      if (distinct.length >= 3) break;
    }

    // Pass 1b: Fall back to multi-connector combinations if needed
    if (distinct.length < 3) {
      for (const candidate of candidatePool) {
        const sig = getConnectorSignature(building, candidate.edgeIds);
        if (!seenConnectorSigs.has(sig)) {
          distinct.push(candidate);
          seenConnectorSigs.add(sig);
        }
        if (distinct.length >= 3) break;
      }
    }

    // Pass 2: If fewer than 3 routes exist (e.g. same-floor or step-free only), add distinct corridor branches
    if (distinct.length < 3) {
      for (const candidate of candidatePool) {
        if (distinct.includes(candidate)) continue;
        const overlapsExisting = distinct.some(
          (d) => edgeOverlapRatio(d.edgeIds, candidate.edgeIds) > 0.78
        );
        if (!overlapsExisting) {
          distinct.push(candidate);
        }
        if (distinct.length >= 3) break;
      }
    }

    const badges: Route['badge'][] = ['BEST', 'ALT 1', 'ALT 2'];
    const routes: Route[] = [];
    for (let idx = 0; idx < distinct.length; idx++) {
      const route = hydrateRoute(
        building,
        distinct[idx],
        idx,
        badges[idx] ?? 'ALT 2',
        destinationRoom,
        routes[0]
      );
      routes.push(route);
    }

    return { routes };
  }

  // No path found under current hard constraints — diagnose why!
  const relaxedConstraints: RoutePreferences = {
    ...prefs,
    stepFreeOnly: false,
    avoidStairs: false,
  };

  if (prefs.stepFreeOnly || prefs.avoidStairs) {
    const unconstrained = findYenKShortestPaths(
      building,
      startNodeId,
      goalNodeId,
      relaxedConstraints,
      connectorAvailability,
      4
    );
    if (unconstrained.length > 0) {
      const closedElevators = building.connectors
        .filter(
          (c) =>
            c.accessible &&
            (connectorAvailability[c.id] !== undefined ? !connectorAvailability[c.id] : !c.available)
        )
        .map((c) => c.name);

      const blockedReason =
        closedElevators.length > 0
          ? `No step-free route available because ${closedElevators.join(', ')} ${closedElevators.length === 1 ? 'is' : 'are'} currently unavailable.`
          : 'No step-free or stair-free path connects your current location to this destination.';

      const fallbackRoutes = unconstrained
        .slice(0, 2)
        .map((cand, idx) => hydrateRoute(building, cand, idx, 'FALLBACK', destinationRoom));

      return {
        routes: [],
        blockedReason,
        fallbackRoutes,
        fallbackNotice:
          'Showing nearest non-accessible stair routes below. Re-enable the elevator or turn off Step-free / Avoid stairs to navigate.',
      };
    }
  }

  // Check if opening all connectors would restore connectivity
  const ignoreAvailPath = findAStarPath(
    building,
    startNodeId,
    goalNodeId,
    relaxedConstraints,
    connectorAvailability,
    new Set(),
    new Set(),
    true
  );

  if (ignoreAvailPath) {
    const closedNames = building.connectors
      .filter((c) =>
        connectorAvailability[c.id] !== undefined ? !connectorAvailability[c.id] : !c.available
      )
      .map((c) => c.name);

    return {
      routes: [],
      blockedReason:
        closedNames.length > 0
          ? `All vertical connectors linking these floors (${closedNames.join(', ')}) are currently marked unavailable.`
          : 'A required hallway or connector along the path is currently closed.',
    };
  }

  return {
    routes: [],
    blockedReason:
      'No walkable path exists between your selected start point and this destination in the building graph.',
  };
}
