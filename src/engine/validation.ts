import type { Building, ValidationIssue } from '../types/navigation';
import { distance2D, getRoomDestinationNodeId } from './coordinates';

/**
 * Validates building geometry, floors, rooms, vertical connectors, and routing graph
 * integrity. Surfaces concrete diagnostics for missing IDs, disconnected floors,
 * invalid edge lengths, or connectors without matching landings.
 */
export function validateBuilding(building: Building): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (!building.id || !building.name) {
    issues.push({
      severity: 'error',
      code: 'BUILDING_META_MISSING',
      message: 'Building must have a non-empty id and name.',
    });
  }

  // 1. Validate floors
  const floorMap = new Map<string, (typeof building.floors)[number]>();
  for (const floor of building.floors) {
    if (!floor.id || !floor.name) {
      issues.push({
        severity: 'error',
        code: 'FLOOR_ID_MISSING',
        message: 'A floor is missing an id or display name.',
        entityId: floor.id,
      });
      continue;
    }
    if (floorMap.has(floor.id)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_FLOOR_ID',
        message: `Duplicate floor id "${floor.id}".`,
        entityId: floor.id,
      });
    }
    floorMap.set(floor.id, floor);

    if (!Number.isFinite(floor.elevationMeters)) {
      issues.push({
        severity: 'error',
        code: 'INVALID_FLOOR_ELEVATION',
        message: `Floor "${floor.id}" has invalid physical elevation.`,
        entityId: floor.id,
      });
    }
  }

  // 2. Validate nodes
  const nodeMap = new Map<string, (typeof building.nodes)[number]>();
  for (const node of building.nodes) {
    if (!node.id) {
      issues.push({
        severity: 'error',
        code: 'NODE_ID_MISSING',
        message: 'Graph node is missing an id.',
      });
      continue;
    }
    if (nodeMap.has(node.id)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_NODE_ID',
        message: `Duplicate graph node id "${node.id}".`,
        entityId: node.id,
      });
    }
    if (!floorMap.has(node.floorId)) {
      issues.push({
        severity: 'error',
        code: 'NODE_UNKNOWN_FLOOR',
        message: `Node "${node.id}" references unknown floor "${node.floorId}".`,
        entityId: node.id,
      });
    }
    nodeMap.set(node.id, node);
  }

  if (!nodeMap.has(building.defaultStartNodeId)) {
    issues.push({
      severity: 'error',
      code: 'MISSING_DEFAULT_START',
      message: `Default start node "${building.defaultStartNodeId}" does not exist.`,
      entityId: building.defaultStartNodeId,
    });
  }

  // 3. Validate rooms / POIs
  const roomMap = new Map<string, (typeof building.rooms)[number]>();
  for (const room of building.rooms) {
    if (!room.id || !room.name) {
      issues.push({
        severity: 'error',
        code: 'ROOM_ID_MISSING',
        message: 'A room/POI is missing an id or name.',
        entityId: room.id,
      });
      continue;
    }
    if (roomMap.has(room.id)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_ROOM_ID',
        message: `Duplicate room id "${room.id}".`,
        entityId: room.id,
      });
    }
    roomMap.set(room.id, room);

    if (!floorMap.has(room.floorId)) {
      issues.push({
        severity: 'error',
        code: 'ROOM_UNKNOWN_FLOOR',
        message: `Room "${room.id}" references unknown floor "${room.floorId}".`,
        entityId: room.id,
      });
    }

    const doorNode = nodeMap.get(room.doorNodeId);
    if (!doorNode) {
      issues.push({
        severity: 'error',
        code: 'ROOM_MISSING_DOOR_NODE',
        message: `Room "${room.id}" references missing doorNodeId "${room.doorNodeId}".`,
        entityId: room.id,
      });
    } else if (doorNode.floorId !== room.floorId) {
      issues.push({
        severity: 'error',
        code: 'ROOM_DOOR_FLOOR_MISMATCH',
        message: `Room "${room.id}" is on "${room.floorId}" but its door node "${doorNode.id}" is on "${doorNode.floorId}".`,
        entityId: room.id,
      });
    }

    if (room.destinationNodeId) {
      const destNode = nodeMap.get(room.destinationNodeId);
      if (!destNode) {
        issues.push({
          severity: 'error',
          code: 'ROOM_MISSING_DEST_NODE',
          message: `Room "${room.id}" references missing destinationNodeId "${room.destinationNodeId}".`,
          entityId: room.id,
        });
      } else if (destNode.floorId !== room.floorId) {
        issues.push({
          severity: 'error',
          code: 'ROOM_DEST_FLOOR_MISMATCH',
          message: `Room "${room.id}" is on "${room.floorId}" but its destination node "${destNode.id}" is on "${destNode.floorId}".`,
          entityId: room.id,
        });
      }
    }
  }

  // 4. Validate connectors & matching landings
  const connectorMap = new Map<string, (typeof building.connectors)[number]>();
  for (const conn of building.connectors) {
    if (!conn.id) {
      issues.push({
        severity: 'error',
        code: 'CONNECTOR_ID_MISSING',
        message: 'A vertical connector is missing an id.',
      });
      continue;
    }
    if (connectorMap.has(conn.id)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_CONNECTOR_ID',
        message: `Duplicate connector id "${conn.id}".`,
        entityId: conn.id,
      });
    }
    connectorMap.set(conn.id, conn);

    if (conn.landings.length < 2) {
      issues.push({
        severity: 'error',
        code: 'CONNECTOR_INSUFFICIENT_LANDINGS',
        message: `Connector "${conn.id}" must serve at least 2 floors.`,
        entityId: conn.id,
      });
    }

    const seenFloors = new Set<string>();
    for (const landing of conn.landings) {
      if (!floorMap.has(landing.floorId)) {
        issues.push({
          severity: 'error',
          code: 'CONNECTOR_UNKNOWN_FLOOR',
          message: `Connector "${conn.id}" landing references unknown floor "${landing.floorId}".`,
          entityId: conn.id,
        });
      }
      if (seenFloors.has(landing.floorId)) {
        issues.push({
          severity: 'warning',
          code: 'CONNECTOR_DUPLICATE_FLOOR_LANDING',
          message: `Connector "${conn.id}" lists multiple landings on floor "${landing.floorId}".`,
          entityId: conn.id,
        });
      }
      seenFloors.add(landing.floorId);

      const node = nodeMap.get(landing.nodeId);
      if (!node) {
        issues.push({
          severity: 'error',
          code: 'CONNECTOR_MISSING_LANDING_NODE',
          message: `Connector "${conn.id}" references missing landing node "${landing.nodeId}".`,
          entityId: conn.id,
        });
      } else if (node.floorId !== landing.floorId) {
        issues.push({
          severity: 'error',
          code: 'CONNECTOR_LANDING_FLOOR_MISMATCH',
          message: `Connector "${conn.id}" landing node "${node.id}" is on "${node.floorId}" instead of "${landing.floorId}".`,
          entityId: conn.id,
        });
      }
    }
  }

  // 5. Validate edges and geometry lengths
  const edgeIds = new Set<string>();
  const adjacency = new Map<string, string[]>();
  for (const nodeId of nodeMap.keys()) {
    adjacency.set(nodeId, []);
  }

  for (const edge of building.edges) {
    if (!edge.id) {
      issues.push({
        severity: 'error',
        code: 'EDGE_ID_MISSING',
        message: 'Graph edge is missing an id.',
      });
      continue;
    }
    if (edgeIds.has(edge.id)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_EDGE_ID',
        message: `Duplicate edge id "${edge.id}".`,
        entityId: edge.id,
      });
    }
    edgeIds.add(edge.id);

    const fromNode = nodeMap.get(edge.from);
    const toNode = nodeMap.get(edge.to);
    if (!fromNode || !toNode) {
      issues.push({
        severity: 'error',
        code: 'EDGE_MISSING_ENDPOINT',
        message: `Edge "${edge.id}" references missing node(s) (${edge.from} -> ${edge.to}).`,
        entityId: edge.id,
      });
      continue;
    }

    if (edge.lengthMeters <= 0 || edge.estimatedSeconds <= 0) {
      issues.push({
        severity: 'error',
        code: 'EDGE_INVALID_COST',
        message: `Edge "${edge.id}" must have positive lengthMeters and estimatedSeconds.`,
        entityId: edge.id,
      });
    }

    const fromFloor = floorMap.get(fromNode.floorId);
    const toFloor = floorMap.get(toNode.floorId);

    if (fromFloor && toFloor) {
      const expectedVertical = Math.abs(toFloor.elevationMeters - fromFloor.elevationMeters);
      if (Math.abs(edge.verticalMeters - expectedVertical) > 0.05) {
        issues.push({
          severity: 'error',
          code: 'EDGE_VERTICAL_MISMATCH',
          message: `Edge "${edge.id}" verticalMeters (${edge.verticalMeters}) does not match floor elevation delta (${expectedVertical}).`,
          entityId: edge.id,
        });
      }

      if (fromNode.floorId === toNode.floorId) {
        const expectedHorizontal = distance2D(fromNode, toNode);
        if (Math.abs(edge.horizontalMeters - expectedHorizontal) > 0.15) {
          issues.push({
            severity: 'error',
            code: 'EDGE_LENGTH_MISMATCH',
            message: `Edge "${edge.id}" horizontalMeters (${edge.horizontalMeters.toFixed(2)}) differs from metric geometry (${expectedHorizontal.toFixed(2)}).`,
            entityId: edge.id,
          });
        }
      } else {
        if (!edge.connectorId || !connectorMap.has(edge.connectorId)) {
          issues.push({
            severity: 'error',
            code: 'INTERFLOOR_EDGE_MISSING_CONNECTOR',
            message: `Inter-floor edge "${edge.id}" must reference a valid vertical connector.`,
            entityId: edge.id,
          });
        }
      }
    }

    adjacency.get(edge.from)?.push(edge.to);
    if (edge.direction === 'both') {
      adjacency.get(edge.to)?.push(edge.from);
    }
  }

  // 6. Check graph reachability from defaultStartNodeId across all floors
  if (nodeMap.has(building.defaultStartNodeId)) {
    const visited = new Set<string>([building.defaultStartNodeId]);
    const queue = [building.defaultStartNodeId];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const next of adjacency.get(curr) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }

    for (const floor of building.floors) {
      const floorNodes = building.nodes.filter((n) => n.floorId === floor.id);
      const anyReachable = floorNodes.some((n) => visited.has(n.id));
      if (!anyReachable) {
        issues.push({
          severity: 'error',
          code: 'DISCONNECTED_FLOOR',
          message: `Floor "${floor.name}" (${floor.id}) is disconnected from the default entrance.`,
          entityId: floor.id,
        });
      }
    }

    for (const room of building.rooms) {
      const destNodeId = getRoomDestinationNodeId(room);
      if (!visited.has(room.doorNodeId) || !visited.has(destNodeId)) {
        issues.push({
          severity: 'warning',
          code: 'UNREACHABLE_ROOM',
          message: `Room "${room.name}" (${room.id}) is not reachable from the default start node.`,
          entityId: room.id,
        });
      }
    }
  }

  return issues;
}
