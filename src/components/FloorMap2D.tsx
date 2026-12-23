import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Accessibility,
  ArrowUpDown,
  Maximize2,
  Minus,
  Plus,
  RotateCcw,
  AlertTriangle,
  Footprints,
} from 'lucide-react';
import type {
  Building,
  LocationEstimate,
  RoomPOI,
  Route,
} from '../types/navigation';
import { buildingToSvg, getFloorById, getRoomDestinationPoint, isPointInPolygon } from '../engine/coordinates';
import { getStairLayout } from '../engine/snapping';

interface FloorMap2DProps {
  building: Building;
  selectedFloorId: string;
  onSelectFloor: (floorId: string) => void;
  routes: Route[];
  selectedRouteId: string | null;
  onSelectRoute: (routeId: string) => void;
  destinationRoom: RoomPOI | null;
  onSelectDestination: (room: RoomPOI) => void;
  locationEstimate: LocationEstimate;
  connectorAvailability: Record<string, boolean>;
  reducedMotion?: boolean;
}

const PX_PER_METER = 18;
const MAP_PAD = 34;

export const FloorMap2D: React.FC<FloorMap2DProps> = ({
  building,
  selectedFloorId,
  onSelectFloor,
  routes,
  selectedRouteId,
  onSelectRoute,
  destinationRoom,
  onSelectDestination,
  locationEstimate,
  connectorAvailability,
}) => {
  const floor = useMemo(
    () => getFloorById(building.floors, selectedFloorId) ?? building.floors[0],
    [building.floors, selectedFloorId]
  );

  const baseWidth = (building.bounds.maxX - building.bounds.minX) * PX_PER_METER + MAP_PAD * 2;
  const baseHeight = (building.bounds.maxY - building.bounds.minY) * PX_PER_METER + MAP_PAD * 2;

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const stageRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.18 : -0.18;
      setZoom((z) => Math.max(0.8, Math.min(3, Number((z + delta).toFixed(2)))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);
  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  const nodeMap = useMemo(() => new Map(building.nodes.map((n) => [n.id, n])), [building.nodes]);
  const selectedRoute = useMemo(
    () => routes.find((r) => r.id === selectedRouteId) ?? routes[0] ?? null,
    [routes, selectedRouteId]
  );

  const toSvg = (x: number, y: number) =>
    buildingToSvg({ x, y }, building.bounds, PX_PER_METER, MAP_PAD);

  const polyPoints = (poly: Array<{ x: number; y: number }>) =>
    poly
      .map((p) => {
        const s = toSvg(p.x, p.y);
        return `${s.x.toFixed(1)},${s.y.toFixed(1)}`;
      })
      .join(' ');

  const fitToRoute = () => {
    if (!selectedRoute) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    const floorNodes = selectedRoute.nodeIds
      .map((id) => nodeMap.get(id))
      .filter((n): n is NonNullable<typeof n> => Boolean(n && n.floorId === floor.id));
    if (floorNodes.length === 0) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    const xs = floorNodes.map((n) => toSvg(n.x, n.y).x);
    const ys = floorNodes.map((n) => toSvg(n.x, n.y).y);
    const minX = Math.min(...xs) - 50;
    const maxX = Math.max(...xs) + 50;
    const minY = Math.min(...ys) - 50;
    const maxY = Math.max(...ys) + 50;
    const spanW = Math.max(140, maxX - minX);
    const spanH = Math.max(120, maxY - minY);
    const nextZoom = Math.max(1, Math.min(2.4, Math.min(baseWidth / spanW, baseHeight / spanH)));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    setZoom(Number(nextZoom.toFixed(2)));
    setPan({
      x: (baseWidth / 2 - cx) * nextZoom,
      y: (baseHeight / 2 - cy) * nextZoom,
    });
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  useEffect(() => {
    // Keep view framed when floor changes if zoomed out
    if (zoom === 1) {
      setPan({ x: 0, y: 0 });
    }
  }, [selectedFloorId, zoom]);

  const floorRooms = useMemo(
    () => building.rooms.filter((r) => r.floorId === floor.id),
    [building.rooms, floor.id]
  );

  // Extract segments per route on the currently selected floor
  const getRouteSegmentsOnFloor = (route: Route, targetFloorId: string) => {
    const segments: Array<Array<{ x: number; y: number }>> = [];
    let currentPoly: Array<{ x: number; y: number }> = [];

    for (let i = 0; i < route.nodeIds.length; i++) {
      const node = nodeMap.get(route.nodeIds[i]);
      if (!node) continue;
      if (node.floorId === targetFloorId) {
        currentPoly.push({ x: node.x, y: node.y });
      } else {
        if (currentPoly.length >= 2) segments.push(currentPoly);
        currentPoly = [];
      }
    }
    if (currentPoly.length >= 2) segments.push(currentPoly);
    return segments;
  };

  // Scale bar calibrated to current zoom (e.g. 5 m or 10 m)
  const scaleMeters = zoom >= 1.6 ? 5 : 10;
  const scaleBarPx = scaleMeters * PX_PER_METER * zoom;

  const userSvg = toSvg(locationEstimate.snappedX, locationEstimate.snappedY);
  const headingDegSvg = (-locationEstimate.headingRad * 180) / Math.PI;
  const userOnSelectedFloor = locationEstimate.floorId === floor.id;

  return (
    <section aria-label="2D Floor Map View" className="viewport-panel viewport-2d">
      <div className="viewport-header">
        <div className="viewport-title-group">
          <span className="viewport-eyebrow">2D Floor Map</span>
          <span className="viewport-subtitle">
            <strong>{floor.name}</strong> · Elevation {floor.elevationMeters} m ·{' '}
            {building.bounds.maxX}×{building.bounds.maxY} m
          </span>
        </div>

        <div className="viewport-toolbar" role="toolbar" aria-label="2D map controls">
          <button
            type="button"
            className="tool-chip"
            onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
            aria-label="Zoom in 2D map"
            title="Zoom in"
          >
            <Plus size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tool-chip"
            onClick={() => setZoom((z) => Math.max(0.8, Number((z - 0.25).toFixed(2))))}
            aria-label="Zoom out 2D map"
            title="Zoom out"
          >
            <Minus size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tool-chip"
            onClick={fitToRoute}
            title="Fit selected route on this floor"
          >
            <Maximize2 size={14} aria-hidden="true" />
            <span>Fit Route</span>
          </button>
          <button
            type="button"
            className="tool-chip"
            onClick={resetView}
            title="Reset map zoom and pan"
          >
            <RotateCcw size={14} aria-hidden="true" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {/* Prominent Floor Switcher */}
      <div className="floor-switcher-bar" role="tablist" aria-label="Select building floor">
        {[...building.floors]
          .sort((a, b) => a.levelOrder - b.levelOrder)
          .map((fl) => {
            const isSelected = fl.id === floor.id;
            const hasUser = locationEstimate.floorId === fl.id;
            const onRoute = selectedRoute?.floorsCrossed.includes(fl.id) ?? false;
            return (
              <button
                key={fl.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`floor-chip ${isSelected ? 'is-selected' : ''} ${onRoute ? 'has-route' : ''}`}
                onClick={() => onSelectFloor(fl.id)}
              >
                <span className="floor-chip-code">{fl.shortLabel}</span>
                <span className="floor-chip-meta">
                  <span className="floor-chip-name">{fl.name}</span>
                  <span className="floor-chip-elev">{fl.elevationMeters} m</span>
                </span>
                {hasUser && (
                  <span className="floor-badge-you" title="Current user floor">
                    YOU
                  </span>
                )}
              </button>
            );
          })}
      </div>

      {/* Interactive SVG Map Surface */}
      <div
        ref={stageRef}
        className="map2d-stage"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button, g[role="button"]')) return;
          dragRef.current = {
            active: true,
            startX: e.clientX,
            startY: e.clientY,
            origX: pan.x,
            origY: pan.y,
          };
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!dragRef.current.active) return;
          const dx = e.clientX - dragRef.current.startX;
          const dy = e.clientY - dragRef.current.startY;
          setPan({
            x: dragRef.current.origX + dx,
            y: dragRef.current.origY + dy,
          });
        }}
        onPointerUp={() => {
          dragRef.current.active = false;
        }}
        onPointerCancel={() => {
          dragRef.current.active = false;
        }}
      >
        <svg
          ref={svgRef}
          className="map2d-svg"
          viewBox={`0 0 ${baseWidth} ${baseHeight}`}
          role="img"
          aria-label={`2D architectural floor plan of ${floor.name}`}
        >
          <defs>
            <pattern id="atrium-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="8" stroke="#94a3b8" strokeWidth="1.2" opacity="0.45" />
            </pattern>
            <marker
              id="route-arrow"
              viewBox="0 0 10 10"
              refX="6"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 9 5 L 0 9 z" fill="#1d4ed8" />
            </marker>
          </defs>

          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
            {/* Building outer footprint */}
            <polygon
              points={polyPoints(floor.geometry.footprint)}
              fill="#f8fafc"
              stroke="#334155"
              strokeWidth={3}
            />

            {/* Rooms & Landmarks */}
            {floorRooms.map((room) => {
              const isDest = destinationRoom?.id === room.id;
              const lp = toSvg(room.labelPoint.x, room.labelPoint.y);
              const dp = toSvg(room.doorPoint.x, room.doorPoint.y);
              const fill = isDest
                ? '#fff7ed'
                : room.category === 'lab'
                  ? '#eff6ff'
                  : room.category === 'entrance'
                    ? '#ecfdf5'
                    : room.category === 'service'
                      ? '#fefce8'
                      : '#f1f5f9';
              const stroke = isDest ? '#ea580c' : '#94a3b8';

              return (
                <g
                  key={room.id}
                  className="svg-room-group"
                  role="button"
                  tabIndex={0}
                  aria-label={`Select ${room.name}`}
                  onClick={() => onSelectDestination(room)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectDestination(room);
                    }
                  }}
                >
                  <polygon
                    points={polyPoints(room.polygon)}
                    fill={fill}
                    stroke={isDest ? stroke : room.destinationPoint ? 'none' : stroke}
                    strokeWidth={isDest ? 2.6 : 1.3}
                  />
                  {/* Door threshold tick */}
                  <circle
                    cx={dp.x}
                    cy={dp.y}
                    r={3.5}
                    fill={isDest ? '#ea580c' : '#1d4ed8'}
                    stroke="#ffffff"
                    strokeWidth={1.2}
                  />
                  <text
                    x={lp.x}
                    y={lp.y - 5}
                    textAnchor="middle"
                    className={`svg-room-code ${isDest ? 'is-dest' : ''}`}
                  >
                    {room.code}
                  </text>
                  {(() => {
                    const xs = room.polygon.map((p) => p.x);
                    const roomWidthM = Math.max(...xs) - Math.min(...xs);
                    const isNarrow = roomWidthM < 6.5;
                    const shortSub = room.name
                      .replace(/^Room\s+\w+\s+·\s+/, '')
                      .replace(/^Floor\s+\d+\s+/, '')
                      .replace(/\s+Overlook$/, '')
                      .replace(/^East Courtyard\s+/, '');
                    const labelText = isNarrow ? shortSub.slice(0, 15) : shortSub.slice(0, 26);
                    return (
                      <text
                        x={lp.x}
                        y={lp.y + 11}
                        textAnchor="middle"
                        className="svg-room-sub"
                        style={isNarrow ? { fontSize: '8.8px' } : undefined}
                      >
                        {labelText}
                      </text>
                    );
                  })()}
                </g>
              );
            })}

            {/* Walkable corridors */}
            {floor.geometry.walkableAreas.map((walk) => (
              <polygon
                key={walk.id}
                points={polyPoints(walk.polygon)}
                fill="#ffffff"
                stroke="#e2e8f0"
                strokeWidth={1}
                pointerEvents="none"
              />
            ))}

            {/* Obstacles / Atrium void */}
            {floor.geometry.obstacles.map((obs) => {
              const isVoid = obs.id.includes('atrium');
              return (
                <polygon
                  key={obs.id}
                  points={polyPoints(obs.polygon)}
                  fill={isVoid ? 'url(#atrium-hatch)' : '#cbd5e1'}
                  stroke="#64748b"
                  strokeWidth={1.2}
                />
              );
            })}

            {/* Structural walls with openings */}
            {floor.geometry.walls.map((wall) => {
              const dx = wall.end.x - wall.start.x;
              const dy = wall.end.y - wall.start.y;
              const len = Math.hypot(dx, dy);
              if (len < 0.05) return null;
              const ux = dx / len;
              const uy = dy / len;
              const openings = [...(wall.openings ?? [])].sort(
                (a, b) => a.offsetMeters - b.offsetMeters
              );
              const segments: Array<{ s: number; e: number }> = [];
              let cursor = 0;
              for (const op of openings) {
                if (op.offsetMeters > cursor) segments.push({ s: cursor, e: op.offsetMeters });
                cursor = Math.min(len, op.offsetMeters + op.widthMeters);
              }
              if (cursor < len) segments.push({ s: cursor, e: len });

              const doorSymbols = openings
                .filter((op) => op.kind === 'door')
                .map((op) => {
                  const sM = op.offsetMeters;
                  const eM = Math.min(len, op.offsetMeters + op.widthMeters);
                  const midM = (sM + eM) / 2;
                  const midX = wall.start.x + ux * midM;
                  const midY = wall.start.y + uy * midM;
                  const n1x = -uy;
                  const n1y = ux;
                  const insideN1 = floorRooms.some(
                    (r) =>
                      r.category !== 'entrance' &&
                      r.category !== 'landmark' &&
                      isPointInPolygon({ x: midX + n1x * 0.5, y: midY + n1y * 0.5 }, r.polygon)
                  );
                  const insideN2 = floorRooms.some(
                    (r) =>
                      r.category !== 'entrance' &&
                      r.category !== 'landmark' &&
                      isPointInPolygon({ x: midX - n1x * 0.5, y: midY - n1y * 0.5 }, r.polygon)
                  );
                  const nx = !insideN1 && insideN2 ? -n1x : n1x;
                  const ny = !insideN1 && insideN2 ? -n1y : n1y;

                  const opStart = { x: wall.start.x + ux * sM, y: wall.start.y + uy * sM };
                  const opEnd = { x: wall.start.x + ux * eM, y: wall.start.y + uy * eM };
                  const leafMeters = Math.min(1.15, Math.max(0.75, (eM - sM) * 0.8));
                  const openTip = { x: opStart.x + nx * leafMeters, y: opStart.y + ny * leafMeters };
                  const latchTip = { x: opStart.x + ux * leafMeters, y: opStart.y + uy * leafMeters };

                  const sSvg = toSvg(opStart.x, opStart.y);
                  const eSvg = toSvg(opEnd.x, opEnd.y);
                  const openSvg = toSvg(openTip.x, openTip.y);
                  const latchSvg = toSvg(latchTip.x, latchTip.y);
                  const rPx = Math.hypot(openSvg.x - sSvg.x, openSvg.y - sSvg.y);
                  const cross =
                    (openSvg.x - sSvg.x) * (latchSvg.y - sSvg.y) -
                    (openSvg.y - sSvg.y) * (latchSvg.x - sSvg.x);
                  const sweepFlag = cross > 0 ? 1 : 0;

                  return (
                    <g key={`${wall.id}-door-${op.id}`} pointerEvents="none">
                      {/* Clear doorway opening across wall/room edge */}
                      <line
                        x1={sSvg.x}
                        y1={sSvg.y}
                        x2={eSvg.x}
                        y2={eSvg.y}
                        stroke="#ffffff"
                        strokeWidth={5}
                      />
                      <line
                        x1={sSvg.x}
                        y1={sSvg.y}
                        x2={eSvg.x}
                        y2={eSvg.y}
                        stroke="#94a3b8"
                        strokeWidth={0.9}
                        strokeDasharray="2 2"
                      />
                      {/* Subtle swing sector + quarter-circle swing arc */}
                      <path
                        d={`M ${sSvg.x} ${sSvg.y} L ${openSvg.x} ${openSvg.y} A ${rPx} ${rPx} 0 0 ${sweepFlag} ${latchSvg.x} ${latchSvg.y} Z`}
                        fill="rgba(30, 41, 59, 0.06)"
                        stroke="none"
                      />
                      <path
                        d={`M ${openSvg.x} ${openSvg.y} A ${rPx} ${rPx} 0 0 ${sweepFlag} ${latchSvg.x} ${latchSvg.y}`}
                        fill="none"
                        stroke="#475569"
                        strokeWidth={1.1}
                        strokeDasharray="3 2"
                      />
                      {/* Open door leaf */}
                      <line
                        x1={sSvg.x}
                        y1={sSvg.y}
                        x2={openSvg.x}
                        y2={openSvg.y}
                        stroke="#9a3412"
                        strokeWidth={2.4}
                        strokeLinecap="round"
                      />
                    </g>
                  );
                });

              return (
                <React.Fragment key={wall.id}>
                  {segments.map((seg, idx) => {
                    const p1 = toSvg(wall.start.x + ux * seg.s, wall.start.y + uy * seg.s);
                    const p2 = toSvg(wall.start.x + ux * seg.e, wall.start.y + uy * seg.e);
                    return (
                      <line
                        key={`${wall.id}-${idx}`}
                        x1={p1.x}
                        y1={p1.y}
                        x2={p2.x}
                        y2={p2.y}
                        stroke="#1e293b"
                        strokeWidth={wall.id.includes('-ext-') ? 3.5 : 2.2}
                        strokeLinecap="square"
                      />
                    );
                  })}
                  {doorSymbols}
                </React.Fragment>
              );
            })}

            {/* Vertical Connectors (Elevator & Stairs) */}
            {building.connectors.map((conn) => {
              const isAvail =
                connectorAvailability[conn.id] !== undefined
                  ? connectorAvailability[conn.id]
                  : conn.available;
              const xs = conn.footprint.map((p) => p.x);
              const ys = conn.footprint.map((p) => p.y);
              const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
              const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
              const cSvg = toSvg(cx, cy);
              const landing = conn.landings.find((l) => l.floorId === floor.id);
              const lSvg = landing ? toSvg(landing.point.x, landing.point.y) : cSvg;

              return (
                <g key={conn.id}>
                  <polygon
                    points={polyPoints(conn.footprint)}
                    fill={!isAvail ? '#fee2e2' : conn.type === 'elevator' ? '#dbeafe' : '#e2e8f0'}
                    stroke={!isAvail ? '#dc2626' : conn.type === 'elevator' ? '#1d4ed8' : '#475569'}
                    strokeWidth={1.8}
                  />
                  {/* Stair treads pattern + U-turn divider */}
                  {conn.type === 'stairs' && (() => {
                    const layout = getStairLayout(conn);
                    const divStart = toSvg(layout.midX, layout.entryY);
                    const divEnd = toSvg(layout.midX, layout.turnY);
                    return (
                      <>
                        {[0.18, 0.34, 0.5, 0.66].map((t) => {
                          const sy = layout.entryY + (layout.turnY - layout.entryY) * t;
                          const a1 = toSvg(layout.lane1MinX, sy);
                          const b1 = toSvg(layout.lane1MaxX, sy);
                          const a2 = toSvg(layout.lane2MinX, sy);
                          const b2 = toSvg(layout.lane2MaxX, sy);
                          return (
                            <g key={t}>
                              <line x1={a1.x} y1={a1.y} x2={b1.x} y2={b1.y} stroke="#64748b" strokeWidth={1.2} />
                              <line x1={a2.x} y1={a2.y} x2={b2.x} y2={b2.y} stroke="#64748b" strokeWidth={1.2} />
                            </g>
                          );
                        })}
                        <line
                          x1={divStart.x}
                          y1={divStart.y}
                          x2={divEnd.x}
                          y2={divEnd.y}
                          stroke="#334155"
                          strokeWidth={1.8}
                        />
                      </>
                    );
                  })()}
                  <text x={cSvg.x} y={cSvg.y + 3} textAnchor="middle" className="svg-conn-label">
                    {conn.type === 'elevator' ? 'ELV' : 'STAIR'}
                    {!isAvail ? ' (CLOSED)' : ''}
                  </text>
                  <circle cx={lSvg.x} cy={lSvg.y} r={3} fill="#0f2942" />
                </g>
              );
            })}

            {/* Alternative routes (non-selected) rendered first */}
            {routes
              .filter((r) => r.id !== selectedRoute?.id)
              .map((route) => {
                const segs = getRouteSegmentsOnFloor(route, floor.id);
                const stroke = route.rank === 1 ? '#0f766e' : '#6d28d9';
                const dash = route.linePattern === 'dashed' ? '7 5' : '2 5';
                return segs.map((poly, idx) => (
                  <polyline
                    key={`${route.id}-${idx}`}
                    points={poly
                      .map((p) => {
                        const s = toSvg(p.x, p.y);
                        return `${s.x.toFixed(1)},${s.y.toFixed(1)}`;
                      })
                      .join(' ')}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={3.2}
                    strokeDasharray={dash}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={0.75}
                    className="svg-route-alt"
                    onClick={() => onSelectRoute(route.id)}
                  />
                ));
              })}

            {/* Selected dominant route on current floor */}
            {selectedRoute &&
              getRouteSegmentsOnFloor(selectedRoute, floor.id).map((poly, idx) => (
                <g key={`sel-${idx}`}>
                  <polyline
                    points={poly
                      .map((p) => {
                        const s = toSvg(p.x, p.y);
                        return `${s.x.toFixed(1)},${s.y.toFixed(1)}`;
                      })
                      .join(' ')}
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth={8}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <polyline
                    points={poly
                      .map((p) => {
                        const s = toSvg(p.x, p.y);
                        return `${s.x.toFixed(1)},${s.y.toFixed(1)}`;
                      })
                      .join(' ')}
                    fill="none"
                    stroke="#1d4ed8"
                    strokeWidth={4.8}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    markerEnd="url(#route-arrow)"
                  />
                </g>
              ))}

            {/* Destination Pin on current floor */}
            {destinationRoom && destinationRoom.floorId === floor.id && (() => {
              const destPt = getRoomDestinationPoint(destinationRoom);
              const dp = toSvg(destPt.x, destPt.y);
              return (
                <g transform={`translate(${dp.x}, ${dp.y})`} pointerEvents="none">
                  <circle r={9} fill="#ea580c" opacity={0.22} />
                  <circle r={5.5} fill="#ea580c" stroke="#ffffff" strokeWidth={2} />
                  <text y={-12} textAnchor="middle" className="svg-pin-label">
                    {destinationRoom.code}
                  </text>
                </g>
              );
            })()}

            {/* Human figure person marker (only on occupied floor, rotated by headingRad) */}
            {userOnSelectedFloor && (
              <g
                transform={`translate(${userSvg.x}, ${userSvg.y}) scale(1.2)`}
                aria-label="Current person location and facing direction"
              >
                <g transform={`rotate(${headingDegSvg})`}>
                  {/* Stride legs / feet */}
                  <path
                    d="M 1 -5.5 L 6.5 -3.8 L 6.5 -1.4 L 1 -2.4 Z"
                    fill="#0f2942"
                    stroke="#ffffff"
                    strokeWidth="1.2"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M -3.5 2.2 L 2.2 3.8 L 2.2 6.0 L -3.5 4.6 Z"
                    fill="#0f2942"
                    stroke="#ffffff"
                    strokeWidth="1.2"
                    strokeLinejoin="round"
                  />
                  {/* Shoulders, torso & arms reaching slightly forward (+x = front) */}
                  <path
                    d="M -3.2 -8.8 C -0.2 -9.4 3.8 -6.8 5.4 -4.2 L 2.6 -2.8 L 2.6 2.8 L 5.4 4.2 C 3.8 6.8 -0.2 9.4 -3.2 8.8 C -5.4 6.6 -6.2 3.2 -6.2 0 C -6.2 -3.2 -5.4 -6.6 -3.2 -8.8 Z"
                    fill="#ea580c"
                    stroke="#ffffff"
                    strokeWidth="1.6"
                    strokeLinejoin="round"
                  />
                  {/* Head */}
                  <circle
                    cx="1.4"
                    cy="0"
                    r="4.7"
                    fill="#fde68a"
                    stroke="#0f2942"
                    strokeWidth="1.3"
                  />
                  {/* Hair on back (-x) of head */}
                  <path
                    d="M -2.2 -3.2 A 4.4 4.4 0 0 0 -2.2 3.2 Z"
                    fill="#1e293b"
                  />
                  {/* Visible eyes & nose/front indicator facing +x */}
                  <circle cx="3.6" cy="-1.5" r="0.75" fill="#0f172a" />
                  <circle cx="3.6" cy="1.5" r="0.75" fill="#0f172a" />
                  <path d="M 5.6 -0.8 L 7.4 0 L 5.6 0.8 Z" fill="#0f2942" />
                </g>
                <text
                  y="18"
                  textAnchor="middle"
                  fontSize="8.5"
                  fontWeight="800"
                  fill="#0f2942"
                  stroke="#ffffff"
                  strokeWidth="2.6"
                  paintOrder="stroke"
                >
                  YOU
                </text>
              </g>
            )}
          </g>
        </svg>

        {/* Orientation & Scale Bar HUD */}
        <div className="map2d-hud-bottom">
          <div className="map2d-compass" aria-label="Map orientation North Up">
            <span className="compass-n">N</span>
            <span className="compass-arrow" aria-hidden="true">↑</span>
          </div>

          <div className="map2d-scale-bar" aria-label={`Scale bar: ${scaleMeters} meters`}>
            <div className="scale-line" style={{ width: `${Math.min(140, scaleBarPx)}px` }} />
            <span>{scaleMeters} m</span>
          </div>

          <div className="map2d-coords-pill">
            Drag to pan · Select a room for destination · Move with the controls
          </div>

          {!userOnSelectedFloor && (
            <button
              type="button"
              className="jump-to-user-pill"
              onClick={() => onSelectFloor(locationEstimate.floorId)}
            >
              Person on {getFloorById(building.floors, locationEstimate.floorId)?.shortLabel} → Jump
            </button>
          )}
        </div>

        {locationEstimate.elevatorTransition && (
          <div className="map2d-stair-banner" role="status">
            <strong>
              Elevator ({locationEstimate.elevatorTransition.connectorName}):{' '}
              {getFloorById(building.floors, locationEstimate.elevatorTransition.fromFloorId)?.name} →{' '}
              {getFloorById(building.floors, locationEstimate.elevatorTransition.toFloorId)?.name}
            </strong>{' '}
            · z = {locationEstimate.elevatorTransition.elevationMeters.toFixed(1)} m
          </div>
        )}

        {locationEstimate.stairTransition && (
          <div className="map2d-stair-banner" role="status">
            <strong>
              {getFloorById(building.floors, locationEstimate.stairTransition.fromFloorId)?.name} →{' '}
              {getFloorById(building.floors, locationEstimate.stairTransition.toFloorId)?.name}
            </strong>
            {Math.abs(
              locationEstimate.stairTransition.elevationMeters -
                locationEstimate.stairTransition.zMid
            ) <= 0.25
              ? ' · halfway'
              : ' · on stairs'}{' '}
            · z = {locationEstimate.stairTransition.elevationMeters.toFixed(1)} m
          </div>
        )}

        {locationEstimate.isUncertain && (
          <div className="map2d-uncertain-banner" role="status">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>
              <strong>Location uncertain:</strong> {locationEstimate.uncertaintyReason}
            </span>
          </div>
        )}
      </div>

      {/* Compact Multi-Floor Itinerary Strip */}
      {selectedRoute && (
        <div className="itinerary-strip" aria-label="Multi-floor route itinerary">
          <div className="itinerary-title">
            <span>Floor-by-Floor Itinerary</span>
            <span className="itinerary-badges">
              {selectedRoute.accessible ? (
                <span className="status-pill is-accessible">
                  <Accessibility size={12} aria-hidden="true" /> Step-free
                </span>
              ) : (
                <span className="status-pill is-stairs">
                  <Footprints size={12} aria-hidden="true" /> Uses Stairs
                </span>
              )}
            </span>
          </div>

          <ol className="itinerary-list">
            {selectedRoute.floorSummaries.map((seg, idx) => {
              const isViewed = seg.floorId === floor.id;
              return (
                <React.Fragment key={`${seg.floorId}-${idx}`}>
                  <li>
                    <button
                      type="button"
                      className={`itinerary-node ${isViewed ? 'is-viewed' : ''}`}
                      onClick={() => onSelectFloor(seg.floorId)}
                    >
                      <span className="itinerary-floor-tag">{seg.shortLabel}</span>
                      <span className="itinerary-floor-info">
                        <strong>{seg.floorName}</strong>
                        <span>{Math.round(seg.distanceMeters)} m walk</span>
                      </span>
                    </button>
                  </li>
                  {seg.outgoingTransition && (
                    <li className="itinerary-transition" aria-label={`Transition via ${seg.outgoingTransition.connectorName}`}>
                      <ArrowUpDown size={13} aria-hidden="true" />
                      <span>
                        {seg.outgoingTransition.connectorName} (
                        {seg.outgoingTransition.verticalDeltaMeters >= 0 ? '+' : ''}
                        {seg.outgoingTransition.verticalDeltaMeters} m)
                      </span>
                    </li>
                  )}
                </React.Fragment>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
};
