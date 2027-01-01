import React, { useEffect, useRef, useState } from 'react';
import type { CropBox, LayoutConfig, PanelConfig } from '../types';
import { getPanelHeightMm } from '../lib/imageProcessor';
import { moveCropBox, resizeCropBoxAspectLocked } from '../lib/canvasKeyboard';
import {
  computePanelSections,
  getPocketPositionsAlongSeam,
  isConnectorEnabled,
  type NormalizedSeamPositions,
} from '../lib/panelPlanning';

interface CropCanvasProps {
  source: HTMLImageElement | HTMLCanvasElement;
  panels: PanelConfig[];
  layout: LayoutConfig;
  selectedPanelId: number;
  pendingBoxesPrompt: boolean;
  seamOverlays?: Record<number, NormalizedSeamPositions>;
  onSelectPanel: (id: number) => void;
  onUpdateCropBox: (id: number, box: CropBox) => void;
  onMatchAllSizes: () => void;
  onSyncWallStagger: () => void;
  onResetBoxes: () => void;
  onApplyBoxesMode: () => void;
  onDismissBoxesPrompt: () => void;
  onBeginGesture?: () => void;
  onEndGesture?: () => void;
}

type HandleId = 'nw' | 'ne' | 'sw' | 'se';

export function CropCanvas({
  source,
  panels,
  layout,
  selectedPanelId,
  pendingBoxesPrompt,
  seamOverlays,
  onSelectPanel,
  onUpdateCropBox,
  onMatchAllSizes,
  onSyncWallStagger,
  onResetBoxes,
  onApplyBoxesMode,
  onDismissBoxesPrompt,
  onBeginGesture,
  onEndGesture,
}: CropCanvasProps) {
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const imageWrapRef = useRef<HTMLDivElement>(null);
  const [srcDims, setSrcDims] = useState({ w: 1800, h: 780 });
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const dragRef = useRef<{
    panelId: number;
    mode: 'move' | HandleId;
    startClientX: number;
    startClientY: number;
    startBox: CropBox;
    imgRect: DOMRect;
    panelAspect: number;
  } | null>(null);

  // Render source image onto preview canvas
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const w =
      source instanceof HTMLCanvasElement
        ? source.width
        : source.naturalWidth || source.width;
    const h =
      source instanceof HTMLCanvasElement
        ? source.height
        : source.naturalHeight || source.height;
    if (w <= 0 || h <= 0) return;
    setSrcDims({ w, h });
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(source, 0, 0, w, h);
    }
  }, [source]);

  const startDrag = (
    e: React.PointerEvent,
    panel: PanelConfig,
    mode: 'move' | HandleId
  ) => {
    if (!panel.cropBox || !imageWrapRef.current) return;
    e.stopPropagation();
    onSelectPanel(panel.id);
    onBeginGesture?.();
    const imgRect = imageWrapRef.current.getBoundingClientRect();
    const panelH = getPanelHeightMm(panel, layout);
    const panelAspect = layout.panelWidthMm / Math.max(1, panelH);

    dragRef.current = {
      panelId: panel.id,
      mode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startBox: { ...panel.cropBox },
      imgRect,
      panelAspect,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = (e.clientX - d.startClientX) / Math.max(1, d.imgRect.width);
    const dy = (e.clientY - d.startClientY) / Math.max(1, d.imgRect.height);

    if (d.mode === 'move') {
      onUpdateCropBox(d.panelId, moveCropBox(d.startBox, dx, dy));
    } else {
      // Corner resize strictly locking physical aspect ratio: (w * srcW) / (h * srcH) === panelAspect
      const s = d.startBox;
      const anchorX = d.mode === 'nw' || d.mode === 'sw' ? s.x + s.w : s.x;
      const anchorY = d.mode === 'nw' || d.mode === 'ne' ? s.y + s.h : s.y;

      const rawH =
        d.mode === 'nw' || d.mode === 'ne' ? s.h - dy : s.h + dy;
      const clampedH = Math.max(0.12, Math.min(1.6, rawH));
      const lockedW = (clampedH * srcDims.h * d.panelAspect) / Math.max(1, srcDims.w);

      const nextX = d.mode === 'nw' || d.mode === 'sw' ? anchorX - lockedW : anchorX;
      const nextY = d.mode === 'nw' || d.mode === 'ne' ? anchorY - clampedH : anchorY;

      onUpdateCropBox(d.panelId, {
        x: nextX,
        y: nextY,
        w: lockedW,
        h: clampedH,
      });
    }
  };

  const endDrag = (e: React.PointerEvent) => {
    if (dragRef.current) {
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      dragRef.current = null;
      onEndGesture?.();
    }
  };

  const handleCropKeyDown = (
    e: React.KeyboardEvent<HTMLDivElement>,
    panel: PanelConfig,
    panelIndex: number
  ) => {
    const box = panel.cropBox;
    if (!box) return;

    if (
      e.key === 'ArrowLeft' ||
      e.key === 'ArrowRight' ||
      e.key === 'ArrowUp' ||
      e.key === 'ArrowDown'
    ) {
      e.preventDefault();
      const step = e.shiftKey ? 0.05 : 0.01;
      const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
      const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0;
      const next = moveCropBox(box, dx, dy);
      onSelectPanel(panel.id);
      onUpdateCropBox(panel.id, next);
      setLiveAnnouncement(
        `Panel ${panelIndex + 1} crop moved to X ${Math.round(next.x * 100)}%, Y ${Math.round(next.y * 100)}%`
      );
      return;
    }

    const isGrow = e.key === '+' || e.key === '=' || e.key === ']' || e.key === '}';
    const isShrink = e.key === '-' || e.key === '_' || e.key === '[' || e.key === '{';
    if (isGrow || isShrink) {
      e.preventDefault();
      const isLargeStep =
        e.key === '_' ||
        e.key === '}' ||
        e.key === '{' ||
        (e.shiftKey && e.code !== 'Equal');
      const magnitude = isLargeStep ? 0.06 : 0.02;
      const deltaH = isGrow ? magnitude : -magnitude;
      const panelH = getPanelHeightMm(panel, layout);
      const panelAspect = layout.panelWidthMm / Math.max(1, panelH);
      const next = resizeCropBoxAspectLocked(box, deltaH, srcDims.w, srcDims.h, panelAspect);
      onSelectPanel(panel.id);
      onUpdateCropBox(panel.id, next);
      setLiveAnnouncement(
        `Panel ${panelIndex + 1} crop resized to ${Math.round(next.w * 100)}% by ${Math.round(next.h * 100)}%`
      );
    }
  };

  const selectedIndex = panels.findIndex((p) => p.id === selectedPanelId) + 1;
  const activeModeLabel =
    layout.mappingMode === 'panel' ? 'Panel-locked' : 'Wall-locked';
  const showModeBanner = pendingBoxesPrompt && layout.mappingMode !== 'boxes';

  return (
    <div className="crop-stage">
      {showModeBanner && (
        <div className="crop-mode-banner" role="status" aria-live="polite">
          <span>
            Crop boxes edited while <strong>{activeModeLabel}</strong> mode is active. Switch to{' '}
            <strong>Custom character boxes</strong> to apply these frames?
          </span>
          <div className="crop-mode-banner-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={onApplyBoxesMode}
            >
              Apply Custom character boxes
            </button>
            <button
              type="button"
              className="btn"
              onClick={onDismissBoxesPrompt}
            >
              Keep {activeModeLabel}
            </button>
          </div>
        </div>
      )}
      <div className="crop-viewport">
        <div
          className="crop-image-wrap"
          ref={imageWrapRef}
          style={{ aspectRatio: `${srcDims.w} / ${srcDims.h}` }}
        >
          <canvas ref={previewCanvasRef} className="crop-source-canvas" />

          {panels.map((panel, i) => {
            const box = panel.cropBox;
            if (!box) return null;
            const isSelected = panel.id === selectedPanelId;
            const panelH = getPanelHeightMm(panel, layout);
            const plan = computePanelSections(
              panelH,
              layout.plateWidthMm,
              layout.plateHeightMm,
              layout.panelWidthMm,
              layout.sectionsPerPanel
            );
            const showPockets = isConnectorEnabled(layout.connectorStyle);
            const panelOverlay = seamOverlays?.[panel.id];
            const rowFractions =
              panelOverlay && panelOverlay.rowFractions.length === Math.max(0, plan.segRows - 1)
                ? panelOverlay.rowFractions
                : Array.from({ length: Math.max(0, plan.segRows - 1) }, (_, s) => (s + 1) / plan.segRows);
            const colFractions =
              panelOverlay && panelOverlay.colFractions.length === Math.max(0, plan.segCols - 1)
                ? panelOverlay.colFractions
                : Array.from({ length: Math.max(0, plan.segCols - 1) }, (_, s) => (s + 1) / plan.segCols);

            const colStops = [0, ...colFractions, 1];
            const rowStops = [0, ...rowFractions, 1];

            const hPocketPcts: number[] = [];
            if (showPockets) {
              for (let sc = 0; sc < colStops.length - 1; sc++) {
                const spanFrac = colStops[sc + 1] - colStops[sc];
                const segWidthMm = spanFrac * layout.panelWidthMm;
                for (const pos of getPocketPositionsAlongSeam(segWidthMm)) {
                  hPocketPcts.push((colStops[sc] + (pos / Math.max(1, segWidthMm)) * spanFrac) * 100);
                }
              }
            }
            const vPocketPcts: number[] = [];
            if (showPockets) {
              for (let sr = 0; sr < rowStops.length - 1; sr++) {
                const spanFrac = rowStops[sr + 1] - rowStops[sr];
                const segHeightMm = spanFrac * panelH;
                for (const pos of getPocketPositionsAlongSeam(segHeightMm)) {
                  vPocketPcts.push((rowStops[sr] + (pos / Math.max(1, segHeightMm)) * spanFrac) * 100);
                }
              }
            }

            return (
              <div
                key={panel.id}
                role="group"
                aria-roledescription="crop box"
                aria-label={`Panel ${i + 1} crop box, position ${Math.round(box.x * 100)}% by ${Math.round(box.y * 100)}%, size ${Math.round(box.w * 100)}% by ${Math.round(box.h * 100)}%`}
                tabIndex={0}
                className={`crop-box ${isSelected ? 'selected' : ''}`}
                style={{
                  left: `${box.x * 100}%`,
                  top: `${box.y * 100}%`,
                  width: `${box.w * 100}%`,
                  height: `${box.h * 100}%`,
                }}
                onFocus={() => {
                  if (!isSelected) onSelectPanel(panel.id);
                }}
                onKeyDown={(e) => handleCropKeyDown(e, panel, i)}
                onPointerDown={(e) => startDrag(e, panel, 'move')}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                title={`Panel ${i + 1}: drag or use arrow keys to move, + / - to resize (aspect ratio locked)`}
              >
                {rowFractions.map((rowFrac, s) => (
                  <div
                    key={`h-${s}`}
                    className="crop-seam h"
                    style={{ top: `${rowFrac * 100}%` }}
                  >
                    {hPocketPcts.map((pct, k) => (
                      <span key={k} className="crop-pocket h" style={{ left: `${pct}%` }} />
                    ))}
                  </div>
                ))}
                {colFractions.map((colFrac, s) => (
                  <div
                    key={`v-${s}`}
                    className="crop-seam v"
                    style={{ left: `${colFrac * 100}%` }}
                  >
                    {vPocketPcts.map((pct, k) => (
                      <span key={k} className="crop-pocket v" style={{ top: `${pct}%` }} />
                    ))}
                  </div>
                ))}

                <span className={`crop-label tabular ${isSelected ? 'selected' : ''}`}>
                  P{i + 1}
                </span>

                {isSelected && (
                  <>
                    <span
                      className="crop-handle nw"
                      onPointerDown={(e) => startDrag(e, panel, 'nw')}
                      onPointerMove={onPointerMove}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                    />
                    <span
                      className="crop-handle ne"
                      onPointerDown={(e) => startDrag(e, panel, 'ne')}
                      onPointerMove={onPointerMove}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                    />
                    <span
                      className="crop-handle sw"
                      onPointerDown={(e) => startDrag(e, panel, 'sw')}
                      onPointerMove={onPointerMove}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                    />
                    <span
                      className="crop-handle se"
                      onPointerDown={(e) => startDrag(e, panel, 'se')}
                      onPointerMove={onPointerMove}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                    />
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="crop-action-bar">
        <span className="crop-hint">
          Drag or use arrow keys to move boxes. Drag corners or press + / − to resize (aspect ratio locked).
        </span>
        <div className="crop-actions">
          <button type="button" className="btn" onClick={onMatchAllSizes}>
            Match all sizes to P{selectedIndex}
          </button>
          <button type="button" className="btn" onClick={onSyncWallStagger}>
            Sync wall stagger
          </button>
          <button type="button" className="btn" onClick={onResetBoxes}>
            Reset boxes
          </button>
        </div>
      </div>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>
    </div>
  );
}
