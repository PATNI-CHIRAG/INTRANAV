import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  Compass,
  Info,
  Map as MapIcon,
  Navigation,
  RotateCcw,
  X,
} from 'lucide-react';
import { DEMO_BUILDING } from './data/demoBuilding';
import { getFloorById } from './engine/coordinates';
import { computeRoutes, DEFAULT_PREFERENCES } from './engine/routing';
import {
  computeRouteProgress,
  findNearbyElevator,
  hasArrivedAtDestination,
  snapLocationToGraph,
  stepPersonWithStairs,
  type WalkablePersonState,
} from './engine/snapping';
import { validateBuilding } from './engine/validation';
import type { LocationEstimate, RoomPOI } from './types/navigation';
import { Building3DView } from './components/Building3DView';
import { DestinationSearch } from './components/DestinationSearch';
import { FloorMap2D } from './components/FloorMap2D';

const DEFAULT_START_NODE = DEMO_BUILDING.nodes.find(
  (n) => n.id === DEMO_BUILDING.defaultStartNodeId
)!;
const DEFAULT_START_FLOOR = DEMO_BUILDING.floors.find(
  (f) => f.id === DEFAULT_START_NODE.floorId
)!;

const INITIAL_PERSON: WalkablePersonState = {
  x: DEFAULT_START_NODE.x,
  y: DEFAULT_START_NODE.y,
  z: DEFAULT_START_FLOOR.elevationMeters,
  floorId: DEFAULT_START_NODE.floorId,
  headingRad: Math.PI / 2, // Facing North into South Atrium
};

