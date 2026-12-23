import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronsDown,
  ChevronsUp,
  Compass,
  Eye,
  LocateFixed,
  RotateCcw,
  Video,
  AlertTriangle,
} from 'lucide-react';
import type {
  Building,
  LocationEstimate,
  RoomPOI,
} from '../types/navigation';
import { getStairLayout, type NearbyConnectorInfo } from '../engine/snapping';
import { buildingToThree, getFloorById, getRoomDestinationPoint, isPointInPolygon } from '../engine/coordinates';

export type CameraPreset = 'perspective' | 'front' | 'back' | 'top' | 'low';

interface Building3DViewProps {
  building: Building;
  destinationRoom: RoomPOI | null;
  locationEstimate: LocationEstimate;
  cameraFollow: boolean;
  onToggleCameraFollow: () => void;
  reducedMotion: boolean;
  isMoving: boolean;
  onMoveByDelta: (dxMeters: number, dyMeters: number) => void;
  nearbyElevator: NearbyConnectorInfo | null;
  onUseElevatorFloor: (targetFloorId: string) => void;
  wallBlockedNotice: string | null;
  movementDisabled?: boolean;
}

function createTextSprite(text: string, bgColor: string, textColor: string, scale = 1): THREE.Sprite {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const fontSize = 28;
  ctx.font = `700 ${fontSize}px system-ui, -apple-system, Segoe UI, Roboto, sans-serif`;
  const metrics = ctx.measureText(text);
  const padX = 20;
  const padY = 12;
  canvas.width = Math.max(64, Math.ceil(metrics.width + padX * 2));
  canvas.height = fontSize + padY * 2;

  ctx.font = `700 ${fontSize}px system-ui, -apple-system, Segoe UI, Roboto, sans-serif`;
  ctx.fillStyle = bgColor;
  const r = 12;
  ctx.beginPath();
  ctx.roundRect(0, 0, canvas.width, canvas.height, r);
  ctx.fill();

  ctx.strokeStyle = 'rgba(15, 23, 42, 0.25)';
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);

  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(material);
  const aspect = canvas.width / canvas.height;
  sprite.scale.set(1.15 * aspect * scale, 1.15 * scale, 1);
  return sprite;
}

