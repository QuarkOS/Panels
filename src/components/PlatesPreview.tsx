import { useEffect, useMemo, useRef, useState } from 'react';
import type { FilamentConfig, LayoutConfig, PanelConfig, ProcessedPanel } from '../types';
import { getTotalDetailLayers } from '../lib/calibration';
import {
  computeContentAwareSeamCuts,
  computePanelSections,
  countKeysForSectionPlan,
  getPocketPositionsAlongSeam,
  isConnectorEnabled,
  isTabConnectorStyle,
} from '../lib/panelPlanning';

interface PlatesPreviewProps {
  panels: PanelConfig[];
  selectedPanelId: number;
  panel: ProcessedPanel;
  layout: LayoutConfig;
  filament: FilamentConfig;
  onSelectPanel: (id: number) => void;
}

interface PlateSegmentCanvasProps {
  sourceCanvas: HTMLCanvasElement;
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
    if (!canvas) return;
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

  const panelSourceCanvas = useMemo(() => {
    const off = document.createElement('canvas');
    off.width = panel.simulatedData.width;
    off.height = panel.simulatedData.height;
    const octx = off.getContext('2d');
    if (octx) {
      octx.putImageData(panel.simulatedData, 0, 0);
    }
    return off;
  }, [panel.simulatedData]);

  const panelIdx = Math.max(0, panels.findIndex((p) => p.id === selectedPanelId));
  const plan = computePanelSections(
    panel.heightMm,
    layout.plateWidthMm,
    layout.plateHeightMm,
    panel.widthMm,
    layout.sectionsPerPanel
  );

  const keyCount =
    isFaceDown && isConnectorEnabled(layout.connectorStyle)
      ? countKeysForSectionPlan(plan, panel.widthMm, panel.heightMm)
      : 0;

  const totalPlates = plan.sectionCount + (keyCount > 0 ? 1 : 0);
  const plateAspect = layout.plateWidthMm / Math.max(1, layout.plateHeightMm);

  const segments: Array<{
    plateNum: number;
    sr: number;
    sc: number;
    label: string;
    cStart: number;
    cEnd: number;
    rStart: number;
    rEnd: number;
    segWidthMm: number;
    segHeightMm: number;
    hasTop: boolean;
    hasBot: boolean;
    hasLeft: boolean;
    hasRight: boolean;
  }> = [];

  const seamCuts = computeContentAwareSeamCuts(panel, plan, {
    enabled: layout.seamContentAware !== false,
    searchWindowMm: layout.seamSearchWindowMm ?? 10,
    maxStep: getTotalDetailLayers(filament),
    orientation: filament.orientation,
    plateWidthMm: layout.plateWidthMm,
    plateHeightMm: layout.plateHeightMm,
  });

  const totalCellsX = Math.max(1, panel.cols - 1);
  const totalCellsY = Math.max(1, panel.rows - 1);

  for (let sr = 0; sr < plan.segRows; sr++) {
    for (let sc = 0; sc < plan.segCols; sc++) {
      const cStart = seamCuts.colCuts[sc];
      const cEnd = seamCuts.colCuts[sc + 1] + 1;
      const rStart = seamCuts.rowCuts[sr];
      const rEnd = seamCuts.rowCuts[sr + 1] + 1;
      const segWidthMm = ((seamCuts.colCuts[sc + 1] - seamCuts.colCuts[sc]) / totalCellsX) * panel.widthMm;
      const segHeightMm = ((seamCuts.rowCuts[sr + 1] - seamCuts.rowCuts[sr]) / totalCellsY) * panel.heightMm;
      const label =
        plan.segCols > 1
          ? `R${sr + 1}C${sc + 1}`
          : plan.segRows > 1
            ? `S${sr + 1}`
            : `Full`;

      segments.push({
        plateNum: sr * plan.segCols + sc + 1,
        sr,
        sc,
        label,
        cStart,
        cEnd,
        rStart,
        rEnd,
        segWidthMm,
        segHeightMm,
        hasTop: plan.segRows > 1 && sr > 0,
        hasBot: plan.segRows > 1 && sr < plan.segRows - 1,
        hasLeft: plan.segCols > 1 && sc > 0,
        hasRight: plan.segCols > 1 && sc < plan.segCols - 1,
      });
    }
  }

  const isTabs = isTabConnectorStyle(layout.connectorStyle);
  const keyCols = Math.min(10, Math.max(1, Math.ceil(Math.sqrt(Math.max(1, keyCount)))));
  const keyRows = Math.ceil(keyCount / keyCols);
  const stepX = isTabs ? (layout.connectorStyle === 'tab-hook' ? 18 : 15) : 18;
  const stepY = isTabs ? 40 : 27;
  const gridW = (keyCols - 1) * stepX + 14;
  const gridH = (keyRows - 1) * stepY + (isTabs ? 36 : 23);