export function App() {
  const building = DEMO_BUILDING;
  const validationIssues = useMemo(() => validateBuilding(building), [building]);

  const featuredRoom = useMemo(
    () => building.rooms.find((r) => r.id === building.featuredDestinationRoomId) ?? null,
    [building]
  );

  // Start & Destination Selection State
  const [startFloorId, setStartFloorId] = useState<string>(DEFAULT_START_NODE.floorId);
  const [startRoomId, setStartRoomId] = useState<string | 'custom'>('poi-entrance');
  const [destFloorFilter, setDestFloorFilter] = useState<string | 'all'>('all');
  const [destinationRoom, setDestinationRoom] = useState<RoomPOI | null>(null);
  const [routeActive, setRouteActive] = useState<boolean>(false);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [arrivedDestination, setArrivedDestination] = useState<RoomPOI | null>(null);

  // Shared live person position (canonical meters x, y, z + floorId + stairTransition)
  const [person, setPerson] = useState<WalkablePersonState>(INITIAL_PERSON);
  const [selectedFloorId, setSelectedFloorId] = useState<string>(INITIAL_PERSON.floorId);
  const [wallBlockedNotice, setWallBlockedNotice] = useState<string | null>(null);
  const [isMovingKey, setIsMovingKey] = useState<boolean>(false);

  // Routing origin node (updated on start selection, map click, or off-route recalculation)
  const [routeOriginNodeId, setRouteOriginNodeId] = useState<string>(building.defaultStartNodeId);

  const arrivedRef = useRef<boolean>(false);
  const routeActiveRef = useRef<boolean>(false);
  const destinationRoomRef = useRef<RoomPOI | null>(null);
  arrivedRef.current = Boolean(arrivedDestination);
  routeActiveRef.current = routeActive;
  destinationRoomRef.current = destinationRoom;

  // View / Layout State
  const [cameraFollow, setCameraFollow] = useState<boolean>(true);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    return false;
  });
  const [splitPercent, setSplitPercent] = useState<number>(50);
  const [mobilePanel, setMobilePanel] = useState<'3d' | '2d'>('3d');

  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const isResizingRef = useRef<boolean>(false);
  const infoDialogRef = useRef<HTMLDialogElement | null>(null);
  const wallTimerRef = useRef<number | null>(null);
  const prevProgressMetersRef = useRef<number | undefined>(undefined);

  // Snap current person position to nearest graph node/edge for routing & progress
  const snappedToGraph = useMemo(
    () =>
      snapLocationToGraph(building, {
        rawX: person.x,
        rawY: person.y,
        floorId: person.floorId,
        headingRad: person.headingRad,
        confidence: 0.99,
        uncertaintyMeters: 0.5,
        source: 'demo-checkpoint',
        sourceLabel: 'Demo Position',
      }),
    [building, person]
  );

  // LocationEstimate shared by both 3D avatar and 2D marker using exact canonical (x, y, z)
  const locationEstimate: LocationEstimate = useMemo(
    () => ({
      ...snappedToGraph,
      z: person.z,
      snappedX: person.x,
      snappedY: person.y,
      headingRad: person.headingRad,
      stairTransition: person.stairTransition,
      elevatorTransition: person.elevatorTransition,
      isUncertain:
        person.stairTransition || person.elevatorTransition ? false : snappedToGraph.isUncertain,
      uncertaintyReason:
        person.stairTransition || person.elevatorTransition
          ? undefined
          : snappedToGraph.uncertaintyReason,
    }),
    [snappedToGraph, person]
  );

  const nearbyElevator = useMemo(
    () =>
      person.stairTransition
        ? null
        : findNearbyElevator(building, person.floorId, { x: person.x, y: person.y }),
    [building, person.floorId, person.x, person.y, person.stairTransition]
  );

  // Compute shortest route first + up to 2 genuinely different alternatives when active
  const routeResult = useMemo(() => {
    if (!routeActive || !destinationRoom) return { routes: [] };
    return computeRoutes(building, routeOriginNodeId, destinationRoom, DEFAULT_PREFERENCES);
  }, [building, routeActive, routeOriginNodeId, destinationRoom]);

  const selectedRoute = useMemo(() => {
    if (routeResult.routes.length === 0) return null;
    return routeResult.routes.find((r) => r.id === selectedRouteId) ?? routeResult.routes[0];
  }, [routeResult.routes, selectedRouteId]);

  useEffect(() => {
    if (routeResult.routes.length > 0) {
      if (!selectedRouteId || !routeResult.routes.some((r) => r.id === selectedRouteId)) {
        setSelectedRouteId(routeResult.routes[0].id);
      }
    } else {
      setSelectedRouteId(null);
    }
  }, [routeResult.routes, selectedRouteId]);

  // Track remaining distance and automatically recalculate if person walks off-route
  const progressSnapshot = useMemo(() => {
    if (!selectedRoute) return null;
    const snap = computeRouteProgress(
      building,
      selectedRoute,
      locationEstimate,
      prevProgressMetersRef.current
    );
    return snap;
  }, [building, selectedRoute, locationEstimate]);

  useEffect(() => {
    if (!selectedRoute || !progressSnapshot) return;
    prevProgressMetersRef.current = progressSnapshot.progressMeters;

    // Recalculate from nearest walkable node if user moved onto another corridor/floor off the active route
    if (
      !progressSnapshot.onRoute &&
      snappedToGraph.snappedNodeId &&
      snappedToGraph.snappedNodeId !== routeOriginNodeId
    ) {
      prevProgressMetersRef.current = 0;
      setRouteOriginNodeId(snappedToGraph.snappedNodeId);
    }
  }, [selectedRoute, progressSnapshot, snappedToGraph.snappedNodeId, routeOriginNodeId]);

  // Move person by metric delta (dx, dy) obeying walls, doorways, corridors, and U-shaped stairs
  const movePersonByDelta = useCallback(
    (dx: number, dy: number) => {
      if (arrivedRef.current) return;
      if (Math.abs(dx) < 1e-5 && Math.abs(dy) < 1e-5) return;
      setPerson((prev) => {
        if (arrivedRef.current) return prev;
        const res = stepPersonWithStairs(building, prev, dx, dy);
        if (res.blockedByWall) {
          setWallBlockedNotice(
            res.notice ?? 'Blocked by wall — follow corridors, doors, or stairs.'
          );
          if (wallTimerRef.current) window.clearTimeout(wallTimerRef.current);
          wallTimerRef.current = window.setTimeout(() => setWallBlockedNotice(null), 1800);
        }
        if (!res.moved) return prev;
        setStartRoomId('custom');
        setStartFloorId(res.state.floorId);
        if (res.state.floorId !== prev.floorId) {
          setSelectedFloorId(res.state.floorId);
        }
        if (
          routeActiveRef.current &&
          destinationRoomRef.current &&
          hasArrivedAtDestination(destinationRoomRef.current, res.state)
        ) {
          arrivedRef.current = true;
          pressedKeysRef.current.clear();
          setIsMovingKey(false);
        }
        return res.state;
      });
    },
    [building]
  );

  // Continuous keyboard movement (WASD / Arrow keys)
  const pressedKeysRef = useRef<Set<string>>(new Set());

  // End tour when person reaches the interior destination point
  useEffect(() => {
    if (!routeActive || !destinationRoom) return;
    if (!hasArrivedAtDestination(destinationRoom, person)) return;

    arrivedRef.current = true;
    pressedKeysRef.current.clear();
    setIsMovingKey(false);
    setWallBlockedNotice(null);
    setArrivedDestination(destinationRoom);
    setRouteActive(false);
    setSelectedRouteId(null);
  }, [routeActive, destinationRoom, person]);

  useEffect(() => {
    const moveKeys = new Set([
      'KeyW',
      'KeyA',
      'KeyS',
      'KeyD',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
    ]);

    const isTextInputFocused = () => {
      const el = document.activeElement;
      if (!el) return false;
      const tag = el.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
      if (el.getAttribute('role') === 'separator') return true;
      return false;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!moveKeys.has(e.code) || isTextInputFocused() || arrivedRef.current) return;
      e.preventDefault();
      pressedKeysRef.current.add(e.code);
      setIsMovingKey(true);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (pressedKeysRef.current.has(e.code)) {
        pressedKeysRef.current.delete(e.code);
        if (pressedKeysRef.current.size === 0) setIsMovingKey(false);
      }
    };

    const onBlur = () => {
      pressedKeysRef.current.clear();
      setIsMovingKey(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  useEffect(() => {
    if (!isMovingKey) return;
    let last = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const keys = pressedKeysRef.current;

      let vx = 0;
      let vy = 0;
      if (keys.has('KeyW') || keys.has('ArrowUp')) vy += 1;
      if (keys.has('KeyS') || keys.has('ArrowDown')) vy -= 1;
      if (keys.has('KeyD') || keys.has('ArrowRight')) vx += 1;
      if (keys.has('KeyA') || keys.has('ArrowLeft')) vx -= 1;

      if (vx !== 0 || vy !== 0) {
        const len = Math.hypot(vx, vy);
        const speedMps = 4.0;
        movePersonByDelta((vx / len) * speedMps * dt, (vy / len) * speedMps * dt);
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isMovingKey, movePersonByDelta]);

  // Visible elevator ride animation moving cab and person together between any served floors
  const activeElevatorTx = person.elevatorTransition;
  const isRidingElevator = Boolean(activeElevatorTx);
  const elevatorSpanMeters = activeElevatorTx
    ? Math.abs(activeElevatorTx.toZ - activeElevatorTx.fromZ)
    : 4;
  useEffect(() => {
    if (!isRidingElevator) return;
    const startTs = performance.now();
    const floorSpan = Math.max(1, elevatorSpanMeters / 4);
    const durationMs = reducedMotion ? 550 + floorSpan * 240 : 950 + floorSpan * 520;
    let rafId = 0;

    const tick = (now: number) => {
      const t = Math.min(1, (now - startTs) / durationMs);
      // Smooth ease-in-out
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

      setPerson((prev) => {
        const et = prev.elevatorTransition;
        if (!et) return prev;
        if (t >= 1) {
          const conn = building.connectors.find((c) => c.id === et.connectorId);
          const landing = conn?.landings.find((l) => l.floorId === et.toFloorId);
          const targetFloor = getFloorById(building.floors, et.toFloorId);
          const finalZ = targetFloor?.elevationMeters ?? et.toZ;
          const finalX = landing?.point.x ?? prev.x;
          const finalY = landing?.point.y ?? prev.y;

          setStartFloorId(et.toFloorId);
          setStartRoomId('custom');
          setSelectedFloorId(et.toFloorId);
          if (landing?.nodeId) {
            setRouteOriginNodeId(landing.nodeId);
            prevProgressMetersRef.current = 0;
          }

          return {
            x: finalX,
            y: finalY,
            z: finalZ,
            floorId: et.toFloorId,
            headingRad: -Math.PI / 2,
            stairTransition: undefined,
            elevatorTransition: undefined,
          };
        }

        const currentZ = Number((et.fromZ + (et.toZ - et.fromZ) * eased).toFixed(3));
        return {
          ...prev,
          z: currentZ,
          elevatorTransition: {
            ...et,
            progress: eased,
            elevationMeters: currentZ,
          },
        };
      });

      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isRidingElevator, elevatorSpanMeters, building, reducedMotion]);

  const handleStartElevatorRide = (targetFloorId: string) => {
    if (arrivedRef.current || !nearbyElevator || person.elevatorTransition || person.stairTransition) return;
    const fromFloor = getFloorById(building.floors, person.floorId);
    const toFloor = getFloorById(building.floors, targetFloorId);
    if (!fromFloor || !toFloor) return;

    const xs = nearbyElevator.connector.footprint.map((p) => p.x);
    const ys = nearbyElevator.connector.footprint.map((p) => p.y);
    const cabX = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cabY = (Math.min(...ys) + Math.max(...ys)) / 2;

    setPerson({
      x: cabX,
      y: cabY,
      z: fromFloor.elevationMeters,
      floorId: fromFloor.id,
      headingRad: -Math.PI / 2,
      stairTransition: undefined,
      elevatorTransition: {
        connectorId: nearbyElevator.connector.id,
        connectorName: nearbyElevator.connector.name,
        fromFloorId: fromFloor.id,
        toFloorId: toFloor.id,
        fromZ: fromFloor.elevationMeters,
        toZ: toFloor.elevationMeters,
        elevationMeters: fromFloor.elevationMeters,
        progress: 0,
      },
    });
  };

  // Switch start floor -> place person at first named room on that floor
  const handleSelectStartFloor = (floorId: string) => {
    arrivedRef.current = false;
    setArrivedDestination(null);
    setStartFloorId(floorId);
    const fl = getFloorById(building.floors, floorId);
    const roomsOnFloor = building.rooms.filter((r) => r.floorId === floorId);
    const preferred =
      roomsOnFloor.find((r) => r.id === 'poi-entrance') ?? roomsOnFloor[0];
    if (preferred) {
      setStartRoomId(preferred.id);
      setPerson({
        x: preferred.doorPoint.x,
        y: preferred.doorPoint.y,
        z: fl?.elevationMeters ?? 0,
        floorId,
        headingRad: Math.PI / 2,
        stairTransition: undefined,
        elevatorTransition: undefined,
      });
      setSelectedFloorId(floorId);
      setRouteOriginNodeId(preferred.doorNodeId);
      prevProgressMetersRef.current = 0;
    }
  };

  // Select named start location on start floor
  const handleSelectStartRoom = (roomId: string) => {
    const room = building.rooms.find((r) => r.id === roomId);
    if (!room) return;
    arrivedRef.current = false;
    setArrivedDestination(null);
    const fl = getFloorById(building.floors, room.floorId);
    setStartRoomId(room.id);
    setStartFloorId(room.floorId);
    setPerson({
      x: room.doorPoint.x,
      y: room.doorPoint.y,
      z: fl?.elevationMeters ?? 0,
      floorId: room.floorId,
      headingRad: Math.PI / 2,
      stairTransition: undefined,
      elevatorTransition: undefined,
    });
    setSelectedFloorId(room.floorId);
    setRouteOriginNodeId(room.doorNodeId);
    prevProgressMetersRef.current = 0;
  };

  const startDestinationTour = (room: RoomPOI) => {
    setDestinationRoom(room);
    setDestFloorFilter(room.floorId);
    setSelectedRouteId(null);
    prevProgressMetersRef.current = 0;

    if (hasArrivedAtDestination(room, person)) {
      arrivedRef.current = true;
      pressedKeysRef.current.clear();
      setIsMovingKey(false);
      setArrivedDestination(room);
      setRouteActive(false);
      return;
    }

    arrivedRef.current = false;
    setArrivedDestination(null);
    const originNode = snappedToGraph.snappedNodeId ?? routeOriginNodeId;
    setRouteOriginNodeId(originNode);
    setRouteActive(true);
  };

  const handleFindRoute = () => {
    if (!destinationRoom) return;
    startDestinationTour(destinationRoom);
    setSelectedFloorId(person.floorId);
  };

  const handleReset = () => {
    arrivedRef.current = false;
    pressedKeysRef.current.clear();
    setIsMovingKey(false);
    setArrivedDestination(null);
    setWallBlockedNotice(null);
    setPerson(INITIAL_PERSON);
    setStartFloorId(INITIAL_PERSON.floorId);
    setStartRoomId('poi-entrance');
    setDestFloorFilter('all');
    setDestinationRoom(null);
    setRouteActive(false);
    setSelectedRouteId(null);
    setRouteOriginNodeId(building.defaultStartNodeId);
    setSelectedFloorId(INITIAL_PERSON.floorId);
    prevProgressMetersRef.current = 0;
  };

  const startSplitResize = (e: React.PointerEvent) => {
    e.preventDefault();
    isResizingRef.current = true;
    const onMove = (ev: PointerEvent) => {
      if (!isResizingRef.current || !splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setSplitPercent(Math.max(32, Math.min(68, pct)));
    };
    const onUp = () => {
      isResizingRef.current = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startFloorRooms = useMemo(
    () => building.rooms.filter((r) => r.floorId === startFloorId),
    [building.rooms, startFloorId]
  );

  const personFloor = getFloorById(building.floors, person.floorId);
  const validationErrors = validationIssues.filter((i) => i.severity === 'error');

  return (
    <div className={`app-shell ${reducedMotion ? 'is-reduced-motion' : ''}`}>
      <a href="#main-views" className="skip-link">
        Skip to 3D and 2D maps
      </a>

      {/* Slim Header */}
      <header className="app-header">
        <div className="brand-cluster">
          <div className="brand-mark" aria-hidden="true">
            <Compass size={18} />
          </div>
          <div className="brand-title-row">
            <h1 className="brand-name">INTRANAV</h1>
            <span className="demo-building-badge" title={building.dataNotice}>
              Demo Building · Sample Data
            </span>
          </div>
        </div>

        <div className="header-status-group">
          <span className="live-pos-pill" aria-live="polite">
            {person.elevatorTransition ? (
              <>
                Elevator:{' '}
                <strong>
                  {getFloorById(building.floors, person.elevatorTransition.fromFloorId)?.name} →{' '}
                  {getFloorById(building.floors, person.elevatorTransition.toFloorId)?.name}
                </strong>{' '}
                · z = {person.z.toFixed(1)} m
              </>
            ) : person.stairTransition ? (
              <>
                <strong>
                  {getFloorById(building.floors, person.stairTransition.fromFloorId)?.name} →{' '}
                  {getFloorById(building.floors, person.stairTransition.toFloorId)?.name}
                </strong>
                {Math.abs(person.z - person.stairTransition.zMid) <= 0.25 ? ' · halfway' : ' · on stairs'} · z ={' '}
                {person.z.toFixed(1)} m
              </>
            ) : (
              <>
                Person: <strong>{personFloor?.shortLabel}</strong> ({person.x.toFixed(1)} m,{' '}
                {person.y.toFixed(1)} m, z = {person.z.toFixed(1)} m)
              </>
            )}
          </span>

          <button
            type="button"
            className={`header-toggle-btn ${reducedMotion ? 'is-active' : ''}`}
            aria-pressed={reducedMotion}
            onClick={() => setReducedMotion((v) => !v)}
          >
            Reduced Motion
          </button>

          <button
            type="button"
            className="header-toggle-btn"
            onClick={() => infoDialogRef.current?.showModal()}
          >
            <Info size={14} aria-hidden="true" />
            <span>Coords &amp; Info</span>
          </button>
        </div>
      </header>

      {validationErrors.length > 0 && (
        <div className="validation-alert" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>Data error: {validationErrors[0].message}</span>
        </div>
      )}

      {/* Compact Top Control Bar */}
      <section className="top-controls-bar" aria-label="Route selection">
        <div className="controls-row">
          {/* Start Floor + Start Location */}
          <div className="control-group">
            <label htmlFor="start-floor-select" className="compact-label">
              Start
            </label>
            <div className="paired-inputs">
              <select
                id="start-floor-select"
                aria-label="Start floor"
                className="floor-select"
                value={startFloorId}
                onChange={(e) => handleSelectStartFloor(e.target.value)}
              >
                {building.floors.map((fl) => (
                  <option key={fl.id} value={fl.id}>
                    {fl.shortLabel} ({fl.elevationMeters}m)
                  </option>
                ))}
              </select>

              <select
                id="start-room-select"
                aria-label="Start location"
                className="room-select"
                value={startRoomId}
                onChange={(e) => handleSelectStartRoom(e.target.value)}
              >
                {startRoomId === 'custom' && (
                  <option value="custom">
                    Map Point ({person.x.toFixed(1)}m, {person.y.toFixed(1)}m)
                  </option>
                )}
                {startFloorRooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Destination Floor + Searchable Destination */}
          <div className="control-group control-group-dest">
            <label htmlFor="dest-floor-select" className="compact-label">
              Destination
            </label>
            <div className="paired-inputs">
              <select
                id="dest-floor-select"
                aria-label="Filter destination floor"
                className="floor-select"
                value={destFloorFilter}
                onChange={(e) => setDestFloorFilter(e.target.value)}
              >
                <option value="all">All Floors</option>
                {building.floors.map((fl) => (
                  <option key={fl.id} value={fl.id}>
                    {fl.shortLabel} ({fl.elevationMeters}m)
                  </option>
                ))}
              </select>

              <DestinationSearch
                building={building}
                floorFilterId={destFloorFilter}
                selectedDestination={destinationRoom}
                excludeRoomId={startRoomId !== 'custom' ? startRoomId : undefined}
                onSelectDestination={(room) => startDestinationTour(room)}
                onClearDestination={() => {
                  arrivedRef.current = false;
                  setArrivedDestination(null);
                  setDestinationRoom(null);
                  setRouteActive(false);
                  setSelectedRouteId(null);
                }}
              />

              {!destinationRoom && featuredRoom && (
                <button
                  type="button"
                  className="example-dest-chip"
                  onClick={() => startDestinationTour(featuredRoom)}
                >
                  Example: Room 202
                </button>
              )}
            </div>
          </div>

          {/* Primary Actions */}
          <div className="control-actions">
            <button
              type="button"
              className="btn-primary"
              disabled={!destinationRoom}
              onClick={handleFindRoute}
            >
              <Navigation size={14} aria-hidden="true" />
              <span>Find Route</span>
            </button>

            <button
              type="button"
              className="btn-secondary"
              onClick={handleReset}
              title="Reset to Main Entrance and clear destination"
            >
              <RotateCcw size={14} aria-hidden="true" />
              <span>Reset</span>
            </button>
          </div>
        </div>

        {/* Arrival Status Banner (shown when tour ends inside destination) */}
        {arrivedDestination && (
          <div className="routes-strip" aria-label="Tour completed">
            <div className="arrival-banner" role="status" aria-live="polite">
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>
                <strong>You’ve arrived</strong> at {arrivedDestination.name}
              </span>
            </div>
          </div>
        )}

        {/* Route Choices Strip (only shown when route is active) */}
        {routeActive && destinationRoom && (
          <div className="routes-strip" aria-label="Computed routes">
            {routeResult.blockedReason ? (
              <div className="blocked-inline-msg" role="alert">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>{routeResult.blockedReason}</span>
              </div>
            ) : (
              <>
                <div className="routes-pills" role="radiogroup" aria-label="Route choices">
                  {routeResult.routes.map((route) => {
                    const isSelected = selectedRoute?.id === route.id;
                    const floorStr = route.floorsCrossed
                      .map((fid) => getFloorById(building.floors, fid)?.shortLabel ?? fid)
                      .join(' → ');
                    const viaStr =
                      route.connectorsUsed.length > 0
                        ? route.connectorsUsed.map((c) => c.name).join(', ')
                        : 'Same floor corridor';

                    return (
                      <button
                        key={route.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        className={`route-pill ${isSelected ? 'is-selected' : ''}`}
                        onClick={() => {
                          setSelectedRouteId(route.id);
                          prevProgressMetersRef.current = 0;
                        }}
                      >
                        <span className="route-pill-top">
                          <span
                            className={`line-swatch pattern-${route.linePattern} rank-${route.rank}`}
                            aria-hidden="true"
                          />
                          <strong>{route.rank === 0 ? 'SHORTEST' : route.badge}</strong>
                          <span className="route-pill-dist">
                            {route.totalMeters.toFixed(1)} m · ~{Math.max(1, Math.round(route.estimatedSeconds))}s
                          </span>
                        </span>
                        <span className="route-pill-meta">
                          Floors {floorStr} · {viaStr}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {selectedRoute && progressSnapshot && (
                  <div className="remaining-pill" aria-live="polite">
                    <span>
                      To <strong>{destinationRoom.code}</strong>:{' '}
                      <strong>{progressSnapshot.remainingTotalMeters.toFixed(1)} m</strong> left
                      {!progressSnapshot.onRoute && ' (recalculating)'}
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>

      {/* Main Side-by-Side 3D + 2D Views */}
      <main id="main-views" className="dual-viewports-area" tabIndex={-1}>
        <div className="mobile-view-switcher" role="tablist" aria-label="Switch between 3D and 2D views">
          <button
            type="button"
            role="tab"
            aria-selected={mobilePanel === '3d'}
            className={`mobile-tab-btn ${mobilePanel === '3d' ? 'is-active' : ''}`}
            onClick={() => setMobilePanel('3d')}
          >
            <Box size={15} aria-hidden="true" />
            <span>3D Building</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobilePanel === '2d'}
            className={`mobile-tab-btn ${mobilePanel === '2d' ? 'is-active' : ''}`}
            onClick={() => setMobilePanel('2d')}
          >
            <MapIcon size={15} aria-hidden="true" />
            <span>2D Floor Map</span>
          </button>
        </div>

        <div
          ref={splitContainerRef}
          className={`split-view-container mobile-show-${mobilePanel}`}
          style={{ '--left-split': `${splitPercent}%` } as React.CSSProperties}
        >
          <div className="split-pane split-left">
            <Building3DView
              building={building}
              destinationRoom={destinationRoom}
              locationEstimate={locationEstimate}
              cameraFollow={cameraFollow}
              onToggleCameraFollow={() => setCameraFollow((v) => !v)}
              reducedMotion={reducedMotion}
              isMoving={isMovingKey}
              onMoveByDelta={movePersonByDelta}
              nearbyElevator={nearbyElevator}
              onUseElevatorFloor={handleStartElevatorRide}
              wallBlockedNotice={wallBlockedNotice}
              movementDisabled={Boolean(arrivedDestination)}
            />
          </div>

          <div
            className="split-divider"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize 3D and 2D views"
            tabIndex={0}
            onPointerDown={startSplitResize}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') setSplitPercent((p) => Math.max(32, p - 4));
              if (e.key === 'ArrowRight') setSplitPercent((p) => Math.min(68, p + 4));
            }}
          />

          <div className="split-pane split-right">
            <FloorMap2D
              building={building}
              selectedFloorId={selectedFloorId}
              onSelectFloor={setSelectedFloorId}
              routes={routeResult.routes}
              selectedRouteId={selectedRoute?.id ?? null}
              onSelectRoute={(rid) => {
                setSelectedRouteId(rid);
                prevProgressMetersRef.current = 0;
              }}
              destinationRoom={destinationRoom}
              onSelectDestination={(room) => startDestinationTour(room)}
              locationEstimate={locationEstimate}
              connectorAvailability={{}}
              reducedMotion={reducedMotion}
            />
          </div>
        </div>
      </main>

      {/* Coordinate System & Data Notice Modal */}
      <dialog ref={infoDialogRef} className="info-dialog" aria-labelledby="info-dialog-title">
        <div className="dialog-header">
          <h2 id="info-dialog-title">INTRANAV Coordinates &amp; Demo Data</h2>
          <form method="dialog">
            <button type="submit" className="icon-close-btn" aria-label="Close dialog">
              <X size={18} aria-hidden="true" />
            </button>
          </form>
        </div>

        <div className="dialog-body">
          <h3>Demo Building / Sample Data</h3>
          <p>{building.dataNotice}</p>

          <h3>Shared Local Metric Coordinate System</h3>
          <ul>
            <li><strong>Units:</strong> meters (`m`)</li>
            <li><strong>Origin (0, 0, 0):</strong> {building.coordinateSystemDoc.originDescription}</li>
            <li><strong>x:</strong> {building.coordinateSystemDoc.xAxis}</li>
            <li><strong>y:</strong> {building.coordinateSystemDoc.yAxis}</li>
            <li><strong>z:</strong> {building.coordinateSystemDoc.zAxis}</li>
          </ul>

          <h3>Controls</h3>
          <ul>
            <li>Use <strong>W/A/S/D</strong> or <strong>Arrow keys</strong> (or the on-screen pad) to walk the person along corridors and through doorways.</li>
            <li>When near stairs or the elevator, use the <strong>Up / Down</strong> floor buttons to move between floors.</li>
            <li>Drag the <strong>2D Floor Map</strong> to pan, scroll to zoom, or click a room to set it as your destination.</li>
          </ul>
        </div>

        <div className="dialog-footer">
          <form method="dialog">
            <button type="submit" className="btn-primary">Close</button>
          </form>
        </div>
      </dialog>
    </div>
  );
}

export default App;
