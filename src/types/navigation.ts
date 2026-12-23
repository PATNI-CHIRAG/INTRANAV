/**
 * Canonical INTRANAV TypeScript types.
 *
 * Coordinate System Convention (Building-Local Metric Frame):
 * - Units: meters (m)
 * - Origin (0, 0, 0): Southwest exterior corner at Ground Floor slab elevation
 * - +x: East / Right on the 2D floor plan
 * - +y: North / Up on the 2D floor plan
 * - +z: Vertical elevation in meters (e.g. Ground = 0 m, Floor 1 = 4 m, Floor 2 = 8 m)
 *
 * Do NOT treat floor numbers/indices as meters. Always use `floor.elevationMeters`.
 */

export type FloorId = string;
export type NodeId = string;
export type EdgeId = string;
export type RoomId = string;
export type ConnectorId = string;

export interface Point2D {
  x: number;
  y: number;
}

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export interface BoundingBox2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Transform mapping a floor's raw 2D source plan coordinates (if any) into
 * the canonical building-local (x, y) metric frame.
 */
export interface FloorTransform {
  /** Translation in building-local meters applied after scaling & rotation */
  originOffset: Point2D;
  /** Counter-clockwise rotation in degrees around source origin */
  rotationDeg: number;
  /** Scale factor from source plan units to meters (1.0 = already meters) */
  scaleToMeters: number;
  /** Human-readable provenance note for coordinate alignment */
  note?: string;
}

export interface PolygonGeometry {
  id: string;
  label?: string;
  /** Closed polygon vertices in building-local meters (without repeating first vertex) */
  polygon: Point2D[];
}

export interface WallSegment {
  id: string;
  start: Point2D;
  end: Point2D;
  thicknessMeters: number;
  heightMeters?: number;
  /** Optional door/archway openings along this wall segment */
  openings?: Array<{
    id: string;
    /** Offset from wall start in meters */
    offsetMeters: number;
    widthMeters: number;
    heightMeters?: number;
    kind: 'door' | 'archway' | 'entrance';
  }>;
}

export interface FloorGeometry {
  bounds: BoundingBox2D;
  /** Outer building slab footprint polygon */
  footprint: Point2D[];
  /** Walkable corridor/lobby polygons */
  walkableAreas: PolygonGeometry[];
  /** Non-walkable interior obstacles (pillars, desks, planters) */
  obstacles: PolygonGeometry[];
  /** Structural walls and door openings for 2D/3D rendering */
  walls: WallSegment[];
}

export interface Floor {
  id: FloorId;
  /** Short chip label, e.g., "G", "1", "2" */
  shortLabel: string;
  /** Full display name, e.g., "Ground Floor", "Floor 1", "Floor 2" */
  name: string;
  /** Display sort order (0 = lowest) */
  levelOrder: number;
  /** Physical floor elevation in meters relative to datum (Ground = 0 m) */
  elevationMeters: number;
  /** Floor-to-floor ceiling height in meters */
  ceilingHeightMeters: number;
  /** Transform documenting alignment to canonical building frame */
  transform: FloorTransform;
  geometry: FloorGeometry;
}

export type PoiCategory =
  | 'room'
  | 'lab'
  | 'study'
  | 'entrance'
  | 'service'
  | 'restroom'
  | 'connector'
  | 'landmark';

export interface RoomPOI {
  id: RoomId;
  code: string;
  name: string;
  subtitle?: string;
  category: PoiCategory;
  floorId: FloorId;
  /** Polygon footprint of the room or landmark zone in building-local meters */
  polygon: Point2D[];
  /** Center point for label placement (not used as routing endpoint unless entrance-type) */
  labelPoint: Point2D;
  /** Door/approach point in building-local meters */
  doorPoint: Point2D;
  /** Routable graph node ID at the door approach or POI arrival point */
  doorNodeId: NodeId;
  /** Interior destination point in building-local meters (defaults to doorPoint for open zones) */
  destinationPoint?: Point2D;
  /** Routable graph node ID inside the room where the tour ends (defaults to doorNodeId) */
  destinationNodeId?: NodeId;
  /** Side relative to approach direction for arrival phrasing */
  arrivalSideHint?: 'left' | 'right' | 'ahead';
  accessible: boolean;
  searchableKeywords: string[];
  description?: string;
}

export type GraphNodeKind =
  | 'entrance'
  | 'corridor'
  | 'junction'
  | 'door'
  | 'landing'
  | 'landmark';

