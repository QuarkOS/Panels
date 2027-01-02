import { useEffect, useMemo, useRef, useState } from 'react';
import type { FilamentConfig, LayoutConfig, PanelConfig, ProcessedPanel } from '../types';
import { getTotalDetailLayers } from '../lib/calibration';
import {
  formatConnectorCount,
  getConnectorCopy,
  getConnectorSvgAriaLabel,
} from '../lib/connectorCopy';
import {
  computeContentAwareSeamCuts,
  computePanelSections,
  computeSegmentDimensions,
  countKeysForSectionPlan,
  getPocketPositionsAlongSeam,
  isConnectorEnabled,
  isTabConnectorStyle,
} from '../lib/panelPlanning';
import { PanelSwitcher } from './PanelSwitcher';
import { handleTabListKeyDown } from './tablistKeyboard';

interface PlatesPreviewProps {
  panels: PanelConfig[];
  selectedPanelId: number;
  panel: ProcessedPanel;
  layout: LayoutConfig;
  filament: FilamentConfig;
  onSelectPanel: (id: number) => void;
}

interface PlateSegmentCanvasProps {
  sourceCanvas: HTMLCanvasElement | null;
  cStart: number;
  cEnd: number;
  rStart: number;
  rEnd: number;
  mirrorX: boolean;
}

function PlateSegmentCanvas({
  sourceCanvas,
  cStart,
  cEnd,
  rStart,
  rEnd,
  mirrorX,
}: PlateSegmentCanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !sourceCanvas) return;
    const sw = Math.max(1, cEnd - cStart);
    const sh = Math.max(1, rEnd - rStart);
    if (canvas.width !== sw || canvas.height !== sh) {
      canvas.width = sw;
      canvas.height = sh;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    if (mirrorX) {
      ctx.translate(sw, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(sourceCanvas, cStart, rStart, sw, sh, 0, 0, sw, sh);
    ctx.restore();
  }, [sourceCanvas, cStart, cEnd, rStart, rEnd, mirrorX]);

  return <canvas ref={ref} className="plate-segment-canvas" />;
}

