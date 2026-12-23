import type {
  BoundingBox2D,
  Floor,
  FloorTransform,
  NodeId,
  Point2D,
  Point3D,
  RoomPOI,
} from '../types/navigation';

/**
 * Converts a raw 2D source-plan coordinate into the canonical building-local
 * metric frame (x = East/Right, y = North/Up, units = meters).
 */
export function planToBuilding(rawPoint: Point2D, transform: FloorTransform): Point2D {
  const scaledX = rawPoint.x * transform.scaleToMeters;
  const scaledY = rawPoint.y * transform.scaleToMeters;
  const rad = (transform.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const rotatedX = scaledX * cos - scaledY * sin;
  const rotatedY = scaledX * sin + scaledY * cos;

  return {
    x: rotatedX + transform.originOffset.x,
    y: rotatedY + transform.originOffset.y,
  };
}

/**
 * Inverse transform: converts canonical building-local metric (x, y) back to
 * a floor's raw source plan coordinates.
 */
export function buildingToPlan(buildingPoint: Point2D, transform: FloorTransform): Point2D {
  const tx = buildingPoint.x - transform.originOffset.x;
  const ty = buildingPoint.y - transform.originOffset.y;
  const rad = (-transform.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const unrotatedX = tx * cos - ty * sin;
  const unrotatedY = tx * sin + ty * cos;

  const invScale = transform.scaleToMeters === 0 ? 1 : 1 / transform.scaleToMeters;
  return {
    x: unrotatedX * invScale,
    y: unrotatedY * invScale,
  };
}

/**
 * Converts a canonical building-local 3D coordinate (x=East, y=North, z=Elevation)
 * into Three.js world space (Y-up, centered around building midpoint for clean orbiting).
 *
 * Mapping:
 *   threeX = x - centerX   (East is +X)
 *   threeY = z             (Elevation is +Y)
 *   threeZ = -(y - centerY) (North/+y is -Z so East is right when looking North from +Z)
 */
export function buildingToThree(
  point: Point3D,
  bounds: BoundingBox2D
): { x: number; y: number; z: number } {
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  return {
    x: point.x - centerX,
    y: point.z,
    z: -(point.y - centerY),
  };
}

/**
 * Converts canonical building-local (x, y) meters to 2D SVG viewport coordinates.
 * SVG +x is East (right), SVG +y is South (down), so building +y (North) flips cleanly.
 */
export function buildingToSvg(
  point: Point2D,
  bounds: BoundingBox2D,
  pixelsPerMeter: number,
  paddingPx = 0
): Point2D {
  return {
    x: (point.x - bounds.minX) * pixelsPerMeter + paddingPx,
    y: (bounds.maxY - point.y) * pixelsPerMeter + paddingPx,
  };
}

export function distance2D(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function distance3D(a: Point3D, b: Point3D): number {
  return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
}

export function getFloorById(floors: Floor[], floorId: string): Floor | undefined {
  return floors.find((f) => f.id === floorId);
}

/**
 * Projects point P onto line segment AB and returns the closest point,
 * parametric t in [0, 1], and Euclidean distance in meters.
 */
export function projectPointToSegment(
  p: Point2D,
  a: Point2D,
  b: Point2D
): { closest: Point2D; t: number; distance: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;

  if (lenSq < 1e-9) {
    return {
      closest: { x: a.x, y: a.y },
      t: 0,
      distance: distance2D(p, a),
    };
  }

  const rawT = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  const t = Math.max(0, Math.min(1, rawT));
  const closest = {
    x: a.x + t * dx,
    y: a.y + t * dy,
  };
  return {
    closest,
    t,
    distance: distance2D(p, closest),
  };
}

export function isPointInBounds(p: Point2D, bounds: BoundingBox2D, margin = 0): boolean {
  return (
    p.x >= bounds.minX - margin &&
    p.x <= bounds.maxX + margin &&
    p.y >= bounds.minY - margin &&
    p.y <= bounds.maxY + margin
  );
}

/**
 * Ray-casting point-in-polygon check in 2D metric coordinates.
 */
export function isPointInPolygon(p: Point2D, polygon: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect =
      yi > p.y !== yj > p.y &&
      p.x < ((xj - xi) * (p.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Checks that a point lies strictly inside a polygon by at least `marginMeters`
 * from every boundary edge (so standing on or just outside an outer wall returns false).
 */
export function isPointInsidePolygonStrict(
  p: Point2D,
  polygon: Point2D[],
  marginMeters = 0.15
): boolean {
  if (!isPointInPolygon(p, polygon)) return false;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if (projectPointToSegment(p, a, b).distance < marginMeters) {
      return false;
    }
  }
  return true;
}

/**
 * Canonical destination coordinates inside a room/POI (falling back to doorPoint for open zones).
 */
export function getRoomDestinationPoint(room: RoomPOI): Point2D {
  return room.destinationPoint ?? room.doorPoint;
}

/**
 * Canonical graph node ID for routing to a room's destination point.
 */
export function getRoomDestinationNodeId(room: RoomPOI): NodeId {
  return room.destinationNodeId ?? room.doorNodeId;
}

/**
 * Formats heading in radians (0 = East, pi/2 = North) as a human compass bearing.
 */
export function formatHeadingCompass(headingRad: number): string {
  // Convert math angle (0=E, 90=N) to compass degrees (0=N, 90=E, 180=S, 270=W)
  const mathDeg = (headingRad * 180) / Math.PI;
  const compassDeg = ((90 - mathDeg) % 360 + 360) % 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round(compassDeg / 45) % 8;
  return `${dirs[idx]} (${Math.round(compassDeg)}°)`;
}
