import React, { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';
import { HelpCircle, Sparkles, Upload } from 'lucide-react';
import type {
  CropBox,
  FilamentConfig,
  LayoutConfig,
  MappingMode,
  PanelConfig,
  PreviewQuality,
  ProcessedPanel,
  ViewMode,
  WallOverlayMode,
} from '../types';
import { getTotalDetailLayers } from '../lib/calibration';
import { computeWallBounds, getLayerMapGradientCss } from '../lib/imageProcessor';
import { clampPanelOffsetMm, stepPanelOffsetMm } from '../lib/canvasKeyboard';
import {
  computeContentAwareSeamCuts,
  computePanelSections,
  getNormalizedSeamPositions,
  type NormalizedSeamPositions,
} from '../lib/panelPlanning';
import { getSeamTooltip } from '../lib/connectorCopy';
import { ErrorBoundary, ErrorFallbackCard } from './ErrorBoundary';
import { handleTabListKeyDown } from './tablistKeyboard';

const Preview3D = lazy(() => import('./Preview3D').then((m) => ({ default: m.Preview3D })));
const CropCanvas = lazy(() => import('./CropCanvas').then((m) => ({ default: m.CropCanvas })));
const PlatesPreview = lazy(() => import('./PlatesPreview').then((m) => ({ default: m.PlatesPreview })));

interface WallCanvasProps {
  source: HTMLImageElement | HTMLCanvasElement;
  panels: PanelConfig[];
  processedPanels: ProcessedPanel[];
  layout: LayoutConfig;
  filament: FilamentConfig;
  selectedPanelId: number;
  viewMode: ViewMode;
  wallOverlay: WallOverlayMode;
  previewQuality: PreviewQuality;
  usingSampleArt: boolean;
  pendingBoxesPrompt: boolean;
  onSelectPanel: (id: number) => void;
  onUpdatePanelOffset: (id: number, yOffsetMm: number) => void;
  onPanelDragChange?: (panelId: number | null) => void;
  onUpdateCropBox: (id: number, box: CropBox) => void;
  onMatchAllSizes: () => void;
  onSyncWallStagger: () => void;
  onResetBoxes: () => void;
  onMappingModeChange: (mode: MappingMode) => void;
  onApplyBoxesMode: () => void;
  onDismissBoxesPrompt: () => void;
  onViewModeChange: (mode: ViewMode) => void;
  onWallOverlayChange: (overlay: WallOverlayMode) => void;
  onPreviewQualityChange: (q: PreviewQuality) => void;
  onUploadClick: () => void;
  onOpenAiPrompt?: () => void;
  onOpenGuide?: () => void;
  onImageFile: (file: File) => void;
  onConfigFile: (file: File) => void;
  onUnsupportedFile: (file: File) => void;
  onBeginGesture?: () => void;
  onEndGesture?: () => void;
}

export function WallCanvas({
  source,
  panels,
  processedPanels,
  layout,
  filament,
  selectedPanelId,
  viewMode,
  wallOverlay,
  previewQuality,
  usingSampleArt,
  pendingBoxesPrompt,
  onSelectPanel,
  onUpdatePanelOffset,
  onPanelDragChange,
  onUpdateCropBox,
  onMatchAllSizes,
  onSyncWallStagger,
  onResetBoxes,
  onMappingModeChange,
  onApplyBoxesMode,
  onDismissBoxesPrompt,
  onViewModeChange,
  onWallOverlayChange,
  onPreviewQualityChange,
  onUploadClick,
  onOpenAiPrompt,
  onOpenGuide,
  onImageFile,
  onConfigFile,
  onUnsupportedFile,
  onBeginGesture,
  onEndGesture,
}: WallCanvasProps) {
  const viewTabsId = useId();
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const lastDrawnRef = useRef<Map<number, { canvas: HTMLCanvasElement; data: ImageData }>>(new Map());
  const panelRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const [viewportSize, setViewportSize] = useState({ w: 800, h: 520 });
  const [isDragOver, setIsDragOver] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const dragState = useRef<{
    panelId: number;
    startY: number;
    startOffset: number;
    lastEmittedOffset: number;
    pxPerMm: number;
    minYMm: number;
    totalWidthMm: number;
    totalHeightMm: number;
  } | null>(null);
  const kbDragLockRef = useRef<{
    panelId: number;
    startOffset: number;
    pxPerMm: number;
    minYMm: number;
    totalWidthMm: number;
    totalHeightMm: number;
    timer: number | null;
  } | null>(null);
  const [, setKbLockVersion] = useState(0);
  const seamOverlayCacheRef = useRef<
    WeakMap<ProcessedPanel, { key: string; value: NormalizedSeamPositions }>
  >(new WeakMap());
  const lastSeamOverlaysRef = useRef<Record<number, NormalizedSeamPositions>>({});

  useEffect(() => {
    return () => {
      if (kbDragLockRef.current?.timer !== null && kbDragLockRef.current?.timer !== undefined) {
        window.clearTimeout(kbDragLockRef.current.timer);
      }
    };
  }, []);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el || viewMode !== 'wall') return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ w: rect.width, h: rect.height });
      }
    };
    measure();
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setViewportSize({
          w: entry.contentRect.width,
          h: entry.contentRect.height,
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewMode]);

  useEffect(() => {
    if (viewMode !== 'wall') return;
    for (const pp of processedPanels) {
      const canvas = canvasRefs.current.get(pp.id);
      if (!canvas) continue;
      const imgData =
        wallOverlay === 'source'
          ? pp.sourceData
          : wallOverlay === 'layers'
            ? pp.layerMapData
            : pp.simulatedData;
      const prev = lastDrawnRef.current.get(pp.id);
      if (prev && prev.canvas === canvas && prev.data === imgData) {
        continue;
      }
      if (canvas.width !== pp.cols || canvas.height !== pp.rows) {
        canvas.width = pp.cols;
        canvas.height = pp.rows;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      ctx.putImageData(imgData, 0, 0);
      lastDrawnRef.current.set(pp.id, { canvas, data: imgData });
    }
  }, [processedPanels, viewMode, wallOverlay]);

  const bounds = computeWallBounds(panels, layout);
  const padX = 56;
  const padY = 80;
  const availW = Math.max(120, viewportSize.w - padX);
  const availH = Math.max(120, viewportSize.h - padY);
  const activeLock = dragState.current ?? kbDragLockRef.current;
  const displayMinYMm = activeLock ? activeLock.minYMm : bounds.minYMm;
  const displayTotalWidthMm = activeLock ? activeLock.totalWidthMm : bounds.totalWidthMm;
  const displayTotalHeightMm = activeLock ? activeLock.totalHeightMm : bounds.totalHeightMm;
  const pxPerMm = activeLock
    ? activeLock.pxPerMm
    : Math.min(availW / Math.max(1, bounds.totalWidthMm), availH / Math.max(1, bounds.totalHeightMm));

  const frameW = displayTotalWidthMm * pxPerMm;
  const frameH = displayTotalHeightMm * pxPerMm;
  const centerLineY = (0 - displayMinYMm) * pxPerMm;
  const maxDetailLayers = getTotalDetailLayers(filament);

  const selectedProcessed =
    processedPanels.find((p) => p.id === selectedPanelId) ?? processedPanels[0];

  const maxStep = getTotalDetailLayers(filament);
  const seamOverlays = useMemo(() => {
    if (dragState.current !== null && Object.keys(lastSeamOverlaysRef.current).length > 0) {
      return lastSeamOverlaysRef.current;
    }
    const seamConfigKey = [
      layout.plateWidthMm,
      layout.plateHeightMm,
      layout.sectionsPerPanel,
      layout.seamContentAware !== false ? 1 : 0,
      layout.seamSearchWindowMm ?? 10,
      maxStep,
      filament.orientation,
    ].join('|');
    const cache = seamOverlayCacheRef.current;
    const overlays: Record<number, NormalizedSeamPositions> = {};
    for (const pp of processedPanels) {
      const cached = cache.get(pp);
      if (cached && cached.key === seamConfigKey) {
        overlays[pp.id] = cached.value;
        continue;
      }
      const secPlan = computePanelSections(
        pp.heightMm,
        layout.plateWidthMm,
        layout.plateHeightMm,
        pp.widthMm,
        layout.sectionsPerPanel
      );
      let pos: NormalizedSeamPositions;
      if (secPlan.segRows <= 1 && secPlan.segCols <= 1) {
        pos = { rowFractions: [], colFractions: [] };
      } else {
        const seamCuts = computeContentAwareSeamCuts(pp, secPlan, {
          enabled: layout.seamContentAware !== false,
          searchWindowMm: layout.seamSearchWindowMm ?? 10,
          maxStep,
          orientation: filament.orientation,
          plateWidthMm: layout.plateWidthMm,
          plateHeightMm: layout.plateHeightMm,
        });
        pos = getNormalizedSeamPositions(pp, seamCuts, filament.orientation);
      }
      cache.set(pp, { key: seamConfigKey, value: pos });
      overlays[pp.id] = pos;
    }
    lastSeamOverlaysRef.current = overlays;
    return overlays;
  }, [
    processedPanels,
    layout.plateWidthMm,
    layout.plateHeightMm,
    layout.sectionsPerPanel,
    layout.seamContentAware,
    layout.seamSearchWindowMm,
    maxStep,
    filament.orientation,
  ]);

  const handlePanelPointerDown = (
    e: React.PointerEvent,
    panelId: number,
    currentOffset: number
  ) => {
    e.stopPropagation();
    onSelectPanel(panelId);
    onBeginGesture?.();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events without active pointer capture
    }
    dragState.current = {
      panelId,
      startY: e.clientY,
      startOffset: currentOffset,
      lastEmittedOffset: currentOffset,
      pxPerMm,
      minYMm: displayMinYMm,
      totalWidthMm: displayTotalWidthMm,
      totalHeightMm: displayTotalHeightMm,
    };
    onPanelDragChange?.(panelId);
  };

  const handlePanelPointerMove = (e: React.PointerEvent) => {
    const ds = dragState.current;
    if (!ds) return;
    const dyPx = ds.startY - e.clientY;
    const rawOffset = ds.startOffset + dyPx / Math.max(0.05, ds.pxPerMm);
    const step = e.shiftKey ? 1 : 5;
    const snapped = clampPanelOffsetMm(Math.round(rawOffset / step) * step);
    if (snapped === ds.lastEmittedOffset) return;
    ds.lastEmittedOffset = snapped;
    onUpdatePanelOffset(ds.panelId, snapped);
  };

  const handlePanelPointerUp = (e: React.PointerEvent) => {
    if (dragState.current) {
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      dragState.current = null;
      onPanelDragChange?.(null);
      onEndGesture?.();
    }
  };

  const activePanelId = bounds.panelRects.some((r) => r.id === selectedPanelId)
    ? selectedPanelId
    : bounds.panelRects[0]?.id;

  const handlePanelKeyDown = (
    e: React.KeyboardEvent<HTMLDivElement>,
    panelIndex: number,
    panelId: number,
    currentOffset: number
  ) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const delta = e.key === 'ArrowRight' ? 1 : -1;
      const nextIndex = Math.max(0, Math.min(bounds.panelRects.length - 1, panelIndex + delta));
      const nextRect = bounds.panelRects[nextIndex];
      if (nextRect) {
        onSelectPanel(nextRect.id);
        panelRefs.current.get(nextRect.id)?.focus();
        const nextSign = nextRect.yOffsetMm > 0 ? '+' : '';
        setLiveAnnouncement(
          `Panel ${nextIndex + 1} selected, stagger offset ${nextSign}${Math.round(nextRect.yOffsetMm)} mm`
        );
      }
      return;
    }

    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const direction: 1 | -1 = e.key === 'ArrowUp' ? 1 : -1;
      const nextOffset = stepPanelOffsetMm(currentOffset, direction, e.shiftKey);
      if (!kbDragLockRef.current || kbDragLockRef.current.panelId !== panelId) {
        if (kbDragLockRef.current?.timer !== null && kbDragLockRef.current?.timer !== undefined) {
          window.clearTimeout(kbDragLockRef.current.timer);
        }
        kbDragLockRef.current = {
          panelId,
          startOffset: currentOffset,
          pxPerMm,
          minYMm: displayMinYMm,
          totalWidthMm: displayTotalWidthMm,
          totalHeightMm: displayTotalHeightMm,
          timer: null,
        };
      } else if (kbDragLockRef.current.timer !== null) {
        window.clearTimeout(kbDragLockRef.current.timer);
      }
      kbDragLockRef.current.timer = window.setTimeout(() => {
        kbDragLockRef.current = null;
        setKbLockVersion((v) => v + 1);
      }, 220);
      onSelectPanel(panelId);
      onUpdatePanelOffset(panelId, nextOffset);
      const nextSign = nextOffset > 0 ? '+' : '';
      setLiveAnnouncement(`Panel ${panelIndex + 1} stagger offset ${nextSign}${nextOffset} mm`);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.json') || file.type === 'application/json') {
      onConfigFile(file);
    } else if (
      file.type.startsWith('image/') ||
      (file.type === '' && /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name))
    ) {
      onImageFile(file);
    } else {
      onUnsupportedFile(file);
    }
  };

  const isDarkStage = viewMode !== 'wall';
  const viewModeTabs: ReadonlyArray<{ id: ViewMode; label: string }> = [
    { id: 'wall', label: 'Wall' },
    { id: 'crop', label: 'Crop panels' },
    { id: 'plates', label: 'Plates' },
    { id: '3d', label: '3D' },
  ];
  const viewModeIds = viewModeTabs.map((t) => t.id);
  const wallOverlayTabs: ReadonlyArray<{ id: WallOverlayMode; label: string }> = [
    { id: 'simulated', label: 'Simulated' },
    { id: 'layers', label: 'Layers' },
    { id: 'source', label: 'Source' },
  ];
  const wallOverlayIds = wallOverlayTabs.map((t) => t.id);
  const stagePanelId = `${viewTabsId}-stage-panel`;

  return (
    <main
      className={['stage', isDarkStage && 'stage-dark', isDragOver && 'drag-over']
        .filter(Boolean)
        .join(' ')}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
    >
      <div className="stage-toolbar">
        <div
          className={isDarkStage ? 'segmented' : 'segmented light'}
          role="tablist"
          aria-label="View mode"
        >
          {viewModeTabs.map((tab, idx) => {
            const isSelected = viewMode === tab.id;
            return (
              <button
                key={tab.id}
                id={`${viewTabsId}-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-controls={stagePanelId}
                tabIndex={isSelected ? 0 : -1}
                className={`seg-btn ${isSelected ? 'active' : ''}`}
                onClick={() => onViewModeChange(tab.id)}
                onKeyDown={(e) => handleTabListKeyDown(e, viewModeIds, idx, onViewModeChange)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="stage-meta tabular">
          {(viewMode === 'wall' || viewMode === 'crop') && (
            <select
              aria-label="Mapping mode"
              className="stage-mapping-select"
              value={layout.mappingMode}
              onChange={(e) => onMappingModeChange(e.target.value as MappingMode)}
              title="Image-to-panel mapping mode"
            >
              <option value="wall">Wall-locked</option>
              <option value="boxes">Custom character boxes</option>
              <option value="panel">Panel-locked</option>
            </select>
          )}
          {viewMode === 'wall' && (
            <div className="segmented light" role="tablist" aria-label="Wall overlay">
              {wallOverlayTabs.map((tab, idx) => {
                const isSelected = wallOverlay === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    tabIndex={isSelected ? 0 : -1}
                    className={`seg-btn ${isSelected ? 'active' : ''}`}
                    onClick={() => onWallOverlayChange(tab.id)}
                    onKeyDown={(e) =>
                      handleTabListKeyDown(e, wallOverlayIds, idx, onWallOverlayChange)
                    }
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          )}
          {viewMode === 'wall' && (
            <span className="stage-dims-pill">
              {(bounds.totalWidthMm / 10).toFixed(1)} × {(bounds.totalHeightMm / 10).toFixed(1)} cm
            </span>
          )}
        </div>
      </div>

      <div
        id={stagePanelId}
        role="tabpanel"
        aria-labelledby={`${viewTabsId}-tab-${viewMode}`}
        className="stage-tabpanel"
      >

      {viewMode === 'crop' ? (
        <ErrorBoundary
          resetKeys={[viewMode, selectedPanelId, source]}
          fallback={({ reset }) => (
            <ErrorFallbackCard
              variant="view"
              title="Crop Panels view encountered an error"
              description="Your artwork and panel settings are still safe. Return to the 2D wall view or retry this view."
              primaryLabel="Return to Wall View"
              onPrimary={() => {
                reset();
                onViewModeChange('wall');
              }}
              secondaryLabel="Retry"
              onSecondary={reset}
            />
          )}
        >
          <Suspense fallback={<div className="stage-loading">Loading crop view…</div>}>
            <CropCanvas
              source={source}
              panels={panels}
              layout={layout}
              selectedPanelId={selectedPanelId}
              pendingBoxesPrompt={pendingBoxesPrompt}
              seamOverlays={seamOverlays}
              onSelectPanel={onSelectPanel}
              onUpdateCropBox={onUpdateCropBox}
              onMatchAllSizes={onMatchAllSizes}
              onSyncWallStagger={onSyncWallStagger}
              onResetBoxes={onResetBoxes}
              onApplyBoxesMode={onApplyBoxesMode}
              onDismissBoxesPrompt={onDismissBoxesPrompt}
              onBeginGesture={onBeginGesture}
              onEndGesture={onEndGesture}
            />
          </Suspense>
        </ErrorBoundary>
      ) : viewMode === 'plates' && selectedProcessed ? (
        <ErrorBoundary
          resetKeys={[viewMode, selectedPanelId, source]}
          fallback={({ reset }) => (
            <ErrorFallbackCard
              variant="view"
              title="Plates preview encountered an error"
              description="Your artwork and panel settings are still safe. Return to the 2D wall view or retry this view."
              primaryLabel="Return to Wall View"
              onPrimary={() => {
                reset();
                onViewModeChange('wall');
              }}
              secondaryLabel="Retry"
              onSecondary={reset}
            />
          )}
        >
          <Suspense fallback={<div className="stage-loading">Loading plates preview…</div>}>
            <PlatesPreview
              panels={panels}
              selectedPanelId={selectedPanelId}
              panel={selectedProcessed}
              layout={layout}
              filament={filament}
              onSelectPanel={onSelectPanel}
            />
          </Suspense>
        </ErrorBoundary>
      ) : viewMode === '3d' && selectedProcessed ? (
        <ErrorBoundary
          resetKeys={[viewMode, selectedPanelId, source]}
          fallback={({ reset }) => (
            <ErrorFallbackCard
              variant="view"
              title="3D preview encountered an error"
              description="Your artwork and panel settings are still safe. Return to the 2D wall view or retry rendering 3D."
              primaryLabel="Return to Wall View"
              onPrimary={() => {
                reset();
                onViewModeChange('wall');
              }}
              secondaryLabel="Retry"
              onSecondary={reset}
            />
          )}
        >
          <Suspense fallback={<div className="stage-loading">Loading 3D preview…</div>}>
            <Preview3D
              panels={panels}
              selectedPanelId={selectedPanelId}
              panel={selectedProcessed}
              filament={filament}
              layout={layout}
              previewQuality={previewQuality}
              onSelectPanel={onSelectPanel}
              onPreviewQualityChange={onPreviewQualityChange}
            />
          </Suspense>
        </ErrorBoundary>
      ) : (
        <div className="wall-viewport" ref={viewportRef}>
          <div
            className="wall-frame"
            style={{ width: `${frameW}px`, height: `${frameH}px` }}
          >
            <div
              className="wall-baseline"
              style={{ top: `${centerLineY}px` }}
              aria-hidden="true"
            />
            {bounds.panelRects.map((rect, i) => {
              const isSelected = rect.id === selectedPanelId;
              const isTabbable = rect.id === activePanelId;
              const isActiveStaggerPanel = activeLock !== null && activeLock.panelId === rect.id;
              const left = rect.x * pxPerMm;
              const baseY = isActiveStaggerPanel
                ? -activeLock.startOffset - rect.height / 2
                : rect.y;
              const top = (baseY - displayMinYMm) * pxPerMm;
              const staggerDeltaPx = isActiveStaggerPanel
                ? (activeLock.startOffset - rect.yOffsetMm) * pxPerMm
                : 0;
              const w = rect.width * pxPerMm;
              const h = rect.height * pxPerMm;
              const roundedOffset = Math.round(rect.yOffsetMm);
              const sign = roundedOffset > 0 ? '+' : '';
              const secPlan = computePanelSections(
                rect.height,
                layout.plateWidthMm,
                layout.plateHeightMm,
                rect.width,
                layout.sectionsPerPanel
              );
              return (
                <div
                  key={rect.id}
                  ref={(el) => {
                    if (el) panelRefs.current.set(rect.id, el);
                    else panelRefs.current.delete(rect.id);
                  }}
                  role="slider"
                  aria-roledescription="wall panel"
                  aria-orientation="vertical"
                  aria-valuemin={-200}
                  aria-valuemax={200}
                  aria-valuenow={roundedOffset}
                  aria-valuetext={`${sign}${roundedOffset} mm`}
                  aria-label={`Panel ${i + 1} of ${bounds.panelRects.length}, stagger offset ${sign}${roundedOffset} mm`}
                  tabIndex={isTabbable ? 0 : -1}
                  className={`wall-panel ${isSelected ? 'selected' : ''}${isActiveStaggerPanel ? ' dragging' : ''}`}
                  style={{
                    left: `${left}px`,
                    top: `${top}px`,
                    width: `${w}px`,
                    height: `${h}px`,
                    transform: isActiveStaggerPanel
                      ? `translate3d(0, ${staggerDeltaPx}px, 0)`
                      : undefined,
                  }}
                  onFocus={() => {
                    if (!isSelected) onSelectPanel(rect.id);
                  }}
                  onKeyDown={(e) => handlePanelKeyDown(e, i, rect.id, rect.yOffsetMm)}
                  onPointerDown={(e) => handlePanelPointerDown(e, rect.id, rect.yOffsetMm)}
                  onPointerMove={handlePanelPointerMove}
                  onPointerUp={handlePanelPointerUp}
                  onPointerCancel={handlePanelPointerUp}
                  title={`Panel ${i + 1}: drag vertically or use arrow keys to select and stagger (Shift for 1 mm)`}
                >
                  <div className="wall-panel-surface">
                    <canvas
                      ref={(el) => {
                        if (el) canvasRefs.current.set(rect.id, el);
                        else canvasRefs.current.delete(rect.id);
                      }}
                    />
                    {secPlan.segRows > 1 &&
                      Array.from({ length: secPlan.segRows - 1 }, (_, sIdx) => {
                        const rowFrac =
                          seamOverlays[rect.id]?.rowFractions[sIdx] ??
                          (sIdx + 1) / secPlan.segRows;
                        return (
                          <div
                            key={`h-${sIdx}`}
                            className="section-seam-line"
                            style={{ top: `${rowFrac * 100}%` }}
                            title={getSeamTooltip(layout.connectorStyle, 'horizontal')}
                          />
                        );
                      })}
                    {secPlan.segCols > 1 &&
                      Array.from({ length: secPlan.segCols - 1 }, (_, sIdx) => {
                        const colFrac =
                          seamOverlays[rect.id]?.colFractions[sIdx] ??
                          (sIdx + 1) / secPlan.segCols;
                        return (
                          <div
                            key={`v-${sIdx}`}
                            className="section-seam-line vertical"
                            style={{ left: `${colFrac * 100}%` }}
                            title={getSeamTooltip(layout.connectorStyle, 'vertical')}
                          />
                        );
                      })}
                  </div>
                  <div className={`panel-caption tabular ${isSelected ? 'selected' : ''}`}>
                    P{i + 1} · {sign}
                    {Math.round(rect.yOffsetMm)} mm
                  </div>
                </div>
              );
            })}
          </div>
          <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
            {liveAnnouncement}
          </div>
        </div>
      )}
      </div>

      {viewMode === 'wall' && wallOverlay === 'layers' && (
        <div className="layers-legend tabular" role="region" aria-label="Layers color scale">
          <span className="layers-legend-title">Layer depth</span>
          <span className="layers-legend-stop">0 (backing)</span>
          <span
            className="layers-legend-bar"
            style={{ background: getLayerMapGradientCss() }}
            aria-hidden="true"
          />
          <span className="layers-legend-stop">{maxDetailLayers} layers (peak)</span>
        </div>
      )}

      {viewMode === 'wall' && (
        <div className="stage-footer-bar">
          <div className="sample-notice">
            {usingSampleArt ? (
              <div className="sample-pill">
                <span>Sample artwork · Drop an image or press Ctrl+V</span>
                <button
                  type="button"
                  className="sample-upload-btn"
                  onClick={onUploadClick}
                >
                  <Upload size={12} aria-hidden="true" />
                  <span>Upload</span>
                </button>
                {onOpenAiPrompt && (
                  <button
                    type="button"
                    className="sample-secondary-btn"
                    onClick={onOpenAiPrompt}
                  >
                    <Sparkles size={12} aria-hidden="true" />
                    <span>AI Prompt</span>
                  </button>
                )}
                {onOpenGuide && (
                  <button
                    type="button"
                    className="sample-secondary-btn"
                    onClick={onOpenGuide}
                  >
                    <HelpCircle size={12} aria-hidden="true" />
                    <span>Guide</span>
                  </button>
                )}
              </div>
            ) : (
              <span>Drag panels vertically to stagger</span>
            )}
          </div>
          <div className="stage-hint tabular">
            Panel {panels.findIndex((p) => p.id === selectedPanelId) + 1} selected
          </div>
        </div>
      )}
    </main>
  );
}