export function PlatesPreview({
  panels,
  selectedPanelId,
  panel,
  layout,
  filament,
  onSelectPanel,
}: PlatesPreviewProps) {
  const isFaceDown = filament.orientation === 'face-down';
  const [mirrorView, setMirrorView] = useState(false);
  const showMirrored = isFaceDown && mirrorView;

  const panelIdx = Math.max(0, panels.findIndex((p) => p.id === selectedPanelId));
  const plan = useMemo(
    () =>
      computePanelSections(
        panel.heightMm,
        layout.plateWidthMm,
        layout.plateHeightMm,
        panel.widthMm,
        layout.sectionsPerPanel
      ),
    [
      panel.heightMm,
      panel.widthMm,
      layout.plateWidthMm,
      layout.plateHeightMm,
      layout.sectionsPerPanel,
    ]
  );

  const keyCount =
    isFaceDown && isConnectorEnabled(layout.connectorStyle)
      ? countKeysForSectionPlan(plan, panel.widthMm, panel.heightMm)
      : 0;

  const totalPlates = plan.sectionCount + (keyCount > 0 ? 1 : 0);
  const safePlateW = Math.max(1, layout.plateWidthMm);
  const safePlateH = Math.max(1, layout.plateHeightMm);
  const plateAspect = safePlateW / safePlateH;
  const maxStep = getTotalDetailLayers(filament);

  const seamCuts = useMemo(
    () =>
      computeContentAwareSeamCuts(panel, plan, {
        enabled: layout.seamContentAware !== false,
        searchWindowMm: layout.seamSearchWindowMm ?? 10,
        maxStep,
        orientation: filament.orientation,
        plateWidthMm: layout.plateWidthMm,
        plateHeightMm: layout.plateHeightMm,
      }),
    [
      panel,
      plan,
      layout.seamContentAware,
      layout.seamSearchWindowMm,
      maxStep,
      filament.orientation,
      layout.plateWidthMm,
      layout.plateHeightMm,
    ]
  );

  const sourceCanvas = useMemo(() => {
    if (typeof document === 'undefined') return null;
    const off = document.createElement('canvas');
    off.width = panel.simulatedData.width;
    off.height = panel.simulatedData.height;
    const octx = off.getContext('2d');
    if (!octx) return null;
    octx.putImageData(panel.simulatedData, 0, 0);
    return off;
  }, [panel.simulatedData]);

  const segments = useMemo(() => {
    const dims = computeSegmentDimensions(
      panel,
      seamCuts,
      layout.plateWidthMm,
      layout.plateHeightMm
    );
    return dims.map((dim) => {
      const label =
        plan.segCols > 1
          ? `R${dim.sr + 1}C${dim.sc + 1}`
          : plan.segRows > 1
            ? `S${dim.sr + 1}`
            : `Full`;

      return {
        plateNum: dim.sr * plan.segCols + dim.sc + 1,
        sr: dim.sr,
        sc: dim.sc,
        label,
        cStart: dim.cStart,
        cEnd: dim.cEnd + 1,
        rStart: dim.rStart,
        rEnd: dim.rEnd + 1,
        widthMm: dim.widthMm,
        heightMm: dim.heightMm,
        overflowsWidth: dim.overflowsWidth,
        overflowsHeight: dim.overflowsHeight,
        overflowsPlate: dim.overflowsPlate,
        hasTop: plan.segRows > 1 && dim.sr > 0,
        hasBot: plan.segRows > 1 && dim.sr < plan.segRows - 1,
        hasLeft: plan.segCols > 1 && dim.sc > 0,
        hasRight: plan.segCols > 1 && dim.sc < plan.segCols - 1,
      };
    });
  }, [panel, seamCuts, layout.plateWidthMm, layout.plateHeightMm, plan.segCols, plan.segRows]);

  const overflowCount = segments.filter((s) => s.overflowsPlate).length;

  const isTabs = isTabConnectorStyle(layout.connectorStyle);
  const connectorCopy = getConnectorCopy(layout.connectorStyle);
  const keyCols = Math.min(10, Math.max(1, Math.ceil(Math.sqrt(Math.max(1, keyCount)))));
  const keyRows = Math.ceil(keyCount / keyCols);
  const stepX = isTabs ? (layout.connectorStyle === 'tab-hook' ? 18 : 15) : 18;
  const stepY = isTabs ? 40 : 27;
  const gridW = (keyCols - 1) * stepX + 14;
  const gridH = (keyRows - 1) * stepY + (isTabs ? 36 : 23);

  return (
    <div className="plates-stage">
      <div className="plates-header">
        <PanelSwitcher
          panels={panels}
          selectedPanelId={selectedPanelId}
          onSelectPanel={onSelectPanel}
        />

        <div className="plates-summary tabular">
          <span>
            Panel {panelIdx + 1} · {Math.round(panel.widthMm)}×{Math.round(panel.heightMm)} mm →{' '}
            {plan.segCols}×{plan.segRows} ({Math.round(plan.sectionWidthMm)}×{Math.round(plan.sectionHeightMm)} mm) ·{' '}
            {totalPlates} plate{totalPlates === 1 ? '' : 's'}
          </span>
          {overflowCount > 0 && (
            <span className="plates-overflow-summary" role="status">
              {overflowCount} plate{overflowCount === 1 ? '' : 's'} exceed{overflowCount === 1 ? 's' : ''}{' '}
              {Math.round(layout.plateWidthMm)}×{Math.round(layout.plateHeightMm)} mm
            </span>
          )}
          {isFaceDown && (
            <div className="segmented" role="tablist" aria-label="Plate view orientation">
              {(
                [
                  { value: false, label: 'Front view' },
                  { value: true, label: 'Print bed (mirrored)' },
                ] as const
              ).map((tab, idx) => {
                const isSelected = mirrorView === tab.value;
                return (
                  <button
                    key={tab.label}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    tabIndex={isSelected ? 0 : -1}
                    className={`seg-btn ${isSelected ? 'active' : ''}`}
                    onClick={() => setMirrorView(tab.value)}
                    onKeyDown={(e) => handleTabListKeyDown(e, [false, true], idx, setMirrorView)}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="plates-scroll">
        <div className="plates-grid">
          {segments.map((seg) => {
            const rawW = seg.widthMm / safePlateW;
            const rawH = seg.heightMm / safePlateH;
            const fitScale = Math.min(1, 1 / Math.max(1e-6, rawW), 1 / Math.max(1e-6, rawH));
            const wPct = rawW * fitScale * 100;
            const hPct = rawH * fitScale * 100;
            const hPositions = getPocketPositionsAlongSeam(seg.widthMm).map(
              (pos) => (pos / Math.max(1, seg.widthMm)) * 100
            );
            const vPositions = getPocketPositionsAlongSeam(seg.heightMm).map(
              (pos) => (pos / Math.max(1, seg.heightMm)) * 100
            );

            // Mirror seam side indicators when viewing from the print bed
            const leftSeam = showMirrored ? seg.hasRight : seg.hasLeft;
            const rightSeam = showMirrored ? seg.hasLeft : seg.hasRight;

            const plateTitle = seg.overflowsPlate
              ? `Segment ${Math.round(seg.widthMm)}×${Math.round(seg.heightMm)} mm exceeds ${layout.plateWidthMm}×${layout.plateHeightMm} mm build plate (scaled uniformly to fit preview)`
              : `${layout.plateWidthMm}×${layout.plateHeightMm} mm build plate`;

            return (
              <div key={seg.plateNum} className="plate-card">
                <div
                  className={`plate-bed${seg.overflowsPlate ? ' overflow' : ''}`}
                  style={{ aspectRatio: `${plateAspect}` }}
                  title={plateTitle}
                >
                  {seg.overflowsPlate && (
                    <span className="plate-overflow-badge" role="status">
                      Exceeds plate
                    </span>
                  )}
                  <div
                    className="plate-segment-wrap"
                    style={{ width: `${wPct}%`, height: `${hPct}%` }}
                  >
                    <PlateSegmentCanvas
                      sourceCanvas={sourceCanvas}
                      cStart={seg.cStart}
                      cEnd={seg.cEnd}
                      rStart={seg.rStart}
                      rEnd={seg.rEnd}
                      mirrorX={showMirrored}
                    />

                    {keyCount > 0 && seg.hasTop && (
                      <div className="plate-seam top">
                        {hPositions.map((pct, k) => (
                          <span key={k} className="pocket-tick h" style={{ left: `${pct}%` }} />
                        ))}
                      </div>
                    )}
                    {keyCount > 0 && seg.hasBot && (
                      <div className="plate-seam bottom">
                        {hPositions.map((pct, k) => (
                          <span key={k} className="pocket-tick h" style={{ left: `${pct}%` }} />
                        ))}
                      </div>
                    )}
                    {keyCount > 0 && leftSeam && (
                      <div className="plate-seam left">
                        {vPositions.map((pct, k) => (
                          <span key={k} className="pocket-tick v" style={{ top: `${pct}%` }} />
                        ))}
                      </div>
                    )}
                    {keyCount > 0 && rightSeam && (
                      <div className="plate-seam right">
                        {vPositions.map((pct, k) => (
                          <span key={k} className="pocket-tick v" style={{ top: `${pct}%` }} />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                <div className={`plate-caption tabular${seg.overflowsPlate ? ' overflow' : ''}`}>
                  Plate {seg.plateNum} · {seg.label} · {Math.round(seg.widthMm)}×
                  {Math.round(seg.heightMm)} mm
                  {seg.overflowsPlate ? ' · Oversized' : ''}
                </div>
              </div>
            );
          })}

          {keyCount > 0 && (
            <div className="plate-card">
              <div className="plate-bed" style={{ aspectRatio: `${plateAspect}` }}>
                <svg
                  className="plate-keys-svg"
                  viewBox={`0 0 ${layout.plateWidthMm} ${layout.plateHeightMm}`}
                  aria-label={getConnectorSvgAriaLabel(layout.connectorStyle, keyCount)}
                >
                  {Array.from({ length: keyCount }, (_, i) => {
                    const col = i % keyCols;
                    const row = Math.floor(i / keyCols);
                    const cx = (layout.plateWidthMm - gridW) / 2 + 7 + col * stepX;
                    const cy = (layout.plateHeightMm - gridH) / 2 + (isTabs ? 18 : 11.5) + row * stepY;
                    if (layout.connectorStyle === 'tab-hook') {
                      return (
                        <g key={i}>
                          <polygon
                            points={`${cx - 3},${cy - 18} ${cx + 3},${cy - 18} ${cx + 4.2},${cy - 14.5} ${cx + 4.2},${cy - 12.4} ${cx + 3},${cy - 12.4} ${cx + 3},${cy + 12.4} ${cx + 4.2},${cy + 12.4} ${cx + 4.2},${cy + 14.5} ${cx + 3},${cy + 18} ${cx - 3},${cy + 18} ${cx - 4.2},${cy + 14.5} ${cx - 4.2},${cy + 12.4} ${cx - 3},${cy + 12.4} ${cx - 3},${cy - 12.4} ${cx - 4.2},${cy - 12.4} ${cx - 4.2},${cy - 14.5}`}
                            fill="#e4e4e7"
                            stroke="#a1a1aa"
                            strokeWidth="0.6"
                          />
                          <rect x={cx + 5.4} y={cy - 15} width={3.2} height={30} fill="#d4d4d8" stroke="#a1a1aa" strokeWidth="0.5" />
                        </g>
                      );
                    }
                    if (layout.connectorStyle === 'tab-dovetail') {
                      return (
                        <polygon
                          key={i}
                          points={`${cx - 5.5},${cy - 16} ${cx + 5.5},${cy - 16} ${cx + 3},${cy - 2.5} ${cx + 3},${cy + 2.5} ${cx + 5.5},${cy + 16} ${cx - 5.5},${cy + 16} ${cx - 3},${cy + 2.5} ${cx - 3},${cy - 2.5}`}
                          fill="#e4e4e7"
                          stroke="#a1a1aa"
                          strokeWidth="0.6"
                        />
                      );
                    }
                    return (
                      <polygon
                        key={i}
                        points={`${cx - 5.6},${cy - 11.5} ${cx + 5.6},${cy - 11.5} ${cx + 2.8},${cy} ${cx + 5.6},${cy + 11.5} ${cx - 5.6},${cy + 11.5} ${cx - 2.8},${cy}`}
                        fill="#e4e4e7"
                        stroke="#a1a1aa"
                        strokeWidth="0.6"
                      />
                    );
                  })}
                </svg>
              </div>
              <div className="plate-caption tabular">
                Plate {totalPlates} · {connectorCopy.plateCaptionLabel} ·{' '}
                {formatConnectorCount(layout.connectorStyle, keyCount)}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