export interface GraphNode {
  id: NodeId;
  floorId: FloorId;
  /** Position in building-local meters (z comes from floor.elevationMeters) */
  x: number;
  y: number;
  kind: GraphNodeKind;
  label?: string;
  /** Linked room or POI ID if this node is a door/entrance/landmark */
  roomId?: RoomId;
  /** Linked vertical connector ID if this node is a stairs/elevator landing */
  connectorId?: ConnectorId;
}

export type ConnectorType = 'elevator' | 'stairs' | 'ramp';

export interface ConnectorLanding {
  floorId: FloorId;
  nodeId: NodeId;
  point: Point2D;
}

export interface Connector {
  id: ConnectorId;
  name: string;
  type: ConnectorType;
  accessible: boolean;
  /** Live operational availability (can be toggled in demo to test re-routing) */
  available: boolean;
  /** Footprint polygon on each served floor */
  footprint: Point2D[];
  /** Physical landings on each connected floor */
  landings: ConnectorLanding[];
  /** Travel speed in meters/sec vertically or seconds per floor */
  secondsPerFloor: number;
  /** Fixed boarding/waiting dwell penalty in seconds (e.g. elevator wait) */
  dwellSeconds: number;
}

export type GraphEdgeKind = 'corridor' | 'doorway' | 'elevator' | 'stairs' | 'ramp';

export interface GraphEdge {
  id: EdgeId;
  from: NodeId;
  to: NodeId;
  kind: GraphEdgeKind;
  /** Horizontal walking length in meters (0 for pure vertical shaft, >0 for stairs/corridors) */
  horizontalMeters: number;
  /** Absolute vertical elevation change |z2 - z1| in meters */
  verticalMeters: number;
  /** Total metric length = horizontalMeters + verticalMeters (or path length) */
  lengthMeters: number;
  /** Estimated traversal time in seconds */
  estimatedSeconds: number;
  /** True if step-free and wheelchair accessible */
  accessible: boolean;
  /** Optional direction restriction ('both' | 'forward-only') */
  direction: 'both' | 'forward-only';
  /** Connector ID if edge traverses a vertical connector */
  connectorId?: ConnectorId;
  /** Floor ID for single-floor edges; omitted for inter-floor edges */
  floorId?: FloorId;
  /** Optional availability override */
  available: boolean;
}

