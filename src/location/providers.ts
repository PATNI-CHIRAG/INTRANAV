import type {
  Building,
  LocationEstimate,
  LocationProviderCapabilities,
  LocationSourceKind,
  Route,
} from '../types/navigation';
import { snapLocationToGraph } from '../engine/snapping';

export interface LocationProvider {
  readonly id: string;
  readonly kind: LocationSourceKind;
  readonly label: string;
  getCapabilities(): LocationProviderCapabilities;
}

export interface BrowserLocationResult {
  status: 'available' | 'denied' | 'unavailable' | 'timeout' | 'unsupported';
  message: string;
  accuracyMeters?: number;
  estimate?: LocationEstimate;
}

/**
 * Deterministic route-following simulator used by Demo Mode.
 * Computes the user's exact (x, y, floorId, z, headingRad) at `elapsedSeconds`
 * along the selected `route`, including smooth vertical transitions inside
 * elevators and stairwells.
 */
export function simulateRouteEstimateAtTime(
  building: Building,
  route: Route,
  elapsedSeconds: number
): { estimate: LocationEstimate; finished: boolean; normalizedProgress: number } {
  const nodeMap = new Map(building.nodes.map((n) => [n.id, n]));
  const edgeMap = new Map(building.edges.map((e) => [e.id, e]));
  const floorMap = new Map(building.floors.map((f) => [f.id, f]));
  const connectorMap = new Map(building.connectors.map((c) => [c.id, c]));

  const totalSec = Math.max(0.01, route.estimatedSeconds);
  const clampedTime = Math.max(0, Math.min(totalSec, elapsedSeconds));
  const finished = elapsedSeconds >= totalSec;

  if (route.edgeIds.length === 0) {
    const node = nodeMap.get(route.nodeIds[0])!;
    const estimate = snapLocationToGraph(building, {
      rawX: node.x,
      rawY: node.y,
      floorId: node.floorId,
      headingRad: Math.PI / 2,
      confidence: 0.99,
      uncertaintyMeters: 0.6,
      source: 'simulated',
      sourceLabel: 'Demo Simulator',
    });
    return { estimate, finished: true, normalizedProgress: 1 };
  }

  let accSec = 0;
  for (let i = 0; i < route.edgeIds.length; i++) {
    const edge = edgeMap.get(route.edgeIds[i])!;
    const fromNode = nodeMap.get(route.nodeIds[i])!;
    const toNode = nodeMap.get(route.nodeIds[i + 1])!;
    const edgeEndSec = accSec + edge.estimatedSeconds;

    if (clampedTime <= edgeEndSec || i === route.edgeIds.length - 1) {
      const localT =
        edge.estimatedSeconds > 0
          ? Math.max(0, Math.min(1, (clampedTime - accSec) / edge.estimatedSeconds))
          : 1;

      // Vertical transition (elevator or stairs)
      if (fromNode.floorId !== toNode.floorId) {
        const fromFloor = floorMap.get(fromNode.floorId)!;
        const toFloor = floorMap.get(toNode.floorId)!;
        const connector = edge.connectorId ? connectorMap.get(edge.connectorId) : undefined;

        let posX = fromNode.x + (toNode.x - fromNode.x) * localT;
        let posY = fromNode.y + (toNode.y - fromNode.y) * localT;
        let z =
          fromFloor.elevationMeters +
          (toFloor.elevationMeters - fromFloor.elevationMeters) * localT;
        let headingRad = Math.PI / 2;

        if (connector && connector.type === 'elevator') {
          // Smoothly walk into elevator cab, ride vertically, then exit onto target landing
          const cabCenterX =
            connector.footprint.reduce((s, p) => s + p.x, 0) / connector.footprint.length;
          const cabCenterY =
            connector.footprint.reduce((s, p) => s + p.y, 0) / connector.footprint.length;

          if (localT < 0.2) {
            const enterT = localT / 0.2;
            posX = fromNode.x + (cabCenterX - fromNode.x) * enterT;
            posY = fromNode.y + (cabCenterY - fromNode.y) * enterT;
            z = fromFloor.elevationMeters;
            headingRad = Math.atan2(cabCenterY - fromNode.y, cabCenterX - fromNode.x);
          } else if (localT <= 0.8) {
            const rideT = (localT - 0.2) / 0.6;
            posX = cabCenterX;
            posY = cabCenterY;
            z =
              fromFloor.elevationMeters +
              (toFloor.elevationMeters - fromFloor.elevationMeters) * rideT;
            headingRad = -Math.PI / 2; // Facing elevator doors
          } else {
            const exitT = (localT - 0.8) / 0.2;
            posX = cabCenterX + (toNode.x - cabCenterX) * exitT;
            posY = cabCenterY + (toNode.y - cabCenterY) * exitT;
            z = toFloor.elevationMeters;
            headingRad = Math.atan2(toNode.y - cabCenterY, toNode.x - cabCenterX);
          }
        } else if (connector && connector.type === 'stairs') {
          // Move inside stairwell footprint while ascending/descending
          const stairCenterX =
            connector.footprint.reduce((s, p) => s + p.x, 0) / connector.footprint.length;
          const stairNorthY = Math.max(...connector.footprint.map((p) => p.y)) - 0.8;
          if (localT < 0.5) {
            const upT = localT / 0.5;
            posX = fromNode.x + (stairCenterX - fromNode.x) * upT;
            posY = fromNode.y + (stairNorthY - fromNode.y) * upT;
            headingRad = Math.atan2(stairNorthY - fromNode.y, stairCenterX - fromNode.x);
          } else {
            const backT = (localT - 0.5) / 0.5;
            posX = stairCenterX + (toNode.x - stairCenterX) * backT;
            posY = stairNorthY + (toNode.y - stairNorthY) * backT;
            headingRad = Math.atan2(toNode.y - stairNorthY, toNode.x - stairCenterX);
          }
        }

        const activeFloorId = localT < 0.5 ? fromNode.floorId : toNode.floorId;
        const baseEstimate: LocationEstimate = {
          rawX: posX,
          rawY: posY,
          floorId: activeFloorId,
          snappedX: posX,
          snappedY: posY,
          snappedNodeId: localT < 0.5 ? fromNode.id : toNode.id,
          snappedEdgeId: edge.id,
          snapDistanceMeters: 0,
          headingRad,
          confidence: 0.96,
          uncertaintyMeters: 0.8,
          isUncertain: false,
          source: 'simulated',
          sourceLabel: 'Demo Simulator',
          timestampMs: Date.now(),
          activeTransition: {
            connectorId: edge.connectorId ?? 'connector',
            connectorType: connector?.type ?? 'stairs',
            fromFloorId: fromNode.floorId,
            toFloorId: toNode.floorId,
            progress: localT,
            elevationMeters: z,
          },
        };

        return {
          estimate: baseEstimate,
          finished,
          normalizedProgress: clampedTime / totalSec,
        };
      }

      // Horizontal segment
      const x = fromNode.x + (toNode.x - fromNode.x) * localT;
      const y = fromNode.y + (toNode.y - fromNode.y) * localT;
      const headingRad = Math.atan2(toNode.y - fromNode.y, toNode.x - fromNode.x);
      const snapped = snapLocationToGraph(building, {
        rawX: x,
        rawY: y,
        floorId: fromNode.floorId,
        headingRad,
        confidence: 0.98,
        uncertaintyMeters: 0.6,
        source: 'simulated',
        sourceLabel: 'Demo Simulator',
      });

      return {
        estimate: snapped,
        finished,
        normalizedProgress: clampedTime / totalSec,
      };
    }

    accSec = edgeEndSec;
  }

  const fallbackNode = nodeMap.get(route.nodeIds[route.nodeIds.length - 1])!;
  return {
    estimate: snapLocationToGraph(building, {
      rawX: fallbackNode.x,
      rawY: fallbackNode.y,
      floorId: fallbackNode.floorId,
      confidence: 0.99,
      uncertaintyMeters: 0.6,
      source: 'simulated',
      sourceLabel: 'Demo Simulator',
    }),
    finished: true,
    normalizedProgress: 1,
  };
}

