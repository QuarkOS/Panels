import React, { useEffect, useId, useRef, useState } from 'react';
import { Focus, RotateCcw } from 'lucide-react';
import * as THREE from 'three';
import type {
  FilamentConfig,
  LayoutConfig,
  PanelConfig,
  PreviewQuality,
  ProcessedPanel,
} from '../types';
import { getActiveCurve } from '../lib/calibration';
import { getConnectorPocketDepthLayers } from '../lib/panelPlanning';
import { computePreviewSeamGeometry, disposeObject3D } from '../lib/previewSeams';
import { PanelSwitcher } from './PanelSwitcher';

interface Preview3DProps {
  panels: PanelConfig[];
  selectedPanelId: number;
  panel: ProcessedPanel;
  filament: FilamentConfig;
  layout: LayoutConfig;
  previewQuality: PreviewQuality;
  onSelectPanel: (id: number) => void;
  onPreviewQualityChange: (q: PreviewQuality) => void;
}

const DEFAULT_THETA = 0.25;
const DEFAULT_PHI = 0.85;

function getDefaultRadius(widthMm: number, heightMm: number): number {
  return Math.max(widthMm, heightMm) * 1.48;
}

interface ScaleZTarget {
  scale: { z: number };
}

interface ScaleYTarget {
  scale: { y: number };
}

interface ScalePosYTarget {
  scale: { y: number };
  position: { y: number };
}

interface PosYTarget {
  position: { y: number };
}

export interface ExaggerationTransformTargets {
  mode: 'face-down-back' | 'face-down-front' | 'face-up';
  baseZ: number;
  totalZ: number;
  unscaledPocketDepth: number;
  grid: PosYTarget;
  slabMesh?: ScaleYTarget;
  reliefMesh?: ScaleZTarget;
  backMesh?: ScalePosYTarget;
  pocketMeshes: ScalePosYTarget[];
  seamMeshes: PosYTarget[];
}

export function applyExaggerationTransforms(
  targets: ExaggerationTransformTargets,
  exaggeration: number
): void {
  const isFaceDown = targets.mode !== 'face-up';
  const slabThickness = Math.max(0.6, (isFaceDown ? targets.totalZ : targets.baseZ) * exaggeration);

  if (targets.mode === 'face-down-back') {
    if (targets.slabMesh) {
      targets.slabMesh.scale.y = slabThickness;
    }
    const pocketDepth = Math.max(0.5, targets.unscaledPocketDepth * exaggeration);
    for (const seamMesh of targets.seamMeshes) {
      seamMesh.position.y = slabThickness / 2 + 0.18;
    }
    for (const pocketMesh of targets.pocketMeshes) {
      pocketMesh.scale.y = pocketDepth;
      pocketMesh.position.y = slabThickness / 2 - pocketDepth / 2 + 0.12;
    }
  } else if (targets.mode === 'face-down-front') {
    if (targets.slabMesh) {
      targets.slabMesh.scale.y = slabThickness;
    }
    for (const seamMesh of targets.seamMeshes) {
      seamMesh.position.y = slabThickness / 2 + 0.1;
    }
  } else {
    if (targets.reliefMesh) {
      targets.reliefMesh.scale.z = exaggeration;
    }
    if (targets.backMesh) {
      targets.backMesh.scale.y = slabThickness;
      targets.backMesh.position.y = -slabThickness / 2;
    }
    const seamY = Math.max(slabThickness, targets.totalZ * exaggeration) + 0.15;
    for (const seamMesh of targets.seamMeshes) {
      seamMesh.position.y = seamY;
    }
  }

  targets.grid.position.y = -slabThickness / 2 - 2;
}

interface ThreeRuntime {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  grid: THREE.GridHelper;
  panelGroup: THREE.Group | null;
  exaggerationTargets: ExaggerationTransformTargets | null;
  contextLost: boolean;
  renderNow: () => void;
  scheduleRender: () => void;
}