  return (
    <div className="plates-stage">
      <div className="plates-header">
        <div className="plates-panel-switcher" role="tablist" aria-label="Select panel">
          {panels.map((p, i) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={p.id === selectedPanelId}
              className={`seg-btn tabular ${p.id === selectedPanelId ? 'active' : ''}`}
              onClick={() => onSelectPanel(p.id)}
            >
              P{i + 1}
            </button>
          ))}
        </div>

        <div className="plates-summary tabular">
          <span>
            Panel {panelIdx + 1} · {Math.round(panel.widthMm)}×{Math.round(panel.heightMm)} mm →{' '}
            {plan.segCols}×{plan.segRows} ({Math.round(plan.sectionWidthMm)}×{Math.round(plan.sectionHeightMm)} mm) ·{' '}
            {totalPlates} plate{totalPlates === 1 ? '' : 's'}
          </span>
          {isFaceDown && (
            <div className="segmented" role="tablist" aria-label="Plate view orientation">
              <button
                type="button"
                role="tab"
                aria-selected={!mirrorView}
                className={`seg-btn ${!mirrorView ? 'active' : ''}`}
                onClick={() => setMirrorView(false)}
              >
                Front view
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mirrorView}
                className={`seg-btn ${mirrorView ? 'active' : ''}`}
                onClick={() => setMirrorView(true)}
              >
                Print bed (mirrored)
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="plates-scroll">
        <div className="plates-grid">
          {segments.map((seg) => {
            const wPct = Math.min(100, (seg.segWidthMm / Math.max(1, layout.plateWidthMm)) * 100);
            const hPct = Math.min(100, (seg.segHeightMm / Math.max(1, layout.plateHeightMm)) * 100);
            const hPositions = getPocketPositionsAlongSeam(seg.segWidthMm).map(
              (pos) => (pos / Math.max(1, seg.segWidthMm)) * 100
            );
            const vPositions = getPocketPositionsAlongSeam(seg.segHeightMm).map(
              (pos) => (pos / Math.max(1, seg.segHeightMm)) * 100
            );

            // Mirror seam side indicators when viewing from the print bed
            const leftSeam = showMirrored ? seg.hasRight : seg.hasLeft;
            const rightSeam = showMirrored ? seg.hasLeft : seg.hasRight;

            return (
              <div key={seg.plateNum} className="plate-card">
                <div
                  className="plate-bed"
                  style={{ aspectRatio: `${plateAspect}` }}
                  title={`${layout.plateWidthMm}×${layout.plateHeightMm} mm build plate`}
                >
                  <div
                    className="plate-segment-wrap"
                    style={{ width: `${wPct}%`, height: `${hPct}%` }}
                  >
                    <PlateSegmentCanvas
                      sourceCanvas={panelSourceCanvas}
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
                <div className="plate-caption tabular">
                  Plate {seg.plateNum} · {seg.label} · {Math.round(seg.segWidthMm)}×
                  {Math.round(seg.segHeightMm)} mm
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
                  aria-label={`${keyCount} bowtie connector keys`}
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
                            fill="#e5e7eb"
                            stroke="#60a5fa"
                            strokeWidth="0.6"
                          />
                          <rect x={cx + 5.4} y={cy - 15} width={3.2} height={30} fill="#cbd5e1" stroke="#60a5fa" strokeWidth="0.5" />
                        </g>
                      );
                    }
                    if (layout.connectorStyle === 'tab-dovetail') {
                      return (
                        <polygon
                          key={i}
                          points={`${cx - 5.5},${cy - 16} ${cx + 5.5},${cy - 16} ${cx + 3},${cy - 2.5} ${cx + 3},${cy + 2.5} ${cx + 5.5},${cy + 16} ${cx - 5.5},${cy + 16} ${cx - 3},${cy + 2.5} ${cx - 3},${cy - 2.5}`}
                          fill="#e5e7eb"
                          stroke="#60a5fa"
                          strokeWidth="0.6"
                        />
                      );
                    }
                    return (
                      <polygon
                        key={i}
                        points={`${cx - 5.6},${cy - 11.5} ${cx + 5.6},${cy - 11.5} ${cx + 2.8},${cy} ${cx + 5.6},${cy + 11.5} ${cx - 5.6},${cy + 11.5} ${cx - 2.8},${cy}`}
                        fill="#e5e7eb"
                        stroke="#60a5fa"
                        strokeWidth="0.6"
                      />
                    );
                  })}
                </svg>
              </div>
              <div className="plate-caption tabular">
                Plate {totalPlates} · {isTabs ? 'Connector_Tabs' : 'Connector_Keys'} · {keyCount}{' '}
                {layout.connectorStyle === 'tab-hook'
                  ? 'tabs + wedges'
                  : layout.connectorStyle === 'tab-dovetail'
                    ? 'tabs'
                    : 'keys'}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
