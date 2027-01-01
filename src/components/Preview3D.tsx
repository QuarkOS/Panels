import { useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import * as THREE from 'three';
import type { FilamentConfig, LayoutConfig, PreviewQuality, ProcessedPanel } from '../types';
import { getActiveCurve } from '../lib/calibration';
import {
  computePanelSections,
  getConnectorPocketDepthLayers,
  isConnectorEnabled,
} from '../lib/panelPlanning';

interface Preview3DProps {
  panel: ProcessedPanel;
  filament: FilamentConfig;
  layout: LayoutConfig;
  previewQuality: PreviewQuality;
  onPreviewQualityChange: (q: PreviewQuality) => void;
}

function disposeObject3D(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose();
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const mat of mats) {
        if ('map' in mat && mat.map instanceof THREE.Texture) {
          mat.map.dispose();
        }
        mat.dispose();
      }
    }
  });
}

export function Preview3D({
  panel,
  filament,
  layout,
  previewQuality,
  onPreviewQualityChange,
}: Preview3DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [showBack, setShowBack] = useState(false);
  const [exaggeration, setExaggeration] = useState(filament.orientation === 'face-down' ? 1.5 : 3.5);
  const [webglError, setWebglError] = useState<string | null>(null);

  const orbitRef = useRef({
    theta: 0.25,
    phi: 0.85,
    radius: 360,
    isDragging: false,
    lastX: 0,
    lastY: 0,
  });

  const sceneCtxRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    grid: THREE.GridHelper;
    contentGroup: THREE.Group | null;
    texCanvas: HTMLCanvasElement;
    scheduleRender: () => void;
    renderNow: () => void;
  } | null>(null);

  // Mount-only WebGL context, scene, lights, camera, resize & pointer listeners
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    } catch {
      setWebglError('WebGL is unavailable in this browser context.');
      return;
    }

    setWebglError(null);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x14171c, 1);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const width = container.clientWidth || 640;
    const height = container.clientHeight || 420;
    const camera = new THREE.PerspectiveCamera(40, width / Math.max(1, height), 1, 3000);
    renderer.setSize(width, height);

    scene.add(new THREE.AmbientLight(0xffffff, 0.58));
    const key = new THREE.DirectionalLight(0xffffff, 1.15);
    key.position.set(180, 260, 220);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x9ec5ff, 0.45);
    rim.position.set(-200, -140, 140);
    scene.add(rim);

    const grid = new THREE.GridHelper(600, 24, 0x2a2f38, 0x1e222a);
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

    const renderNow = () => {
      updateCamera();
      renderer.render(scene, camera);
    };

    let rafId = 0;
    const scheduleRender = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(renderNow);
    };

    const texCanvas = document.createElement('canvas');
    sceneCtxRef.current = {
      renderer,
      scene,
      camera,
      grid,
      contentGroup: null,
      texCanvas,
      scheduleRender,
      renderNow,
    };

    const dom = renderer.domElement;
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
      orbitRef.current.phi = Math.max(0.18, Math.min(Math.PI / 2 - 0.04, orbitRef.current.phi - dy * 0.008));
      scheduleRender();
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
      scheduleRender();
    };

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
        scheduleRender();
      }
    });
    ro.observe(container);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('pointercancel', onPointerUp);
      dom.removeEventListener('wheel', onWheel);
      if (sceneCtxRef.current?.contentGroup) {
        scene.remove(sceneCtxRef.current.contentGroup);
        disposeObject3D(sceneCtxRef.current.contentGroup);
      }
      grid.geometry.dispose();
      const gridMats = Array.isArray(grid.material) ? grid.material : [grid.material];
      gridMats.forEach((m) => m.dispose());
      sceneCtxRef.current = null;
      renderer.dispose();
    };
  }, []);

  // Update only panel geometry/materials when panel or settings change
  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;

    if (ctx.contentGroup) {
      ctx.scene.remove(ctx.contentGroup);
      disposeObject3D(ctx.contentGroup);
      ctx.contentGroup = null;
    }

    const isFaceDown = filament.orientation === 'face-down';
    const curve = getActiveCurve(filament);
    const baseZ = filament.baseLayers * filament.layerHeightMm;
    const lh = filament.layerHeightMm;
    const totalZ = panel.maxZMm;
    const slabThickness = Math.max(0.6, (isFaceDown ? totalZ : baseZ) * exaggeration);

    const plan = computePanelSections(
      panel.heightMm,
      layout.plateWidthMm,
      layout.plateHeightMm,
      panel.widthMm,
      layout.sectionsPerPanel
    );

    const group = new THREE.Group();

    if (showBack && isFaceDown) {
      const backGeom = new THREE.BoxGeometry(panel.widthMm, slabThickness, panel.heightMm);
      const backMat = new THREE.MeshStandardMaterial({
        color: 0x1a1d24,
        roughness: 0.62,
        metalness: 0.1,
      });
      group.add(new THREE.Mesh(backGeom, backMat));

      if (plan.sectionCount > 1) {
        const pocketDepth = Math.max(
          0.5,
          getConnectorPocketDepthLayers(filament, layout.connectorPocketDepthMm) *
            (filament.variableLayerHeights ? filament.backingLayerHeightMm : lh) *
            exaggeration
        );
        const seamMat = new THREE.MeshStandardMaterial({ color: 0x60a5fa, roughness: 0.4 });
        const pocketMat = new THREE.MeshStandardMaterial({ color: 0x090b0f, roughness: 0.9 });

        for (let s = 1; s < plan.sectionCount; s++) {
          const seamZ = -panel.heightMm / 2 + (s / plan.sectionCount) * panel.heightMm;
          const seamGeom = new THREE.BoxGeometry(panel.widthMm + 0.6, 0.35, 0.6);
          const seamMesh = new THREE.Mesh(seamGeom, seamMat);
          seamMesh.position.set(0, slabThickness / 2 + 0.18, seamZ);
          group.add(seamMesh);

          if (isConnectorEnabled(layout.connectorStyle)) {
            for (const fx of [0.25, 0.75]) {
              const px = -panel.widthMm / 2 + panel.widthMm * fx;
              const pocketGeom = new THREE.BoxGeometry(8.4, pocketDepth, 18);
              const pocketMesh = new THREE.Mesh(pocketGeom, pocketMat);
              pocketMesh.position.set(px, slabThickness / 2 - pocketDepth / 2 + 0.12, seamZ);
              group.add(pocketMesh);
            }
          }
        }
      }
    } else if (isFaceDown) {
      const texCanvas = ctx.texCanvas;
      if (texCanvas.width !== panel.cols || texCanvas.height !== panel.rows) {
        texCanvas.width = panel.cols;
        texCanvas.height = panel.rows;
      }
      const tctx = texCanvas.getContext('2d');
      if (tctx) {
        tctx.putImageData(panel.simulatedData, 0, 0);
      }
      const tex = new THREE.CanvasTexture(texCanvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = ctx.renderer.capabilities.getMaxAnisotropy();
      tex.needsUpdate = true;

      const slabGeom = new THREE.BoxGeometry(panel.widthMm, slabThickness, panel.heightMm);
      const sideMat = new THREE.MeshStandardMaterial({ color: 0x16191f, roughness: 0.65 });
      const frontMat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.28,
        metalness: 0.04,
      });
      const backMat = new THREE.MeshStandardMaterial({ color: 0x111318, roughness: 0.7 });
      group.add(new THREE.Mesh(slabGeom, [sideMat, sideMat, frontMat, backMat, sideMat, sideMat]));

      if (plan.sectionCount > 1) {
        const seamMat = new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.6 });
        for (let s = 1; s < plan.sectionCount; s++) {
          const seamZ = -panel.heightMm / 2 + (s / plan.sectionCount) * panel.heightMm;
          const seamGeom = new THREE.BoxGeometry(panel.widthMm + 0.4, 0.25, 0.5);
          const seamMesh = new THREE.Mesh(seamGeom, seamMat);
          seamMesh.position.set(0, slabThickness / 2 + 0.1, seamZ);
          group.add(seamMesh);
        }
      }
    } else {
      const segX = Math.max(1, panel.cols - 1);
      const segY = Math.max(1, panel.rows - 1);
      const geom = new THREE.PlaneGeometry(panel.widthMm, panel.heightMm, segX, segY);
      const pos = geom.attributes.position as THREE.BufferAttribute;
      const colors = new Float32Array(pos.count * 3);

      for (let r = 0; r < panel.rows; r++) {
        for (let c = 0; c < panel.cols; c++) {
          const idx = r * panel.cols + c;
          const step = panel.layerGrid[idx] ?? 0;
          pos.setZ(idx, (baseZ + step * lh) * exaggeration);
          const lum = curve[step] ?? 0;
          const cOff = idx * 3;
          colors[cOff] = lum;
          colors[cOff + 1] = lum;
          colors[cOff + 2] = Math.min(1, lum * 0.99);
        }
      }

      geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geom.computeVertexNormals();
      const mesh = new THREE.Mesh(
        geom,
        new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.05 })
      );
      mesh.rotation.x = -Math.PI / 2;
      group.add(mesh);

      const backMesh = new THREE.Mesh(
        new THREE.BoxGeometry(panel.widthMm, slabThickness, panel.heightMm),
        new THREE.MeshStandardMaterial({ color: 0x0b0d10, roughness: 0.72 })
      );
      backMesh.position.y = -slabThickness / 2;
      group.add(backMesh);
    }

    ctx.scene.add(group);
    ctx.contentGroup = group;
    ctx.grid.position.y = -slabThickness / 2 - 2;
    orbitRef.current.radius = Math.max(panel.widthMm, panel.heightMm) * 1.48;
    ctx.renderNow();
  }, [panel, filament, layout, showBack, exaggeration]);

  return (
    <div className="relief-stage">
      <div className="relief-canvas-wrap" ref={containerRef}>
        {webglError && (
          <div style={{ padding: 24, color: '#fca5a5' }}>{webglError}</div>
        )}
      </div>
      <div className="relief-overlay">
        <div className="relief-control tabular">
          <button
            type="button"
            className="btn"
            style={{ height: 26, padding: '0 10px' }}
            onClick={() => setShowBack((v) => !v)}
          >
            <RotateCcw size={12} />
            <span>{showBack ? 'Showing back (pockets)' : 'Flip to back'}</span>
          </button>
          <span>{panel.cols}×{panel.rows} px</span>
          <span>{panel.maxZMm.toFixed(2)} mm thick</span>
        </div>
        <div className="relief-control" style={{ gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>Quality</span>
            <select
              className="select"
              style={{ height: 26, padding: '0 8px', width: 'auto' }}
              value={previewQuality}
              onChange={(e) => onPreviewQualityChange(e.target.value as PreviewQuality)}
            >
              <option value="fast">Fast</option>
              <option value="sharp">Sharp</option>
              <option value="ultra">Ultra</option>
            </select>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>Depth</span>
            <input
              type="range"
              min={1}
              max={8}
              step={0.5}
              value={exaggeration}
              onChange={(e) => setExaggeration(Number(e.target.value))}
              style={{ width: 80 }}
            />
            <span className="tabular">{exaggeration.toFixed(1)}×</span>
          </div>
        </div>
      </div>
    </div>
  );
}