export function Preview3D({
  panels,
  selectedPanelId,
  panel,
  filament,
  layout,
  previewQuality,
  onSelectPanel,
  onPreviewQualityChange,
}: Preview3DProps) {
  const qualityId = useId();
  const depthId = useId();
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const threeRef = useRef<ThreeRuntime | null>(null);
  const [showBack, setShowBack] = useState(false);
  const [exaggeration, setExaggeration] = useState(filament.orientation === 'face-down' ? 1.5 : 3.5);
  const exaggerationRef = useRef(exaggeration);
  exaggerationRef.current = exaggeration;
  const [webglError, setWebglError] = useState<string | null>(null);
  const [contextRestoreCount, setContextRestoreCount] = useState(0);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const isFaceDown = filament.orientation === 'face-down';

  const orbitRef = useRef({
    theta: DEFAULT_THETA,
    phi: DEFAULT_PHI,
    radius: getDefaultRadius(panel.widthMm, panel.heightMm),
    isDragging: false,
    lastX: 0,
    lastY: 0,
  });

  const lastPanelSizeRef = useRef({
    widthMm: panel.widthMm,
    heightMm: panel.heightMm,
  });

  // Reset back view when switching out of face-down orientation
  useEffect(() => {
    if (!isFaceDown) {
      setShowBack(false);
    }
  }, [isFaceDown]);

  // Mount-only WebGL lifecycle: renderer, scene, lights, camera, grid, input handlers, ResizeObserver
  useEffect(() => {
    const canvasHost = canvasHostRef.current;
    if (!canvasHost) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    } catch {
      setWebglError('WebGL is unavailable in this browser context.');
      return;
    }

    setWebglError(null);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x0f1013, 1);
    canvasHost.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const width = canvasHost.clientWidth || 640;
    const height = canvasHost.clientHeight || 420;
    const camera = new THREE.PerspectiveCamera(40, width / Math.max(1, height), 1, 3000);
    renderer.setSize(width, height);

    scene.add(new THREE.AmbientLight(0xffffff, 0.58));
    const key = new THREE.DirectionalLight(0xffffff, 1.15);
    key.position.set(180, 260, 220);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xe4e4e7, 0.45);
    rim.position.set(-200, -140, 140);
    scene.add(rim);

    const grid = new THREE.GridHelper(600, 24, 0x26282e, 0x1a1c21);
    grid.position.y = -4;
    scene.add(grid);

    const updateCamera = () => {
      const { theta, phi, radius } = orbitRef.current;
      camera.position.set(
        radius * Math.sin(phi) * Math.sin(theta),
        radius * Math.cos(phi),
        radius * Math.sin(phi) * Math.cos(theta)
      );
      camera.lookAt(0, 0, 0);
    };

    let rafId = 0;
    const runtime: ThreeRuntime = {
      renderer,
      scene,
      camera,
      grid,
      panelGroup: null,
      exaggerationTargets: null,
      contextLost: false,
      renderNow: () => {
        if (runtime.contextLost) return;
        updateCamera();
        renderer.render(scene, camera);
      },
      scheduleRender: () => {
        if (runtime.contextLost) return;
        cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          if (runtime.contextLost) return;
          updateCamera();
          renderer.render(scene, camera);
        });
      },
    };
    threeRef.current = runtime;

    const dom = renderer.domElement;
    const onContextLost = (e: Event) => {
      e.preventDefault();
      runtime.contextLost = true;
      cancelAnimationFrame(rafId);
      setWebglError('WebGL context was lost. Waiting for graphics context to recover…');
    };
    const onContextRestored = () => {
      runtime.contextLost = false;
      setWebglError(null);
      setContextRestoreCount((c) => c + 1);
      runtime.scheduleRender();
    };

    const onPointerDown = (e: PointerEvent) => {
      orbitRef.current.isDragging = true;
      orbitRef.current.lastX = e.clientX;
      orbitRef.current.lastY = e.clientY;
      dom.setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!orbitRef.current.isDragging) return;
      const dx = e.clientX - orbitRef.current.lastX;
      const dy = e.clientY - orbitRef.current.lastY;
      orbitRef.current.lastX = e.clientX;
      orbitRef.current.lastY = e.clientY;
      orbitRef.current.theta -= dx * 0.008;
      orbitRef.current.phi = Math.max(
        0.18,
        Math.min(Math.PI / 2 - 0.04, orbitRef.current.phi - dy * 0.008)
      );
      runtime.scheduleRender();
    };
    const onPointerUp = (e: PointerEvent) => {
      orbitRef.current.isDragging = false;
      try {
        dom.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      orbitRef.current.radius = Math.max(80, Math.min(1100, orbitRef.current.radius + e.deltaY * 0.45));
      runtime.scheduleRender();
    };

    dom.addEventListener('webglcontextlost', onContextLost, false);
    dom.addEventListener('webglcontextrestored', onContextRestored, false);
    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointermove', onPointerMove);
    dom.addEventListener('pointerup', onPointerUp);
    dom.addEventListener('pointercancel', onPointerUp);
    dom.addEventListener('wheel', onWheel, { passive: false });

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(100, entry.contentRect.width);
        const h = Math.max(100, entry.contentRect.height);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
        runtime.scheduleRender();
      }
    });
    ro.observe(canvasHost);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      dom.removeEventListener('webglcontextlost', onContextLost);
      dom.removeEventListener('webglcontextrestored', onContextRestored);
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('pointercancel', onPointerUp);
      dom.removeEventListener('wheel', onWheel);

      if (runtime.panelGroup) {
        scene.remove(runtime.panelGroup);
        disposeObject3D(runtime.panelGroup);
        runtime.panelGroup = null;
      }
      runtime.exaggerationTargets = null;
      scene.remove(grid);
      disposeObject3D(grid);

      renderer.dispose();
      if (dom.parentNode === canvasHost) {
        canvasHost.removeChild(dom);
      }
      threeRef.current = null;
    };
  }, []);

  // Scene rebuild effect: replaces panel mesh group with full GPU resource disposal
  useEffect(() => {
    const runtime = threeRef.current;
    if (!runtime) return;

    const { renderer, scene, grid } = runtime;

    if (runtime.panelGroup) {
      scene.remove(runtime.panelGroup);
      disposeObject3D(runtime.panelGroup);
      runtime.panelGroup = null;
    }
    runtime.exaggerationTargets = null;

    // Only reset zoom radius when panel physical dimensions change
    if (
      lastPanelSizeRef.current.widthMm !== panel.widthMm ||
      lastPanelSizeRef.current.heightMm !== panel.heightMm
    ) {
      orbitRef.current.radius = getDefaultRadius(panel.widthMm, panel.heightMm);
      lastPanelSizeRef.current = {
        widthMm: panel.widthMm,
        heightMm: panel.heightMm,
      };
    }

    const curve = getActiveCurve(filament);
    const baseZ = filament.baseLayers * filament.layerHeightMm;
    const lh = filament.layerHeightMm;
    const totalZ = panel.maxZMm;
    const unscaledPocketDepth =
      getConnectorPocketDepthLayers(filament, layout.connectorPocketDepthMm) *
      (filament.variableLayerHeights ? filament.backingLayerHeightMm : lh);

    const seamGeomData = computePreviewSeamGeometry(panel, filament, layout);
    const group = new THREE.Group();
    const seamMeshes: THREE.Mesh[] = [];
    const pocketMeshes: THREE.Mesh[] = [];
    let slabMesh: THREE.Mesh | undefined;
    let reliefMesh: THREE.Mesh | undefined;
    let backMesh: THREE.Mesh | undefined;
    let mode: ExaggerationTransformTargets['mode'];

    if (showBack && isFaceDown) {
      mode = 'face-down-back';
      // Show back face (+Z in print space) with solid black backing & recessed connector pockets
      const backGeom = new THREE.BoxGeometry(panel.widthMm, 1, panel.heightMm);
      const backMat = new THREE.MeshStandardMaterial({
        color: 0x1a1d24,
        roughness: 0.62,
        metalness: 0.1,
      });
      slabMesh = new THREE.Mesh(backGeom, backMat);
      group.add(slabMesh);

      if (seamGeomData.seams.length > 0) {
        const seamMat = new THREE.MeshStandardMaterial({ color: 0xe4e4e7, roughness: 0.4 });
        const pocketMat = new THREE.MeshStandardMaterial({ color: 0x090b0f, roughness: 0.9 });

        for (const seam of seamGeomData.seams) {
          if (seam.axis === 'horizontal') {
            const seamGeom = new THREE.BoxGeometry(panel.widthMm + 0.6, 0.35, 0.6);
            const seamMesh = new THREE.Mesh(seamGeom, seamMat);
            seamMesh.position.set(0, 0, seam.backWorldCoord);
            seamMeshes.push(seamMesh);
            group.add(seamMesh);
          } else {
            const seamGeom = new THREE.BoxGeometry(0.6, 0.35, panel.heightMm + 0.6);
            const seamMesh = new THREE.Mesh(seamGeom, seamMat);
            seamMesh.position.set(seam.backWorldCoord, 0, 0);
            seamMeshes.push(seamMesh);
            group.add(seamMesh);
          }
        }

        for (const pocket of seamGeomData.pockets) {
          const pocketGeom = new THREE.BoxGeometry(pocket.sizeX, 1, pocket.sizeZ);
          const pocketMesh = new THREE.Mesh(pocketGeom, pocketMat);
          pocketMesh.position.set(pocket.x, 0, pocket.z);
          pocketMeshes.push(pocketMesh);
          group.add(pocketMesh);
        }
      }
    } else if (isFaceDown) {
      mode = 'face-down-front';
      // Smooth flat PEI front face with calibrated grayscale texture
      const texCanvas = document.createElement('canvas');
      texCanvas.width = panel.cols;
      texCanvas.height = panel.rows;
      const tctx = texCanvas.getContext('2d');
      if (tctx) {
        tctx.putImageData(panel.simulatedData, 0, 0);
      }
      const tex = new THREE.CanvasTexture(texCanvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      tex.needsUpdate = true;

      const slabGeom = new THREE.BoxGeometry(panel.widthMm, 1, panel.heightMm);
      const sideMat = new THREE.MeshStandardMaterial({ color: 0x16191f, roughness: 0.65 });
      const frontMat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.28, // Smooth PEI finish!
        metalness: 0.04,
      });
      const backMat = new THREE.MeshStandardMaterial({ color: 0x111318, roughness: 0.7 });
      slabMesh = new THREE.Mesh(slabGeom, [sideMat, sideMat, frontMat, backMat, sideMat, sideMat]);
      group.add(slabMesh);

      // Subtle 2D seam indicators on front if sectioned
      if (seamGeomData.seams.length > 0) {
        const seamMat = new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.6 });
        for (const seam of seamGeomData.seams) {
          if (seam.axis === 'horizontal') {
            const seamGeom = new THREE.BoxGeometry(panel.widthMm + 0.4, 0.25, 0.5);
            const seamMesh = new THREE.Mesh(seamGeom, seamMat);
            seamMesh.position.set(0, 0, seam.frontWorldCoord);
            seamMeshes.push(seamMesh);
            group.add(seamMesh);
          } else {
            const seamGeom = new THREE.BoxGeometry(0.5, 0.25, panel.heightMm + 0.4);
            const seamMesh = new THREE.Mesh(seamGeom, seamMat);
            seamMesh.position.set(seam.frontWorldCoord, 0, 0);
            seamMeshes.push(seamMesh);
            group.add(seamMesh);
          }
        }
      }
    } else {
      mode = 'face-up';
      // Face-up relief mesh built unscaled (exaggeration = 1) so depth slider only updates transforms
      const segX = Math.max(1, panel.cols - 1);
      const segY = Math.max(1, panel.rows - 1);
      const geom = new THREE.PlaneGeometry(panel.widthMm, panel.heightMm, segX, segY);
      const pos = geom.attributes.position as THREE.BufferAttribute;
      const colors = new Float32Array(pos.count * 3);

      for (let r = 0; r < panel.rows; r++) {
        for (let c = 0; c < panel.cols; c++) {
          const idx = r * panel.cols + c;
          const step = panel.layerGrid[idx] ?? 0;
          pos.setZ(idx, baseZ + step * lh);
          const lum = curve[step] ?? 0;
          const cOff = idx * 3;
          colors[cOff] = lum;
          colors[cOff + 1] = lum;
          colors[cOff + 2] = Math.min(1, lum * 0.99);
        }
      }

      geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geom.computeVertexNormals();
      reliefMesh = new THREE.Mesh(
        geom,
        new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.05 })
      );
      reliefMesh.rotation.x = -Math.PI / 2;
      group.add(reliefMesh);

      backMesh = new THREE.Mesh(
        new THREE.BoxGeometry(panel.widthMm, 1, panel.heightMm),
        new THREE.MeshStandardMaterial({ color: 0x0b0d10, roughness: 0.72 })
      );
      group.add(backMesh);

      if (seamGeomData.seams.length > 0) {
        const seamMat = new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.6 });
        for (const seam of seamGeomData.seams) {
          if (seam.axis === 'horizontal') {
            const seamGeom = new THREE.BoxGeometry(panel.widthMm + 0.4, 0.25, 0.5);
            const seamMesh = new THREE.Mesh(seamGeom, seamMat);
            seamMesh.position.set(0, 0, seam.frontWorldCoord);
            seamMeshes.push(seamMesh);
            group.add(seamMesh);
          } else {
            const seamGeom = new THREE.BoxGeometry(0.5, 0.25, panel.heightMm + 0.4);
            const seamMesh = new THREE.Mesh(seamGeom, seamMat);
            seamMesh.position.set(seam.frontWorldCoord, 0, 0);
            seamMeshes.push(seamMesh);
            group.add(seamMesh);
          }
        }
      }
    }

    const targets: ExaggerationTransformTargets = {
      mode,
      baseZ,
      totalZ,
      unscaledPocketDepth,
      grid,
      slabMesh,
      reliefMesh,
      backMesh,
      pocketMeshes,
      seamMeshes,
    };

    applyExaggerationTransforms(targets, exaggerationRef.current);
    scene.add(group);
    runtime.panelGroup = group;
    runtime.exaggerationTargets = targets;
    runtime.renderNow();
  }, [panel, filament, layout, isFaceDown, showBack, contextRestoreCount]);

  // Transform-only depth exaggeration update (zero geometry/texture rebuilds)
  useEffect(() => {
    const runtime = threeRef.current;
    if (!runtime?.exaggerationTargets) return;
    applyExaggerationTransforms(runtime.exaggerationTargets, exaggeration);
    runtime.scheduleRender();
  }, [exaggeration]);

  const handleResetView = () => {
    orbitRef.current.theta = DEFAULT_THETA;
    orbitRef.current.phi = DEFAULT_PHI;
    orbitRef.current.radius = getDefaultRadius(panel.widthMm, panel.heightMm);
    threeRef.current?.renderNow();
    setLiveAnnouncement('3D camera view reset');
  };

  const handleCanvasKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const orbitStep = e.shiftKey ? 0.05 : 0.14;
    const zoomStep = e.shiftKey ? 15 : 40;
    const key = e.key;

    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      e.preventDefault();
      orbitRef.current.theta += key === 'ArrowLeft' ? orbitStep : -orbitStep;
      threeRef.current?.scheduleRender();
      setLiveAnnouncement(
        `Rotated 3D view ${key === 'ArrowLeft' ? 'left' : 'right'}`
      );
      return;
    }

    if (key === 'ArrowUp' || key === 'ArrowDown') {
      e.preventDefault();
      const delta = key === 'ArrowUp' ? -orbitStep : orbitStep;
      orbitRef.current.phi = Math.max(
        0.18,
        Math.min(Math.PI / 2 - 0.04, orbitRef.current.phi + delta)
      );
      threeRef.current?.scheduleRender();
      setLiveAnnouncement(
        `Tilted 3D view ${key === 'ArrowUp' ? 'up' : 'down'}`
      );
      return;
    }

    if (key === '+' || key === '=' || key === '-' || key === '_') {
      e.preventDefault();
      const zoomingIn = key === '+' || key === '=';
      orbitRef.current.radius = Math.max(
        80,
        Math.min(1100, orbitRef.current.radius + (zoomingIn ? -zoomStep : zoomStep))
      );
      threeRef.current?.scheduleRender();
      setLiveAnnouncement(zoomingIn ? 'Zoomed in 3D view' : 'Zoomed out 3D view');
      return;
    }

    if (key === 'r' || key === 'R' || key === '0') {
      e.preventDefault();
      handleResetView();
      return;
    }

    if ((key === 'f' || key === 'F') && isFaceDown) {
      e.preventDefault();
      setShowBack((prev) => {
        const next = !prev;
        setLiveAnnouncement(next ? 'Showing back with connector pockets' : 'Showing front face');
        return next;
      });
    }
  };

  const panelIdx = Math.max(0, panels.findIndex((p) => p.id === selectedPanelId));

  return (
    <div className="relief-stage">
      <div className="plates-header relief-header">
        <PanelSwitcher
          panels={panels}
          selectedPanelId={selectedPanelId}
          onSelectPanel={onSelectPanel}
        />
        <div className="plates-summary tabular">
          <span>
            Panel {panelIdx + 1} · {Math.round(panel.widthMm)}×{Math.round(panel.heightMm)} mm ·{' '}
            {panel.maxZMm.toFixed(2)} mm thick
          </span>
        </div>
      </div>
      <div className="relief-canvas-wrap">
        <div
          ref={canvasHostRef}
          className="relief-canvas-host"
          role="group"
          aria-roledescription="3D panel preview"
          aria-label={`Panel ${panelIdx + 1} 3D preview. Use arrow keys to orbit, plus or minus to zoom, R to reset view${isFaceDown ? ', F to flip front and back' : ''}.`}
          tabIndex={0}
          onKeyDown={handleCanvasKeyDown}
          style={{ width: '100%', height: '100%' }}
        />
        {webglError && (
          <div
            role="alert"
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 24,
              color: '#fca5a5',
              background: 'rgba(20, 23, 28, 0.88)',
            }}
          >
            {webglError}
          </div>
        )}
      </div>
      <div className="relief-overlay">
        <div className="relief-control tabular">
          {isFaceDown && (
            <button
              type="button"
              className="btn"
              style={{ minHeight: 28, height: 28, padding: '0 10px' }}
              aria-pressed={showBack}
              onClick={() => setShowBack((v) => !v)}
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>{showBack ? 'Showing back (pockets)' : 'Flip to back'}</span>
            </button>
          )}
          <button
            type="button"
            className="btn"
            style={{ minHeight: 28, height: 28, padding: '0 10px' }}
            onClick={handleResetView}
          >
            <Focus size={12} aria-hidden="true" />
            <span>Reset view</span>
          </button>
          <span className="relief-control-meta">{panel.cols}×{panel.rows} px</span>
        </div>
        <div className="relief-control" style={{ gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <label htmlFor={qualityId} className="relief-control-label">
              Quality
            </label>
            <select
              id={qualityId}
              className="select"
              style={{ height: 28, padding: '0 8px', width: 'auto' }}
              value={previewQuality}
              onChange={(e) => onPreviewQualityChange(e.target.value as PreviewQuality)}
            >
              <option value="fast">Fast</option>
              <option value="sharp">Sharp</option>
              <option value="ultra">Ultra</option>
            </select>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <label htmlFor={depthId} className="relief-control-label">
              Depth
            </label>
            <input
              id={depthId}
              type="range"
              min={1}
              max={8}
              step={0.5}
              value={exaggeration}
              onChange={(e) => setExaggeration(Number(e.target.value))}
              style={{ width: 84 }}
            />
            <span className="tabular">{exaggeration.toFixed(1)}×</span>
          </div>
        </div>
      </div>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>
    </div>
  );
}