export const Building3DView: React.FC<Building3DViewProps> = ({
  building,
  destinationRoom,
  locationEstimate,
  cameraFollow,
  onToggleCameraFollow,
  reducedMotion,
  isMoving,
  onMoveByDelta,
  nearbyElevator,
  onUseElevatorFloor,
  wallBlockedNotice,
  movementDisabled = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [activePreset, setActivePreset] = useState<CameraPreset>('perspective');

  // Mutable refs for animation loop without recreating WebGL context
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const avatarGroupRef = useRef<THREE.Group | null>(null);
  const leftLegRef = useRef<THREE.Mesh | null>(null);
  const rightLegRef = useRef<THREE.Mesh | null>(null);
  const uncertaintyRingRef = useRef<THREE.Mesh | null>(null);
  const elevatorCabRef = useRef<THREE.Group | null>(null);
  const destBeaconRef = useRef<THREE.Group | null>(null);
  const floorGroupsRef = useRef<Map<string, THREE.Group>>(new Map());
  const stairGroupsRef = useRef<
    Array<{
      key: string;
      connectorId: string;
      lowFloorId: string;
      highFloorId: string;
      group: THREE.Group;
    }>
  >([]);
  const cameraFollowRef = useRef(cameraFollow);
  const reducedMotionRef = useRef(reducedMotion);
  const isNavigatingRef = useRef(isMoving);
  const locationRef = useRef(locationEstimate);

  cameraFollowRef.current = cameraFollow;
  reducedMotionRef.current = reducedMotion;
  isNavigatingRef.current = isMoving;
  locationRef.current = locationEstimate;

  const personFloorId = locationEstimate.floorId;
  const stairTx = locationEstimate.stairTransition;
  const elevTx = locationEstimate.elevatorTransition;
  const activeFloor = useMemo(
    () => getFloorById(building.floors, personFloorId) ?? building.floors[0],
    [building.floors, personFloorId]
  );
  const elevatorAtFloor = useMemo(() => {
    const connector = building.connectors.find(
      (item) => item.type === 'elevator' && item.available && item.landings.some((landing) => landing.floorId === personFloorId)
    );
    if (!connector) return null;
    const floors = [...building.floors].sort((a, b) => a.levelOrder - b.levelOrder);
    const floorIndex = floors.findIndex((floor) => floor.id === personFloorId);
    const upFloor = floors.slice(floorIndex + 1).find((floor) => connector.landings.some((landing) => landing.floorId === floor.id));
    const downFloor = floors.slice(0, floorIndex).reverse().find((floor) => connector.landings.some((landing) => landing.floorId === floor.id));
    const landing = connector.landings.find((item) => item.floorId === personFloorId);
    if (!landing) return null;
    return {
      connector,
      landingPoint: landing.point,
      upFloorId: upFloor?.id,
      downFloorId: downFloor?.id,
    };
  }, [building.connectors, building.floors, personFloorId]);
  const elevatorControls = nearbyElevator ?? elevatorAtFloor;

  // Compute target 3D position for avatar based on canonical (x, y, z)
  const getAvatarWorldPos = (est: LocationEstimate) => {
    const floor = getFloorById(building.floors, est.floorId) ?? building.floors[0];
    const z = est.elevatorTransition
      ? est.elevatorTransition.elevationMeters
      : est.stairTransition
        ? est.stairTransition.elevationMeters
        : est.z ?? floor.elevationMeters;
    return buildingToThree({ x: est.snappedX, y: est.snappedY, z }, building.bounds);
  };

  const applyCameraPreset = (preset: CameraPreset) => {
    setActivePreset(preset);
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;

    const focusZ =
      (elevTx ? elevTx.elevationMeters : stairTx ? stairTx.elevationMeters : activeFloor.elevationMeters) +
      1.0;
    const target = new THREE.Vector3(0, focusZ, 0);

    if (preset === 'perspective') {
      cam.position.set(14, focusZ + 32, 42);
    } else if (preset === 'front') {
      cam.position.set(0, focusZ + 14, 58);
    } else if (preset === 'back') {
      cam.position.set(0, focusZ + 14, -58);
    } else if (preset === 'top') {
      cam.position.set(0, focusZ + 62, 0.1);
    } else if (preset === 'low') {
      cam.position.set(-40, focusZ + 10, 32);
    }
    ctrl.target.copy(target);
    ctrl.update();
  };

  const recenterOnUser = () => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    const p = getAvatarWorldPos(locationRef.current);
    ctrl.target.set(p.x, p.y + 1.1, p.z);
    cam.position.set(p.x + 11, p.y + 15, p.z + 20);
    ctrl.update();
  };

  // Initialize Three.js scene once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    } catch {
      setWebglError('WebGL 3D context could not be initialized on this device.');
      setIsLoading(false);
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(container.clientWidth || 640, container.clientHeight || 480);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#e8eef5');
    scene.fog = new THREE.Fog('#e8eef5', 95, 195);
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(
      45,
      (container.clientWidth || 640) / (container.clientHeight || 480),
      0.2,
      280
    );
    camera.position.set(14, 33, 42);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !reducedMotionRef.current;
    controls.dampingFactor = 0.08;
    controls.minDistance = 6;
    controls.maxDistance = 125;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;
    controls.target.set(0, 2.5, 2);
    controls.update();
    controlsRef.current = controls;

    // Lighting
    const hemi = new THREE.HemisphereLight('#ffffff', '#94a3b8', 1.1);
    scene.add(hemi);

    const dirLight = new THREE.DirectionalLight('#fff8eb', 1.15);
    dirLight.position.set(28, 52, 34);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.width = 1024;
    dirLight.shadow.mapSize.height = 1024;
    dirLight.shadow.camera.near = 5;
    dirLight.shadow.camera.far = 140;
    const d = 42;
    dirLight.shadow.camera.left = -d;
    dirLight.shadow.camera.right = d;
    dirLight.shadow.camera.top = d;
    dirLight.shadow.camera.bottom = -d;
    scene.add(dirLight);

    // Subtle datum grid beneath active floor
    const grid = new THREE.GridHelper(84, 42, '#cbd5e1', '#dce4ee');
    grid.position.y = -0.18;
    scene.add(grid);
    gridRef.current = grid;

    // Build static building floors, rooms, walls, stairs, elevator shaft
    const floorGroups = new Map<string, THREE.Group>();

    for (const floor of building.floors) {
      const fGroup = new THREE.Group();
      fGroup.userData.floorId = floor.id;

      // Floor slab with clean stairwell & elevator shaft cutouts
      const bWidth = building.bounds.maxX - building.bounds.minX;
      const bDepth = building.bounds.maxY - building.bounds.minY;
      const centerX = (building.bounds.minX + building.bounds.maxX) / 2;
      const centerY = (building.bounds.minY + building.bounds.maxY) / 2;
      const hw = bWidth / 2;
      const hd = bDepth / 2;

      const slabShape = new THREE.Shape();
      slabShape.moveTo(-hw, -hd);
      slabShape.lineTo(hw, -hd);
      slabShape.lineTo(hw, hd);
      slabShape.lineTo(-hw, hd);
      slabShape.closePath();

      for (const conn of building.connectors) {
        if (!conn.landings.some((l) => l.floorId === floor.id)) continue;
        let minX: number;
        let maxX: number;
        let minY: number;
        let maxY: number;
        if (conn.type === 'stairs') {
          const layout = getStairLayout(conn);
          minX = layout.minX;
          maxX = layout.maxX;
          minY = layout.entryY;
          maxY = layout.backY;
        } else {
          const xs = conn.footprint.map((p) => p.x);
          const ys = conn.footprint.map((p) => p.y);
          minX = Math.min(...xs);
          maxX = Math.max(...xs);
          minY = Math.min(...ys);
          maxY = Math.max(...ys);
        }

        const hole = new THREE.Path();
        hole.moveTo(minX - centerX, minY - centerY);
        hole.lineTo(minX - centerX, maxY - centerY);
        hole.lineTo(maxX - centerX, maxY - centerY);
        hole.lineTo(maxX - centerX, minY - centerY);
        hole.closePath();
        slabShape.holes.push(hole);
      }

      const slabGeo = new THREE.ExtrudeGeometry(slabShape, { depth: 0.22, bevelEnabled: false });
      const slabMat = new THREE.MeshStandardMaterial({
        color: '#f8fafc',
        roughness: 0.85,
        metalness: 0.05,
        transparent: true,
        opacity: 0.94,
      });
      const slab = new THREE.Mesh(slabGeo, slabMat);
      slab.rotation.x = -Math.PI / 2;
      slab.position.set(0, floor.elevationMeters - 0.22, 0);
      slab.receiveShadow = true;
      slab.userData.isFloorPart = true;
      fGroup.add(slab);

      // Walkable corridor highlights (avoiding overlap with stairwell cutouts)
      for (const walk of floor.geometry.walkableAreas) {
        const xs = walk.polygon.map((p) => p.x);
        const ys = walk.polygon.map((p) => p.y);
        const minX = Math.min(...xs);
        const maxX = Math.max(...xs);
        const minY = Math.min(...ys);
        let maxY = Math.max(...ys);
        for (const conn of building.connectors) {
          if (conn.type !== 'stairs') continue;
          const layout = getStairLayout(conn);
          if (maxX > layout.minX + 0.05 && minX < layout.maxX - 0.05 && maxY > layout.entryY) {
            maxY = Math.min(maxY, layout.entryY);
          }
        }
        if (maxY <= minY) continue;
        const center = buildingToThree(
          { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: floor.elevationMeters + 0.015 },
          building.bounds
        );
        const wMesh = new THREE.Mesh(
          new THREE.PlaneGeometry(maxX - minX, maxY - minY),
          new THREE.MeshStandardMaterial({
            color: '#e2e8f0',
            roughness: 0.9,
            transparent: true,
            opacity: 0.9,
          })
        );
        wMesh.rotation.x = -Math.PI / 2;
        wMesh.position.set(center.x, center.y, center.z);
        wMesh.receiveShadow = true;
        wMesh.userData.isFloorPart = true;
        fGroup.add(wMesh);
      }

      // Rooms on this floor
      const floorRooms = building.rooms.filter((r) => r.floorId === floor.id);
      for (const room of floorRooms) {
        const xs = room.polygon.map((p) => p.x);
        const ys = room.polygon.map((p) => p.y);
        const minX = Math.min(...xs);
        const maxX = Math.max(...xs);
        const minY = Math.min(...ys);
        const maxY = Math.max(...ys);

        const roomColor =
          room.category === 'lab'
            ? '#dbeafe'
            : room.category === 'entrance'
              ? '#dcfce7'
              : room.category === 'service'
                ? '#fef3c7'
                : room.category === 'landmark'
                  ? '#ede9fe'
                  : '#f1f5f9';

        const center = buildingToThree(
          { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: floor.elevationMeters + 0.02 },
          building.bounds
        );
        const rFloor = new THREE.Mesh(
          new THREE.PlaneGeometry(maxX - minX, maxY - minY),
          new THREE.MeshStandardMaterial({
            color: roomColor,
            roughness: 0.85,
            transparent: true,
            opacity: 0.92,
          })
        );
        rFloor.rotation.x = -Math.PI / 2;
        rFloor.position.set(center.x, center.y, center.z);
        rFloor.userData.isFloorPart = true;
        fGroup.add(rFloor);

        // Room label sprite
        const labelPos = buildingToThree(
          { x: room.labelPoint.x, y: room.labelPoint.y, z: floor.elevationMeters + 2.2 },
          building.bounds
        );
        const isFeatured = room.id === building.featuredDestinationRoomId;
        const sprite = createTextSprite(
          room.code,
          isFeatured ? '#0f2942' : '#ffffff',
          isFeatured ? '#ffffff' : '#0f172a',
          0.9
        );
        sprite.position.set(labelPos.x, labelPos.y, labelPos.z);
        fGroup.add(sprite);
      }

      // Obstacles (desk, atrium balustrade, planters)
      for (const obs of floor.geometry.obstacles) {
        const xs = obs.polygon.map((p) => p.x);
        const ys = obs.polygon.map((p) => p.y);
        const minX = Math.min(...xs);
        const maxX = Math.max(...xs);
        const minY = Math.min(...ys);
        const maxY = Math.max(...ys);
        const isBalustrade = obs.id.includes('atrium');
        const h = isBalustrade ? 1.05 : 1.1;
        const center = buildingToThree(
          { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: floor.elevationMeters + h / 2 },
          building.bounds
        );
        const obsMesh = new THREE.Mesh(
          new THREE.BoxGeometry(maxX - minX, h, maxY - minY),
          new THREE.MeshStandardMaterial({
            color: isBalustrade ? '#93c5fd' : '#cbd5e1',
            transparent: true,
            opacity: isBalustrade ? 0.35 : 0.92,
            roughness: 0.5,
          })
        );
        obsMesh.position.set(center.x, center.y, center.z);
        obsMesh.userData.isFloorPart = true;
        fGroup.add(obsMesh);
      }

      // Walls with clean doorway openings
      const wallHeight = 2.4;
      const wallMat = new THREE.MeshStandardMaterial({
        color: '#ffffff',
        roughness: 0.75,
        transparent: true,
        opacity: 0.9,
      });

      const doorFrameMat = new THREE.MeshStandardMaterial({
        color: '#334155',
        roughness: 0.55,
      });
      const doorLeafMat = new THREE.MeshStandardMaterial({
        color: '#b45309',
        roughness: 0.5,
      });
      const doorThresholdMat = new THREE.MeshStandardMaterial({
        color: '#94a3b8',
        roughness: 0.75,
      });

      for (const wall of floor.geometry.walls) {
        const dx = wall.end.x - wall.start.x;
        const dy = wall.end.y - wall.start.y;
        const totalLen = Math.hypot(dx, dy);
        if (totalLen < 0.05) continue;
        const ux = dx / totalLen;
        const uy = dy / totalLen;
        const angle = Math.atan2(dy, dx);
        const isExterior = wall.id.includes('-ext-');
        const h = isExterior ? 1.4 : wallHeight;

        const openings = [...(wall.openings ?? [])].sort((a, b) => a.offsetMeters - b.offsetMeters);
        let cursor = 0;

        const addWallSpan = (startM: number, endM: number) => {
          const spanLen = endM - startM;
          if (spanLen <= 0.05) return;
          const midM = (startM + endM) / 2;
          const bx = wall.start.x + ux * midM;
          const by = wall.start.y + uy * midM;
          const pos = buildingToThree(
            { x: bx, y: by, z: floor.elevationMeters + h / 2 },
            building.bounds
          );
          const mesh = new THREE.Mesh(
            new THREE.BoxGeometry(spanLen, h, wall.thicknessMeters),
            wallMat.clone()
          );
          mesh.position.set(pos.x, pos.y, pos.z);
          mesh.rotation.y = angle;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.userData.isFloorPart = true;
          fGroup.add(mesh);
        };

        const addDoorAssembly = (startM: number, endM: number) => {
          const opLen = endM - startM;
          if (opLen <= 0.2) return;
          const doorH = Math.min(2.05, h - 0.15);
          const midM = (startM + endM) / 2;
          const midX = wall.start.x + ux * midM;
          const midY = wall.start.y + uy * midM;

          // Wall lintel / transom above doorway
          const headerH = h - doorH;
          if (headerH > 0.05) {
            const headerPos = buildingToThree(
              { x: midX, y: midY, z: floor.elevationMeters + doorH + headerH / 2 },
              building.bounds
            );
            const headerMesh = new THREE.Mesh(
              new THREE.BoxGeometry(opLen, headerH, wall.thicknessMeters),
              wallMat.clone()
            );
            headerMesh.position.set(headerPos.x, headerPos.y, headerPos.z);
            headerMesh.rotation.y = angle;
            headerMesh.castShadow = true;
            headerMesh.receiveShadow = true;
            headerMesh.userData.isFloorPart = true;
            fGroup.add(headerMesh);
          }

          // Door frame jambs + head + floor threshold
          const jambW = 0.07;
          const jambDepth = wall.thicknessMeters + 0.04;
          for (const jambM of [startM + jambW / 2, endM - jambW / 2]) {
            const jPos = buildingToThree(
              {
                x: wall.start.x + ux * jambM,
                y: wall.start.y + uy * jambM,
                z: floor.elevationMeters + doorH / 2,
              },
              building.bounds
            );
            const jambMesh = new THREE.Mesh(
              new THREE.BoxGeometry(jambW, doorH, jambDepth),
              doorFrameMat
            );
            jambMesh.position.set(jPos.x, jPos.y, jPos.z);
            jambMesh.rotation.y = angle;
            jambMesh.castShadow = true;
            jambMesh.userData.isFloorPart = true;
            fGroup.add(jambMesh);
          }

          const headBarPos = buildingToThree(
            { x: midX, y: midY, z: floor.elevationMeters + doorH - 0.035 },
            building.bounds
          );
          const headBar = new THREE.Mesh(
            new THREE.BoxGeometry(opLen, 0.07, jambDepth),
            doorFrameMat
          );
          headBar.position.set(headBarPos.x, headBarPos.y, headBarPos.z);
          headBar.rotation.y = angle;
          headBar.userData.isFloorPart = true;
          fGroup.add(headBar);

          const threshPos = buildingToThree(
            { x: midX, y: midY, z: floor.elevationMeters + 0.015 },
            building.bounds
          );
          const threshMesh = new THREE.Mesh(
            new THREE.BoxGeometry(opLen, 0.03, wall.thicknessMeters + 0.14),
            doorThresholdMat
          );
          threshMesh.position.set(threshPos.x, threshPos.y, threshPos.z);
          threshMesh.rotation.y = angle;
          threshMesh.receiveShadow = true;
          threshMesh.userData.isFloorPart = true;
          fGroup.add(threshMesh);

          // Ajar door leaf swung open into the room interior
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

          const leafLen = Math.min(1.1, Math.max(0.75, opLen * 0.78));
          const swingRad = (62 * Math.PI) / 180;
          const lx = ux * Math.cos(swingRad) + nx * Math.sin(swingRad);
          const ly = uy * Math.cos(swingRad) + ny * Math.sin(swingRad);
          const hingeX = wall.start.x + ux * (startM + jambW);
          const hingeY = wall.start.y + uy * (startM + jambW);
          const leafH = doorH - 0.08;
          const leafPos = buildingToThree(
            {
              x: hingeX + lx * (leafLen / 2),
              y: hingeY + ly * (leafLen / 2),
              z: floor.elevationMeters + leafH / 2 + 0.01,
            },
            building.bounds
          );
          const leafMesh = new THREE.Mesh(
            new THREE.BoxGeometry(leafLen, leafH, 0.055),
            doorLeafMat
          );
          leafMesh.position.set(leafPos.x, leafPos.y, leafPos.z);
          leafMesh.rotation.y = Math.atan2(ly, lx);
          leafMesh.castShadow = true;
          leafMesh.receiveShadow = true;
          leafMesh.userData.isFloorPart = true;
          fGroup.add(leafMesh);
        };

        for (const op of openings) {
          addWallSpan(cursor, Math.max(cursor, op.offsetMeters));
          const opEnd = Math.min(totalLen, op.offsetMeters + op.widthMeters);
          if (op.kind === 'door' && !isExterior) {
            addDoorAssembly(op.offsetMeters, opEnd);
          }
          cursor = opEnd;
        }
        addWallSpan(cursor, totalLen);
      }

      // Floor-local elevator bay & label (stairs are built as dedicated U-shaped two-flight groups below)
      for (const conn of building.connectors) {
        if (conn.type !== 'elevator') continue;
        if (!conn.landings.some((l) => l.floorId === floor.id)) continue;
        const xs = conn.footprint.map((p) => p.x);
        const ys = conn.footprint.map((p) => p.y);
        const minX = Math.min(...xs);
        const maxX = Math.max(...xs);
        const minY = Math.min(...ys);
        const maxY = Math.max(...ys);
        const w = maxX - minX;
        const d = maxY - minY;
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;

        const bayH = 2.6;
        const bayPos = buildingToThree(
          { x: cx, y: cy, z: floor.elevationMeters + bayH / 2 },
          building.bounds
        );
        const bayMesh = new THREE.Mesh(
          new THREE.BoxGeometry(w, bayH, d),
          new THREE.MeshStandardMaterial({
            color: '#60a5fa',
            transparent: true,
            opacity: 0.22,
            roughness: 0.2,
          })
        );
        bayMesh.position.set(bayPos.x, bayPos.y, bayPos.z);
        fGroup.add(bayMesh);

        const bayEdges = new THREE.LineSegments(
          new THREE.EdgesGeometry(new THREE.BoxGeometry(w, bayH, d)),
          new THREE.LineBasicMaterial({ color: '#1d4ed8' })
        );
        bayEdges.position.copy(bayMesh.position);
        fGroup.add(bayEdges);

        const elevSprite = createTextSprite('ELEVATOR', '#1d4ed8', '#ffffff', 0.85);
        elevSprite.position.set(bayPos.x, floor.elevationMeters + bayH + 0.5, bayPos.z);
        fGroup.add(elevSprite);
      }

      fGroup.visible = !locationRef.current.stairTransition && floor.id === locationRef.current.floorId;
      scene.add(fGroup);
      floorGroups.set(floor.id, fGroup);
    }
    floorGroupsRef.current = floorGroups;

    // Build U-shaped / zigzag two-flight staircases per floor-to-floor pair
    const sortedFloors = [...building.floors].sort((a, b) => a.elevationMeters - b.elevationMeters);
    const createdStairGroups: typeof stairGroupsRef.current = [];
    const treadMat = new THREE.MeshStandardMaterial({ color: '#94a3b8', roughness: 0.72 });
    const landingMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.78 });
    const railMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.45 });

    for (const conn of building.connectors) {
      if (conn.type !== 'stairs') continue;
      const layout = getStairLayout(conn);
      const stairFloors = sortedFloors.filter((fl) =>
        conn.landings.some((l) => l.floorId === fl.id)
      );

      for (let fi = 0; fi < stairFloors.length - 1; fi++) {
        const lowFl = stairFloors[fi];
        const highFl = stairFloors[fi + 1];
        const zLow = lowFl.elevationMeters;
        const zHigh = highFl.elevationMeters;
        const zMid = (zLow + zHigh) / 2;

        const sGroup = new THREE.Group();
        const totalW = layout.maxX - layout.minX;
        const centerX = (layout.minX + layout.maxX) / 2;

        // 1. Compact lower & upper floor-entry landing pads at zLow and zHigh
        const padDepth = 1.5;
        const lowPadPos = buildingToThree(
          { x: centerX, y: layout.entryY - padDepth / 2, z: zLow - 0.08 },
          building.bounds
        );
        const lowPad = new THREE.Mesh(
          new THREE.BoxGeometry(totalW, 0.16, padDepth),
          landingMat
        );
        lowPad.position.set(lowPadPos.x, lowPadPos.y, lowPadPos.z);
        sGroup.add(lowPad);

        const highPadPos = buildingToThree(
          { x: centerX, y: layout.entryY - padDepth / 2, z: zHigh - 0.08 },
          building.bounds
        );
        const highPad = new THREE.Mesh(
          new THREE.BoxGeometry(totalW, 0.16, padDepth),
          landingMat
        );
        highPad.position.set(highPadPos.x, highPadPos.y, highPadPos.z);
        sGroup.add(highPad);

        // 2. Flight 1 (West lane, y: entryY -> turnY, z: zLow -> zMid)
        const numSteps = 8;
        const lane1W = layout.lane1MaxX - layout.lane1MinX;
        const stepD = layout.flightRunMeters / numSteps;
        const stepRise1 = (zMid - zLow) / numSteps;
        for (let s = 0; s < numSteps; s++) {
          const sy = layout.entryY + (s + 0.5) * stepD;
          const sz = zLow + (s + 0.5) * stepRise1;
          const pos = buildingToThree(
            { x: layout.lane1CenterX, y: sy, z: sz },
            building.bounds
          );
          const tread = new THREE.Mesh(
            new THREE.BoxGeometry(lane1W, stepRise1 * 0.96, stepD * 1.04),
            treadMat
          );
          tread.position.set(pos.x, pos.y, pos.z);
          tread.castShadow = true;
          tread.receiveShadow = true;
          sGroup.add(tread);
        }

        // 3. Intermediate Half-Landing at zMid (y: turnY -> backY)
        const midDepth = layout.backY - layout.turnY;
        const midCenterY = (layout.turnY + layout.backY) / 2;
        const midPos = buildingToThree(
          { x: centerX, y: midCenterY, z: zMid - 0.1 },
          building.bounds
        );
        const midSlab = new THREE.Mesh(
          new THREE.BoxGeometry(totalW, 0.2, midDepth),
          landingMat
        );
        midSlab.position.set(midPos.x, midPos.y, midPos.z);
        midSlab.receiveShadow = true;
        sGroup.add(midSlab);

        // Intermediate landing back safety railing
        const backRailPos = buildingToThree(
          { x: centerX, y: layout.backY - 0.06, z: zMid + 0.5 },
          building.bounds
        );
        const backRail = new THREE.Mesh(
          new THREE.BoxGeometry(totalW, 0.9, 0.08),
          railMat
        );
        backRail.position.set(backRailPos.x, backRailPos.y, backRailPos.z);
        sGroup.add(backRail);

        // 4. Center divider rail between Flight 1 and Flight 2
        const divPos = buildingToThree(
          {
            x: layout.midX,
            y: (layout.entryY + layout.turnY) / 2,
            z: zMid + 0.35,
          },
          building.bounds
        );
        const divRail = new THREE.Mesh(
          new THREE.BoxGeometry(0.14, 0.85, layout.flightRunMeters),
          railMat
        );
        divRail.position.set(divPos.x, divPos.y, divPos.z);
        sGroup.add(divRail);

        // 5. Flight 2 (East lane, y: turnY -> entryY, z: zMid -> zHigh)
        const lane2W = layout.lane2MaxX - layout.lane2MinX;
        const stepRise2 = (zHigh - zMid) / numSteps;
        for (let s = 0; s < numSteps; s++) {
          const sy = layout.turnY - (s + 0.5) * stepD;
          const sz = zMid + (s + 0.5) * stepRise2;
          const pos = buildingToThree(
            { x: layout.lane2CenterX, y: sy, z: sz },
            building.bounds
          );
          const tread = new THREE.Mesh(
            new THREE.BoxGeometry(lane2W, stepRise2 * 0.96, stepD * 1.04),
            treadMat
          );
          tread.position.set(pos.x, pos.y, pos.z);
          tread.castShadow = true;
          tread.receiveShadow = true;
          sGroup.add(tread);
        }

        // 3D direction cues directly on the staircase (not a navigation route line)
        const upMatMesh = new THREE.Mesh(
          new THREE.PlaneGeometry(lane1W * 0.85, 0.7),
          new THREE.MeshBasicMaterial({ color: '#16a34a', transparent: true, opacity: 0.72, side: THREE.DoubleSide })
        );
        const upMatPos = buildingToThree(
          { x: layout.lane1CenterX, y: layout.entryY - 0.4, z: zLow + 0.03 },
          building.bounds
        );
        upMatMesh.rotation.x = -Math.PI / 2;
        upMatMesh.position.set(upMatPos.x, upMatPos.y, upMatPos.z);
        sGroup.add(upMatMesh);

        const downMatMesh = new THREE.Mesh(
          new THREE.PlaneGeometry(lane2W * 0.85, 0.7),
          new THREE.MeshBasicMaterial({ color: '#d97706', transparent: true, opacity: 0.72, side: THREE.DoubleSide })
        );
        const downMatPos = buildingToThree(
          { x: layout.lane2CenterX, y: layout.entryY - 0.4, z: zHigh + 0.03 },
          building.bounds
        );
        downMatMesh.rotation.x = -Math.PI / 2;
        downMatMesh.position.set(downMatPos.x, downMatPos.y, downMatPos.z);
        sGroup.add(downMatMesh);

        scene.add(sGroup);
        createdStairGroups.push({
          key: `${conn.id}:${lowFl.id}:${highFl.id}`,
          connectorId: conn.id,
          lowFloorId: lowFl.id,
          highFloorId: highFl.id,
          group: sGroup,
        });
      }
    }
    stairGroupsRef.current = createdStairGroups;

    // Single moving elevator cab aligned to the active floor
    const elevConn = building.connectors.find((c) => c.type === 'elevator');
    if (elevConn) {
      const xs = elevConn.footprint.map((p) => p.x);
      const ys = elevConn.footprint.map((p) => p.y);
      const w = Math.max(...xs) - Math.min(...xs);
      const d = Math.max(...ys) - Math.min(...ys);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      const cabGroup = new THREE.Group();
      const cabMesh = new THREE.Mesh(
        new THREE.BoxGeometry(w * 0.84, 2.3, d * 0.84),
        new THREE.MeshStandardMaterial({
          color: '#1e3a8a',
          transparent: true,
          opacity: 0.45,
          roughness: 0.3,
        })
      );
      cabMesh.position.y = 1.15;
      cabGroup.add(cabMesh);
      const cabStart = buildingToThree({ x: cx, y: cy, z: 0 }, building.bounds);
      cabGroup.position.set(cabStart.x, cabStart.y, cabStart.z);
      scene.add(cabGroup);
      elevatorCabRef.current = cabGroup;
    }

    // Destination beacon group (no route lines/tubes in 3D view)
    const beaconGroup = new THREE.Group();
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(0.45, 1.1, 16),
      new THREE.MeshStandardMaterial({ color: '#ea580c', emissive: '#9a3412', emissiveIntensity: 0.4 })
    );
    cone.rotation.x = Math.PI;
    cone.position.y = 1.65;
    beaconGroup.add(cone);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.85, 32),
      new THREE.MeshBasicMaterial({ color: '#ea580c', side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.08;
    beaconGroup.add(ring);
    scene.add(beaconGroup);
    destBeaconRef.current = beaconGroup;

    // 3D Person / Avatar
    const avatar = new THREE.Group();

    const legMat = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.7 });
    const leftLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.1, 0.72, 12), legMat);
    leftLeg.position.set(-0.14, 0.36, 0);
    avatar.add(leftLeg);
    leftLegRef.current = leftLeg;

    const rightLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.1, 0.72, 12), legMat);
    rightLeg.position.set(0.14, 0.36, 0);
    avatar.add(rightLeg);
    rightLegRef.current = rightLeg;

    const torso = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.24, 0.5, 8, 16),
      new THREE.MeshStandardMaterial({ color: '#ea580c', roughness: 0.45 })
    );
    torso.position.y = 1.05;
    torso.castShadow = true;
    avatar.add(torso);

    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.22, 16, 16),
      new THREE.MeshStandardMaterial({ color: '#fde68a', roughness: 0.6 })
    );
    head.position.y = 1.68;
    head.castShadow = true;
    avatar.add(head);

    // Visor / direction arrow pointing toward local +X (heading = 0)
    const visor = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.08, 0.24),
      new THREE.MeshStandardMaterial({ color: '#0f2942' })
    );
    visor.position.set(0.18, 1.7, 0);
    avatar.add(visor);

    const headingArrow = new THREE.Mesh(
      new THREE.ConeGeometry(0.22, 0.5, 12),
      new THREE.MeshBasicMaterial({ color: '#d97706' })
    );
    headingArrow.rotation.z = -Math.PI / 2;
    headingArrow.position.set(0.75, 0.12, 0);
    avatar.add(headingArrow);

    const uncRing = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.7, 32),
      new THREE.MeshBasicMaterial({
        color: '#d97706',
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.55,
      })
    );
    uncRing.rotation.x = -Math.PI / 2;
    uncRing.position.y = 0.05;
    avatar.add(uncRing);
    uncertaintyRingRef.current = uncRing;

    scene.add(avatar);
    avatarGroupRef.current = avatar;

    // Resize observer
    const resizeObs = new ResizeObserver(() => {
      if (!container) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w > 0 && h > 0) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    resizeObs.observe(container);

    setIsLoading(false);

    let animId = 0;
    const clock = new THREE.Clock();

    const animate = () => {
      animId = requestAnimationFrame(animate);
      const elapsed = clock.getElapsedTime();
      const loc = locationRef.current;

      // Update avatar position & heading
      const avatarGroup = avatarGroupRef.current;
      if (avatarGroup) {
        const targetPos = getAvatarWorldPos(loc);
        const lerpAlpha = reducedMotionRef.current || Boolean(loc.elevatorTransition) ? 1 : 0.22;
        avatarGroup.position.lerp(
          new THREE.Vector3(targetPos.x, targetPos.y, targetPos.z),
          lerpAlpha
        );
        avatarGroup.rotation.y = loc.headingRad;

        // Walking stride animation when moving and reduced motion is off
        if (isNavigatingRef.current && !reducedMotionRef.current && !loc.activeTransition) {
          const swing = Math.sin(elapsed * 9) * 0.45;
          if (leftLegRef.current) leftLegRef.current.rotation.z = swing;
          if (rightLegRef.current) rightLegRef.current.rotation.z = -swing;
        } else {
          if (leftLegRef.current) leftLegRef.current.rotation.z = 0;
          if (rightLegRef.current) rightLegRef.current.rotation.z = 0;
        }

        if (uncertaintyRingRef.current) {
          const scale = Math.max(0.7, Math.min(5, loc.uncertaintyMeters));
          uncertaintyRingRef.current.scale.set(scale, scale, 1);
          const mat = uncertaintyRingRef.current.material as THREE.MeshBasicMaterial;
          mat.color.set(loc.isUncertain ? '#dc2626' : '#d97706');
          mat.opacity = loc.isUncertain ? 0.45 : 0.28;
        }

        // Camera follow
        if (cameraFollowRef.current && controlsRef.current) {
          const desiredTarget = new THREE.Vector3(targetPos.x, targetPos.y + 1.2, targetPos.z);
          const prevTarget = controlsRef.current.target.clone();
          const delta = desiredTarget.clone().sub(prevTarget).multiplyScalar(reducedMotionRef.current ? 1 : 0.08);
          controlsRef.current.target.add(delta);
          camera.position.add(delta);
        }
      }

      // Update elevator cab position to ride smoothly with the person
      if (elevatorCabRef.current) {
        if (loc.elevatorTransition) {
          elevatorCabRef.current.position.y = loc.elevatorTransition.elevationMeters;
        } else if (loc.activeTransition?.connectorType === 'elevator') {
          elevatorCabRef.current.position.y = loc.activeTransition.elevationMeters;
        } else {
          const activeFl = getFloorById(building.floors, loc.floorId);
          elevatorCabRef.current.position.y = activeFl ? activeFl.elevationMeters : 0;
        }
      }

      // Subtle pulse on destination beacon (disabled in reduced motion)
      if (destBeaconRef.current && !reducedMotionRef.current) {
        destBeaconRef.current.children[0].position.y = 1.65 + Math.sin(elapsed * 3) * 0.14;
      }

      controls.enableDamping = !reducedMotionRef.current;
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(animId);
      resizeObs.disconnect();
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [building]);

  // Preserve departure floor's full model throughout climb/ride; switch only upon arrival at destination landing
  const currentElevMeters = elevTx
    ? elevTx.elevationMeters
    : stairTx
      ? stairTx.elevationMeters
      : activeFloor.elevationMeters;
  const prevElevRef = useRef<number>(currentElevMeters);

  useEffect(() => {
    for (const [fid, group] of floorGroupsRef.current.entries()) {
      group.visible = fid === personFloorId;
    }

    for (const sg of stairGroupsRef.current) {
      if (stairTx) {
        const matchesPair =
          sg.connectorId === stairTx.connectorId &&
          ((sg.lowFloorId === stairTx.fromFloorId && sg.highFloorId === stairTx.toFloorId) ||
            (sg.lowFloorId === stairTx.toFloorId && sg.highFloorId === stairTx.fromFloorId));
        sg.group.visible = matchesPair;
      } else {
        sg.group.visible = sg.lowFloorId === personFloorId || sg.highFloorId === personFloorId;
      }
    }

    if (elevatorCabRef.current) {
      elevatorCabRef.current.visible = !stairTx;
    }

    if (gridRef.current) {
      gridRef.current.position.y = currentElevMeters - 0.18;
    }

    const deltaElev = currentElevMeters - prevElevRef.current;
    if (Math.abs(deltaElev) > 0.01 && cameraRef.current && controlsRef.current) {
      cameraRef.current.position.y += deltaElev;
      controlsRef.current.target.y += deltaElev;
      controlsRef.current.update();
    }
    prevElevRef.current = currentElevMeters;
  }, [personFloorId, stairTx, elevTx, currentElevMeters]);

  // Synchronize destination beacon only (routes are drawn on 2D floor map only)
  useEffect(() => {
    if (!destBeaconRef.current) return;
    if (!stairTx && !elevTx && destinationRoom && destinationRoom.floorId === personFloorId) {
      const destPt = getRoomDestinationPoint(destinationRoom);
      const pos = buildingToThree(
        {
          x: destPt.x,
          y: destPt.y,
          z: activeFloor.elevationMeters,
        },
        building.bounds
      );
      destBeaconRef.current.position.set(pos.x, pos.y, pos.z);
      destBeaconRef.current.visible = true;
    } else {
      destBeaconRef.current.visible = false;
    }
  }, [building.bounds, destinationRoom, personFloorId, activeFloor.elevationMeters, stairTx, elevTx]);

  const fromStairFloor = stairTx ? getFloorById(building.floors, stairTx.fromFloorId) : undefined;
  const toStairFloor = stairTx ? getFloorById(building.floors, stairTx.toFloorId) : undefined;
  const isStairHalfway = stairTx ? Math.abs(stairTx.elevationMeters - stairTx.zMid) <= 0.25 : false;
  const fromElevFloor = elevTx ? getFloorById(building.floors, elevTx.fromFloorId) : undefined;
  const toElevFloor = elevTx ? getFloorById(building.floors, elevTx.toFloorId) : undefined;

  return (
    <section
      aria-label="3D Building Navigation View"
      className="viewport-panel viewport-3d"
    >
      <div className="viewport-header">
        <div className="viewport-title-group">
          <span className="viewport-eyebrow">3D Building</span>
          <span className="viewport-subtitle">
            {elevTx ? (
              <>
                Elevator:{' '}
                <strong>
                  {fromElevFloor?.name} → {toElevFloor?.name}
                </strong>{' '}
                · z = {elevTx.elevationMeters.toFixed(1)} m
              </>
            ) : stairTx ? (
              <>
                <strong>
                  {fromStairFloor?.name} → {toStairFloor?.name}
                </strong>
                {isStairHalfway ? ' · halfway' : ' · on stairs'} · z = {stairTx.elevationMeters.toFixed(1)} m
              </>
            ) : (
              <>
                Showing: <strong>{activeFloor.name}</strong> ({activeFloor.elevationMeters} m)
              </>
            )}
          </span>
        </div>

        <div className="viewport-toolbar" role="toolbar" aria-label="3D camera controls">
          <button
            type="button"
            className={`tool-chip ${cameraFollow ? 'is-active' : ''}`}
            aria-pressed={cameraFollow}
            onClick={onToggleCameraFollow}
            title="Follow person in 3D view"
          >
            <Video size={14} aria-hidden="true" />
            <span>Follow</span>
          </button>

          <button
            type="button"
            className="tool-chip"
            onClick={recenterOnUser}
            title="Center camera on person"
          >
            <LocateFixed size={14} aria-hidden="true" />
            <span>Recenter</span>
          </button>

          <button
            type="button"
            className="tool-chip"
            onClick={() => applyCameraPreset('perspective')}
            title="Reset 3D viewpoint"
          >
            <RotateCcw size={14} aria-hidden="true" />
            <span>Reset View</span>
          </button>
        </div>
      </div>

      <div className="canvas-stage" ref={containerRef}>
        {isLoading && (
          <div className="viewport-overlay-state" role="status">
            Loading 3D building geometry...
          </div>
        )}

        {webglError && (
          <div className="viewport-overlay-state is-error" role="alert">
            <AlertTriangle size={20} aria-hidden="true" />
            <p>{webglError}</p>
            <p className="muted">Use the synchronized 2D Floor Map to inspect routes and floors.</p>
          </div>
        )}

        {/* Viewpoint quick-select bar */}
        <div className="camera-presets-bar" role="group" aria-label="3D camera viewpoints">
          {(
            [
              ['perspective', '3D'],
              ['front', 'Front'],
              ['top', 'Top'],
              ['low', 'Side'],
            ] as Array<[CameraPreset, string]>
          ).map(([preset, label]) => (
            <button
              key={preset}
              type="button"
              className={`preset-btn ${activePreset === preset ? 'is-active' : ''}`}
              onClick={() => applyCameraPreset(preset)}
            >
              <Eye size={12} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Active floor / transition badge in 3D view */}
        <div
          className="hud-floor-stack"
          aria-label={
            elevTx
              ? `Elevator ${fromElevFloor?.shortLabel} to ${toElevFloor?.shortLabel}`
              : stairTx
                ? `On stairs ${fromStairFloor?.shortLabel} to ${toStairFloor?.shortLabel}`
                : `Current floor ${activeFloor.name}`
          }
        >
          <div
            className="hud-floor-btn is-active"
            title={
              elevTx
                ? `${fromElevFloor?.shortLabel} → ${toElevFloor?.shortLabel} (z=${elevTx.elevationMeters.toFixed(1)}m)`
                : stairTx
                  ? `${fromStairFloor?.shortLabel} → ${toStairFloor?.shortLabel} (z=${stairTx.elevationMeters.toFixed(1)}m)`
                  : `${activeFloor.name} (${activeFloor.elevationMeters} m)`
            }
          >
            <span>
              {elevTx
                ? `${fromElevFloor?.shortLabel}→${toElevFloor?.shortLabel}`
                : stairTx
                  ? `${fromStairFloor?.shortLabel}→${toStairFloor?.shortLabel}`
                  : activeFloor.shortLabel}
            </span>
            <span className="user-dot" aria-hidden="true" />
          </div>
        </div>

        {/* Wall collision feedback */}
        {wallBlockedNotice && (
          <div className="hud-wall-notice" role="status">
            {wallBlockedNotice}
          </div>
        )}

        {/* On-screen person movement pad + Elevator-only Up/Down controls */}
        <div className="hud-move-dock" aria-label="Move person controls">
          {elevatorControls && !stairTx && (
            <div className="connector-action-card" role="group" aria-label="Main Elevator floor controls">
              <span className="connector-action-title">
                {elevatorControls.connector.name} · Floor {activeFloor.shortLabel}
              </span>
              {!nearbyElevator && <span className="connector-action-hint">Walk to the elevator to use these buttons</span>}
              <div className="connector-action-btns">
                <button
                  type="button"
                  className="conn-step-btn"
                  disabled={movementDisabled || !nearbyElevator?.upFloorId || Boolean(elevTx)}
                  onClick={() => nearbyElevator?.upFloorId && onUseElevatorFloor(nearbyElevator.upFloorId)}
                >
                  <ChevronsUp size={14} aria-hidden="true" />
                  <span>
                    {elevatorControls.upFloorId
                      ? `Up (${getFloorById(building.floors, elevatorControls.upFloorId)?.shortLabel})`
                      : 'Top'}
                  </span>
                </button>
                <button
                  type="button"
                  className="conn-step-btn"
                  disabled={movementDisabled || !nearbyElevator?.downFloorId || Boolean(elevTx)}
                  onClick={() => nearbyElevator?.downFloorId && onUseElevatorFloor(nearbyElevator.downFloorId)}
                >
                  <ChevronsDown size={14} aria-hidden="true" />
                  <span>
                    {elevatorControls.downFloorId
                      ? `Down (${getFloorById(building.floors, elevatorControls.downFloorId)?.shortLabel})`
                      : 'Bottom'}
                  </span>
                </button>
              </div>
              <div className="elev-direct-row" role="group" aria-label="Direct elevator floor buttons">
                {[...building.floors]
                  .sort((a, b) => a.levelOrder - b.levelOrder)
                  .filter((fl) =>
                    elevatorControls.connector.landings.some((l) => l.floorId === fl.id)
                  )
                  .map((fl) => {
                    const isHere = fl.id === activeFloor.id;
                    return (
                      <button
                        key={fl.id}
                        type="button"
                        className={`elev-floor-btn ${isHere ? 'is-current' : ''}`}
                        disabled={movementDisabled || !nearbyElevator || isHere || Boolean(elevTx)}
                        aria-label={`Take elevator to ${fl.name}`}
                        title={isHere ? `Current floor (${fl.name})` : `Go directly to ${fl.name}`}
                        onClick={() => onUseElevatorFloor(fl.id)}
                      >
                        {fl.shortLabel}
                      </button>
                    );
                  })}
              </div>
            </div>
          )}

          <div className="dpad-grid" role="group" aria-label="Move person 1 meter per press">
            <span />
            <button
              type="button"
              className="dpad-btn"
              disabled={movementDisabled}
              aria-label="Move North (W or Up Arrow)"
              title="North (+1 m y) · W / ↑"
              onClick={() => onMoveByDelta(0, 1)}
            >
              <ArrowUp size={15} aria-hidden="true" />
            </button>
            <span />
            <button
              type="button"
              className="dpad-btn"
              disabled={movementDisabled}
              aria-label="Move West (A or Left Arrow)"
              title="West (-1 m x) · A / ←"
              onClick={() => onMoveByDelta(-1, 0)}
            >
              <ArrowLeft size={15} aria-hidden="true" />
            </button>
            <span className="dpad-center-label" title="Step size: 1 meter">1m</span>
            <button
              type="button"
              className="dpad-btn"
              disabled={movementDisabled}
              aria-label="Move East (D or Right Arrow)"
              title="East (+1 m x) · D / →"
              onClick={() => onMoveByDelta(1, 0)}
            >
              <ArrowRight size={15} aria-hidden="true" />
            </button>
            <span />
            <button
              type="button"
              className="dpad-btn"
              disabled={movementDisabled}
              aria-label="Move South (S or Down Arrow)"
              title="South (-1 m y) · S / ↓"
              onClick={() => onMoveByDelta(0, -1)}
            >
              <ArrowDown size={15} aria-hidden="true" />
            </button>
            <span />
          </div>
        </div>

        <div className="hud-hint-pill" aria-hidden="true">
          <Compass size={13} />
          <span>WASD / Arrows move person · Drag to orbit · Scroll to zoom</span>
        </div>
      </div>
    </section>
  );
};