export interface Building {
  id: string;
  name: string;
  isDemoSample: boolean;
  dataNotice: string;
  coordinateSystemDoc: {
    units: 'meters';
    originDescription: string;
    xAxis: string;
    yAxis: string;
    zAxis: string;
    northAngleDeg: number;
  };
  bounds: BoundingBox2D;
  floors: Floor[];
  rooms: RoomPOI[];
  connectors: Connector[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  defaultStartNodeId: NodeId;
  featuredDestinationRoomId: RoomId;
}

export type RouteOptimizeMode = 'fastest' | 'shortest';

export interface RoutePreferences {
  optimizeFor: RouteOptimizeMode;
  /** Hard constraint: exclude stairs and non-accessible edges */
  stepFreeOnly: boolean;
  /** Hard constraint: exclude all stair edges */
  avoidStairs: boolean;
  /** Soft preference: favor elevator over stairs when both exist */
  preferElevator: boolean;
}

export type StepAction =
  | 'start'
  | 'straight'
  | 'turn-left'
  | 'turn-right'
  | 'slight-left'
  | 'slight-right'
  | 'elevator-up'
  | 'elevator-down'
  | 'stairs-up'
  | 'stairs-down'
  | 'arrive';

export interface RouteStep {
  id: string;
  index: number;
  floorId: FloorId;
  floorName: string;
  targetFloorId?: FloorId;
  targetFloorName?: string;
  action: StepAction;
  instruction: string;
  detail?: string;
  distanceMeters: number;
  verticalMeters: number;
  estimatedSeconds: number;
  /** Node IDs covered by this step */
  nodeIds: NodeId[];
  /** Edge IDs covered by this step */
  edgeIds: EdgeId[];
  /** Cumulative distance along the full route at the start and end of this step */
  startRouteMeters: number;
  endRouteMeters: number;
  connectorId?: ConnectorId;
}

export interface FloorSegmentSummary {
  floorId: FloorId;
  floorName: string;
  shortLabel: string;
  elevationMeters: number;
  distanceMeters: number;
  estimatedSeconds: number;
  nodeIds: NodeId[];
  /** Transition leaving this floor (if any) */
  outgoingTransition?: {
    connectorId: ConnectorId;
    connectorName: string;
    connectorType: ConnectorType;
    toFloorId: FloorId;
    toFloorName: string;
    verticalDeltaMeters: number;
    accessible: boolean;
  };
}

export interface Route {
  id: string;
  label: string;
  badge: 'BEST' | 'ALT 1' | 'ALT 2' | 'FALLBACK';
  rank: number;
  /** Pattern style so color is never the sole differentiator */
  linePattern: 'solid' | 'dashed' | 'dotted';
  nodeIds: NodeId[];
  edgeIds: EdgeId[];
  steps: RouteStep[];
  floorSummaries: FloorSegmentSummary[];
  /** Sum of horizontal metric path segments in meters */
  horizontalMeters: number;
  /** Sum of vertical elevation transitions in meters */
  verticalMeters: number;
  /** Total distance = horizontalMeters + verticalMeters (used consistently with edge lengths) */
  totalMeters: number;
  /** Total estimated traversal time in seconds */
  estimatedSeconds: number;
  /** Routing cost used to rank this route under current preferences */
  weightedCost: number;
  accessible: boolean;
  floorsCrossed: FloorId[];
  connectorsUsed: Array<{
    id: ConnectorId;
    name: string;
    type: ConnectorType;
  }>;
  /** Human-readable explanation of why this route was chosen or how it differs */
  summaryReason: string;
}

export interface RouteSearchResult {
  routes: Route[];
  /** Populated when requested constraints make every route impossible */
  blockedReason?: string;
  /** Suggested action or nearest unconstrained fallback routes when blocked */
  fallbackRoutes?: Route[];
  fallbackNotice?: string;
}

export type LocationSourceKind =
  | 'simulated'
  | 'demo-checkpoint'
  | 'browser-geolocation'
  | 'ble-beacon'
  | 'wifi-rtt'
  | 'qr-checkpoint';

export interface StairTransitionInfo {
  connectorId: ConnectorId;
  connectorName: string;
  fromFloorId: FloorId;
  toFloorId: FloorId;
  zLow: number;
  zMid: number;
  zHigh: number;
  elevationMeters: number;
}

export interface ElevatorTransitionInfo {
  connectorId: ConnectorId;
  connectorName: string;
  fromFloorId: FloorId;
  toFloorId: FloorId;
  fromZ: number;
  toZ: number;
  elevationMeters: number;
  progress: number;
}

export interface LocationEstimate {
  /** Raw estimated building-local x, y (meters) before snapping */
  rawX: number;
  rawY: number;
  floorId: FloorId;
  /** Physical vertical elevation z in meters (interpolated while on stairs/elevator) */
  z?: number;
  /** Snapped coordinates on nearest valid walkable graph edge */
  snappedX: number;
  snappedY: number;
  snappedNodeId?: NodeId;
  snappedEdgeId?: EdgeId;
  snapDistanceMeters: number;
  /** Compass/plan heading in radians (0 = +x East, +pi/2 = +y North) */
  headingRad: number;
  /** Confidence 0..1 */
  confidence: number;
  /** Estimated uncertainty radius in meters */
  uncertaintyMeters: number;
  /** True when outside mapped area, snap distance exceeded, or confidence too low */
  isUncertain: boolean;
  uncertaintyReason?: string;
  source: LocationSourceKind;
  sourceLabel: string;
  timestampMs: number;
  /** Active stair climb/descent state between two floor elevations */
  stairTransition?: StairTransitionInfo;
  /** Active elevator cab ride between two floor elevations */
  elevatorTransition?: ElevatorTransitionInfo;
  /** Optional active connector traversal state for smooth 3D/2D elevator/stairs rendering */
  activeTransition?: {
    connectorId: ConnectorId;
    connectorType: ConnectorType;
    fromFloorId: FloorId;
    toFloorId: FloorId;
    /** Normalized progress 0..1 within the vertical transition */
    progress: number;
    /** Exact interpolated vertical elevation in meters */
    elevationMeters: number;
  };
}

export interface LocationProviderCapabilities {
  supportsContinuousTracking: boolean;
  supportsFloorDetection: boolean;
  indoorAccuracyNote: string;
}

export interface ValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  entityId?: string;
}