/**
 * Creates a deterministic checkpoint estimate at any graph node (e.g., Main Entrance
 * or a scanned QR checkpoint).
 */
export function createNodeLocationEstimate(
  building: Building,
  nodeId: string,
  source: LocationSourceKind = 'demo-checkpoint',
  sourceLabel = 'Demo Entrance Checkpoint'
): LocationEstimate {
  const node =
    building.nodes.find((n) => n.id === nodeId) ??
    building.nodes.find((n) => n.id === building.defaultStartNodeId)!;
  return snapLocationToGraph(building, {
    rawX: node.x,
    rawY: node.y,
    floorId: node.floorId,
    headingRad: Math.PI / 2,
    confidence: 0.99,
    uncertaintyMeters: 0.6,
    source,
    sourceLabel,
  });
}

/**
 * Honest browser Geolocation adapter:
 * - Only invoked on explicit user click ("Use my location").
 * - Never pretends GPS/Wi-Fi browser geolocation accurately resolves indoor rooms/floors.
 * - Reports exact horizontal accuracy radius and falls back cleanly when denied or unavailable.
 */
export function requestBrowserGeolocation(building: Building): Promise<BrowserLocationResult> {
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
    return Promise.resolve({
      status: 'unsupported',
      message:
        'Browser geolocation is unavailable in this environment. Using Demo Entrance checkpoint instead.',
    });
  }

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const acc = Math.round(pos.coords.accuracy);
        // Browser Geolocation returns WGS84 lat/lng without indoor floor or local datum alignment.
        // Without a surveyed building WGS84->building-local transform + indoor beacons, we honestly
        // report the reading as uncertain and avoid fabricating false room-level coordinates.
        const entNode = building.nodes.find((n) => n.id === building.defaultStartNodeId)!;
        const estimate = snapLocationToGraph(building, {
          rawX: entNode.x,
          rawY: entNode.y,
          floorId: entNode.floorId,
          confidence: 0.25,
          uncertaintyMeters: Math.max(acc, 15),
          source: 'browser-geolocation',
          sourceLabel: `Browser Geolocation (±${acc} m, no floor sensor)`,
        });

        resolve({
          status: 'available',
          accuracyMeters: acc,
          estimate: {
            ...estimate,
            isUncertain: true,
            uncertaintyReason: `Browser GPS/Wi-Fi reports ±${acc} m horizontal accuracy and cannot detect indoor floor level or surveyed local coordinates. Use "Start at entrance" or pick a checkpoint for accurate demo navigation.`,
          },
          message: `Device location received (±${acc} m accuracy). Browser GPS cannot reliably determine indoor floors or corridors inside concrete buildings.`,
        });
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          resolve({
            status: 'denied',
            message:
              'Location permission was declined. You can continue using the Demo Entrance or choose any room/landmark as your starting point.',
          });
        } else if (err.code === err.TIMEOUT) {
          resolve({
            status: 'timeout',
            message:
              'Location request timed out (common indoors where GPS signals are attenuated). Use "Start at entrance" for demo navigation.',
          });
        } else {
          resolve({
            status: 'unavailable',
            message:
              'Device location could not be determined indoors. Use "Start at entrance" or select a known checkpoint.',
          });
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 6000,
        maximumAge: 15000,
      }
    );
  });
}

/**
 * Clean adapter interface for future production indoor positioning providers
 * (BLE beacons / AoA, Wi-Fi RTT / fingerprinting, UWB anchors, or QR-code checkpoints).
 */
export interface IndoorPositioningAdapter extends LocationProvider {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  subscribe(onReading: (raw: {
    x: number;
    y: number;
    floorId: string;
    uncertaintyMeters: number;
    confidence: number;
    headingRad?: number;
  }) => void): () => void;
}
