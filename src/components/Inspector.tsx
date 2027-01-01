import { useState } from 'react';
import { ChevronDown, ChevronRight, Download, RotateCcw, X } from 'lucide-react';
import { Field } from './Field';
import type {
  ConnectorStyle,
  ExportProgress,
  FilamentConfig,
  InspectorTab,
  LayoutConfig,
  PanelConfig,
  PrintOrientation,
  RampPairKey,
  StatusNotice,
  ToneConfig,
} from '../types';
import { StatusAlert } from './StatusAlert';
import {
  buildDualBackingPalette,
  FILAMENT_PRESETS,
  getActiveRampKeys,
  getLayerHeightSchedule,
  paletteUsesGray,
  setGrayFilamentEnabled,
  toggleActiveRampKey,
} from '../lib/calibration';
import { computeWallBounds, getPanelHeightMm } from '../lib/imageProcessor';
import {
  CONNECTOR_STYLE_ORDER,
  formatConnectorSummary,
  getConnectorCopy,
} from '../lib/connectorCopy';
import { HelpTip } from './HelpTip';
import {
  BAMBU_MAX_PLATES,
  computePanelSections,
  countKeysForSectionPlan,
  DEFAULT_CONNECTOR_POCKET_DEPTH_MM,
  DEFAULT_CONNECTOR_PROUD_MM,
  estimateConnectorFilamentImpact,
  isConnectorEnabled,
  isTabConnectorStyle,
  resolveConnectorGeometry,
  TAB_PLATE_SHRINKAGE_PER_SIDE_MM,
} from '../lib/mesh3mf';
import { PanelSwitcher } from './PanelSwitcher';

export type StaggerPresetId =
  | 'reference6'
  | 'wave'
  | 'alternating'
  | 'arch'
  | 'ascending'
  | 'flat';

interface InspectorProps {
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  panels: PanelConfig[];
  selectedPanelId: number;
  layout: LayoutConfig;
  filament: FilamentConfig;
  tone: ToneConfig;
  isExporting: boolean;
  statusNotice: StatusNotice | null;
  onDismissStatus: () => void;
  exportProgress: ExportProgress | null;
  onLayoutChange: (patch: Partial<LayoutConfig>) => void;
  onPanelCountChange: (count: number) => void;
  onSelectPanel: (id: number) => void;
  onUpdatePanel: (id: number, patch: Partial<PanelConfig>) => void;
  onApplyStaggerPreset: (preset: StaggerPresetId) => void;
  onFilamentChange: (patch: Partial<FilamentConfig>) => void;
  onToneChange: (patch: Partial<ToneConfig>) => void;
  onResetFraming: () => void;
  onResetTone: () => void;
  onOpenCalibration: () => void;
  onOpenCropPanels: () => void;
  onExportMultiPlate3mf: () => void;
  onExportSelectedPanel: () => void;
  onExportSelectedSvg: () => void;
  onExportAllZip: () => void;
  onExportConnectorCoupon: () => void;
  onCancelExport: () => void;
  onBeginGesture?: () => void;
  onEndGesture?: () => void;
}

const PLATE_PRESETS = [
  { label: '256 × 256 mm (Bambu P1S / X1C / A1)', w: 256, h: 256 },
  { label: '220 × 220 mm (Ender / Prusa)', w: 220, h: 220 },
  { label: '180 × 180 mm (A1 Mini / Prusa Mini)', w: 180, h: 180 },
];

export function Inspector({
  activeTab,
  onTabChange,
  panels,
  selectedPanelId,
  layout,
  filament,
  tone,
  isExporting,
  statusNotice,
  onDismissStatus,
  exportProgress,
  onLayoutChange,
  onPanelCountChange,
  onSelectPanel,
  onUpdatePanel,
  onApplyStaggerPreset,
  onFilamentChange,
  onToneChange,
  onResetFraming,
  onResetTone,
  onOpenCalibration,
  onOpenCropPanels,
  onExportMultiPlate3mf,
  onExportSelectedPanel,
  onExportSelectedSvg,
  onExportAllZip,
  onExportConnectorCoupon,
  onCancelExport,
  onBeginGesture,
  onEndGesture,
}: InspectorProps) {
  const [sizeMode, setSizeMode] = useState<'wall' | 'panel'>('wall');
  const [toneOpen, setToneOpen] = useState(true);
  const [plateFitOpen, setPlateFitOpen] = useState(false);

  const sliderGestureProps = {
    onPointerDown: () => onBeginGesture?.(),
    onPointerUp: () => onEndGesture?.(),
    onPointerCancel: () => onEndGesture?.(),
    onBlur: () => onEndGesture?.(),
  };

  const selectedIndex = panels.findIndex((p) => p.id === selectedPanelId);
  const selectedPanel = panels[selectedIndex] ?? panels[0];
  const activeRampKeys = getActiveRampKeys(filament);
  const usesGray = paletteUsesGray(filament);
  const palette = buildDualBackingPalette(filament);
  const schedule = getLayerHeightSchedule(filament);
  const baseZ = schedule.backingZMm;
  const detailZ = schedule.detailZMm;
  const totalZ = schedule.totalZMm;

  const connectorCopy = getConnectorCopy(layout.connectorStyle);

  // Compute total 2D segments & connectors across all panels
  const plans = panels.map((p) => {
    const h = getPanelHeightMm(p, layout);
    const plan = computePanelSections(
      h,
      layout.plateWidthMm,
      layout.plateHeightMm,
      layout.panelWidthMm,
      layout.sectionsPerPanel
    );
    return { plan, w: layout.panelWidthMm, h };
  });
  const totalFiles = plans.reduce((a, b) => a + b.plan.sectionCount, 0);
  const hasPanelSplits = totalFiles > panels.length;
  const totalKeys =
    filament.orientation === 'face-down' && isConnectorEnabled(layout.connectorStyle)
      ? plans.reduce((a, b) => a + countKeysForSectionPlan(b.plan, b.w, b.h), 0)
      : 0;
  const totalPlates = plans.reduce((sum, entry) => {
    const keys =
      filament.orientation === 'face-down' && isConnectorEnabled(layout.connectorStyle)
        ? countKeysForSectionPlan(entry.plan, entry.w, entry.h)
        : 0;
    return sum + entry.plan.sectionCount + (keys > 0 ? 1 : 0);
  }, 0);
  const firstEntry = plans[0];
  const firstKeys =
    firstEntry && filament.orientation === 'face-down' && isConnectorEnabled(layout.connectorStyle)
      ? countKeysForSectionPlan(firstEntry.plan, firstEntry.w, firstEntry.h)
      : 0;
  const firstPlates = firstEntry
    ? firstEntry.plan.sectionCount + (firstKeys > 0 ? 1 : 0)
    : 1;

  const bounds = computeWallBounds(panels, layout);
  const wallWidthCm = Math.round(bounds.totalWidthMm / 10);
  const wallHeightCm = Math.round(bounds.totalHeightMm / 10);

  const firstPlan = plans[0]?.plan;
  const connGeom = resolveConnectorGeometry(filament, {
    connectorStyle: layout.connectorStyle,
    connectorPocketDepthMm: layout.connectorPocketDepthMm,
    connectorProudMm: layout.connectorProudMm,
    isThreeColor: usesGray,
  });
  const filamentImpact = estimateConnectorFilamentImpact(panels, layout, filament);

  const setTotalWallWidthCm = (targetCm: number) => {
    const targetMm = Math.max(200, targetCm * 10);
    const gapsTotal = Math.max(0, panels.length - 1) * layout.gapMm;
    const nextPanelW = Math.max(30, Math.round((targetMm - gapsTotal) / Math.max(1, panels.length)));
    onLayoutChange({ panelWidthMm: nextPanelW });
  };

  const setTotalWallHeightCm = (targetCm: number) => {
    const targetMm = Math.max(150, targetCm * 10);
    const staggerExtra = Math.max(0, bounds.totalHeightMm - layout.panelHeightMm);
    const nextPanelH = Math.max(40, Math.round(targetMm - staggerExtra));
    onLayoutChange({ panelHeightMm: nextPanelH });
  };

  const setTotalWallSizeCm = (widthCm: number, heightCm: number) => {
    const gapsTotal = Math.max(0, panels.length - 1) * layout.gapMm;
    const nextPanelW = Math.max(
      30,
      Math.round((Math.max(200, widthCm * 10) - gapsTotal) / Math.max(1, panels.length))
    );
    const staggerExtra = Math.max(0, bounds.totalHeightMm - layout.panelHeightMm);
    const nextPanelH = Math.max(40, Math.round(Math.max(150, heightCm * 10) - staggerExtra));
    onLayoutChange({ panelWidthMm: nextPanelW, panelHeightMm: nextPanelH });
  };

  return (
    <aside className="inspector" aria-label="Panel and print settings">
      <div className="inspector-tabs two-up" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'panels'}
          className={`tab-btn ${activeTab === 'panels' ? 'active' : ''}`}
          onClick={() => onTabChange('panels')}
        >
          Panels
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'print'}
          className={`tab-btn ${activeTab === 'print' ? 'active' : ''}`}
          onClick={() => onTabChange('print')}
        >
          Print
        </button>
      </div>

      <div className="inspector-scroll">
        {activeTab === 'panels' && (
          <>
            <div className="section">
              <div className="field-row" style={{ marginBottom: 10 }}>
                <h3 className="section-title" style={{ margin: 0 }}>
                  Size &amp; layout
                </h3>
                <div className="segmented segmented-compact" role="group" aria-label="Sizing unit mode">
                  <button
                    type="button"
                    className={`seg-btn ${sizeMode === 'wall' ? 'active' : ''}`}
                    aria-pressed={sizeMode === 'wall'}
                    onClick={() => setSizeMode('wall')}
                  >
                    Wall (cm)
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${sizeMode === 'panel' ? 'active' : ''}`}
                    aria-pressed={sizeMode === 'panel'}
                    onClick={() => setSizeMode('panel')}
                  >
                    Panel (mm)
                  </button>
                </div>
              </div>

              {sizeMode === 'wall' ? (
                <>
                  <div className="grid-2 field">
                    <Field label="Total width (cm)" className="">
                      {(id) => (
                        <input
                          id={id}
                          className="input tabular"
                          type="number"
                          min={20}
                          max={400}
                          step={5}
                          value={wallWidthCm}
                          onChange={(e) => setTotalWallWidthCm(Number(e.target.value) || wallWidthCm)}
                        />
                      )}
                    </Field>
                    <Field label="Total height (cm)" className="">
                      {(id) => (
                        <input
                          id={id}
                          className="input tabular"
                          type="number"
                          min={15}
                          max={250}
                          step={5}
                          value={wallHeightCm}
                          onChange={(e) => setTotalWallHeightCm(Number(e.target.value) || wallHeightCm)}
                        />
                      )}
                    </Field>
                  </div>
                  <div className="preset-row field">
                    <button
                      type="button"
                      className="preset-item"
                      onClick={() => setTotalWallSizeCm(80, 48)}
                    >
                      80 cm
                    </button>
                    <button
                      type="button"
                      className="preset-item"
                      onClick={() => setTotalWallSizeCm(120, 72)}
                    >
                      120 cm
                    </button>
                    <button
                      type="button"
                      className="preset-item"
                      onClick={() => setTotalWallSizeCm(160, 96)}
                    >
                      160 cm
                    </button>
                  </div>
                  <div className="companion-summary tabular">
                    <span>
                      Each panel:{' '}
                      <strong>
                        {layout.panelWidthMm} × {layout.panelHeightMm} mm
                      </strong>
                    </span>
                    <button
                      type="button"
                      className="link-inline"
                      style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}
                      onClick={() => setTotalWallSizeCm(wallHeightCm, wallWidthCm)}
                      title="Swap total wall width and height"
                    >
                      Swap W↔H
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="grid-2 field">
                    <Field label="Width (mm)" className="">
                      {(id) => (
                        <input
                          id={id}
                          className="input tabular"
                          type="number"
                          min={30}
                          max={400}
                          step={5}
                          value={layout.panelWidthMm}
                          onChange={(e) =>
                            onLayoutChange({
                              panelWidthMm: Math.max(30, Number(e.target.value) || 80),
                            })
                          }
                        />
                      )}
                    </Field>
                    <Field label="Height (mm)" className="">
                      {(id) => (
                        <input
                          id={id}
                          className="input tabular"
                          type="number"
                          min={40}
                          max={600}
                          step={5}
                          value={layout.panelHeightMm}
                          onChange={(e) =>
                            onLayoutChange({
                              panelHeightMm: Math.max(40, Number(e.target.value) || 240),
                            })
                          }
                        />
                      )}
                    </Field>
                  </div>
                  <div className="preset-row field">
                    {[2, 2.5, 3].map((ratio) => (
                      <button
                        key={ratio}
                        type="button"
                        className="preset-item"
                        onClick={() =>
                          onLayoutChange({ panelHeightMm: Math.round(layout.panelWidthMm * ratio) })
                        }
                      >
                        1:{ratio}
                      </button>
                    ))}
                  </div>
                  <div className="companion-summary tabular">
                    <span>
                      Final wall:{' '}
                      <strong>
                        {wallWidthCm} × {wallHeightCm} cm
                      </strong>
                    </span>
                    <button
                      type="button"
                      className="link-inline"
                      style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}
                      onClick={() =>
                        onLayoutChange({
                          panelWidthMm: Math.max(30, layout.panelHeightMm),
                          panelHeightMm: Math.max(40, layout.panelWidthMm),
                        })
                      }
                      title="Swap panel width and height"
                    >
                      Swap W↔H
                    </button>
                  </div>
                </>
              )}

              <Field label="Panel count" value={layout.panelCount}>
                {(id) => (
                  <input
                    id={id}
                    type="range"
                    {...sliderGestureProps}
                    min={1}
                    max={12}
                    step={1}
                    value={layout.panelCount}
                    onChange={(e) => onPanelCountChange(Number(e.target.value))}
                  />
                )}
              </Field>

              <Field label="Gap between panels" value={`${layout.gapMm} mm`}>
                {(id) => (
                  <input
                    id={id}
                    type="range"
                    {...sliderGestureProps}
                    min={0}
                    max={40}
                    step={1}
                    value={layout.gapMm}
                    onChange={(e) => onLayoutChange({ gapMm: Number(e.target.value) })}
                  />
                )}
              </Field>

              <div className="preset-row field">
                <button type="button" className="preset-item" onClick={() => onApplyStaggerPreset('reference6')}>
                  Reference
                </button>
                <button type="button" className="preset-item" onClick={() => onApplyStaggerPreset('wave')}>
                  Wave
                </button>
                <button type="button" className="preset-item" onClick={() => onApplyStaggerPreset('alternating')}>
                  Alternate
                </button>
                <button type="button" className="preset-item" onClick={() => onApplyStaggerPreset('arch')}>
                  Arch
                </button>
                <button type="button" className="preset-item" onClick={() => onApplyStaggerPreset('ascending')}>
                  Ascending
                </button>
                <button type="button" className="preset-item" onClick={() => onApplyStaggerPreset('flat')}>
                  Flat
                </button>
              </div>
            </div>

            {selectedPanel && (
              <div className="section">
                <div className="field-row" style={{ marginBottom: 8 }}>
                  <h3 className="section-title" style={{ margin: 0 }}>
                    Panel {selectedIndex + 1}
                  </h3>
                  <button type="button" className="link-inline" onClick={onOpenCropPanels}>
                    Crop panels
                  </button>
                </div>
                <div className="field">
                  <PanelSwitcher
                    panels={panels}
                    selectedPanelId={selectedPanelId}
                    onSelectPanel={onSelectPanel}
                    compact
                  />
                </div>
                <Field
                  label="Y offset"
                  value={`${selectedPanel.yOffsetMm > 0 ? '+' : ''}${selectedPanel.yOffsetMm} mm`}
                >
                  {(id) => (
                    <input
                      id={id}
                      type="range"
                      {...sliderGestureProps}
                      min={-150}
                      max={150}
                      step={5}
                      value={selectedPanel.yOffsetMm}
                      onChange={(e) =>
                        onUpdatePanel(selectedPanel.id, { yOffsetMm: Number(e.target.value) })
                      }
                    />
                  )}
                </Field>
              </div>
            )}

            <div className="section">
              <button
                type="button"
                className="collapsible-header"
                onClick={() => setToneOpen((v) => !v)}
                aria-expanded={toneOpen}
              >
                <span>Framing &amp; tone adjustments</span>
                {toneOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>

              {toneOpen && (
                <div style={{ marginTop: 10 }}>
                  <Field
                    label="Mapping mode"
                    action={
                      layout.mappingMode !== 'boxes' ? (
                        <button type="button" className="link-inline" onClick={onResetFraming}>
                          <RotateCcw size={11} style={{ verticalAlign: '-1px', marginRight: 3 }} />
                          Reset framing
                        </button>
                      ) : undefined
                    }
                  >
                    {(id) => (
                      <select
                        id={id}
                        className="select"
                        value={layout.mappingMode}
                        onChange={(e) =>
                          onLayoutChange({
                            mappingMode: e.target.value as 'wall' | 'boxes' | 'panel',
                          })
                        }
                      >
                        <option value="wall">Wall-locked (continuous)</option>
                        <option value="boxes">Custom panel boxes</option>
                        <option value="panel">Panel-locked (repeat)</option>
                      </select>
                    )}
                  </Field>

                  {layout.mappingMode === 'boxes' ? (
                    <div className="field">
                      <button
                        type="button"
                        className="btn btn-full"
                        onClick={onOpenCropPanels}
                      >
                        Edit panel boxes
                      </button>
                    </div>
                  ) : (
                    <>
                      <Field label="Zoom scale" value={`${Math.round(layout.imageScale * 100)}%`}>
                        {(id) => (
                          <input
                            id={id}
                            type="range"
                            {...sliderGestureProps}
                            min={0.5}
                            max={2.5}
                            step={0.02}
                            value={layout.imageScale}
                            onChange={(e) => onLayoutChange({ imageScale: Number(e.target.value) })}
                          />
                        )}
                      </Field>

                      <div className="grid-2 field">
                        <Field
                          label="Pan X"
                          value={`${Math.round(layout.imagePanX * 100)}%`}
                          className=""
                        >
                          {(id) => (
                            <input
                              id={id}
                              type="range"
                              {...sliderGestureProps}
                              min={-1}
                              max={1}
                              step={0.02}
                              value={layout.imagePanX}
                              onChange={(e) => onLayoutChange({ imagePanX: Number(e.target.value) })}
                            />
                          )}
                        </Field>
                        <Field
                          label="Pan Y"
                          value={`${Math.round(layout.imagePanY * 100)}%`}
                          className=""
                        >
                          {(id) => (
                            <input
                              id={id}
                              type="range"
                              {...sliderGestureProps}
                              min={-1}
                              max={1}
                              step={0.02}
                              value={layout.imagePanY}
                              onChange={(e) => onLayoutChange({ imagePanY: Number(e.target.value) })}
                            />
                          )}
                        </Field>
                      </div>
                    </>
                  )}

                  <div className="subsection-divider">
                    <div className="field-row" style={{ marginBottom: 8 }}>
                      <span className="field-label" style={{ color: 'var(--text-light)' }}>
                        Tone
                      </span>
                      <button type="button" className="link-inline" onClick={onResetTone}>
                        <RotateCcw size={11} style={{ verticalAlign: '-1px', marginRight: 3 }} />
                        Reset tone
                      </button>
                    </div>

                    <Field label="Brightness" value={tone.brightness}>
                      {(id) => (
                        <input
                          id={id}
                          type="range"
                          {...sliderGestureProps}
                          min={-100}
                          max={100}
                          step={1}
                          value={tone.brightness}
                          onChange={(e) => onToneChange({ brightness: Number(e.target.value) })}
                        />
                      )}
                    </Field>

                    <Field label="Contrast" value={tone.contrast}>
                      {(id) => (
                        <input
                          id={id}
                          type="range"
                          {...sliderGestureProps}
                          min={-100}
                          max={100}
                          step={1}
                          value={tone.contrast}
                          onChange={(e) => onToneChange({ contrast: Number(e.target.value) })}
                        />
                      )}
                    </Field>

                    <div className="grid-2 field">
                      <Field label="Black crush" value={`${tone.blackCrush}%`} className="">
                        {(id) => (
                          <input
                            id={id}
                            type="range"
                            {...sliderGestureProps}
                            min={0}
                            max={100}
                            step={1}
                            value={tone.blackCrush}
                            onChange={(e) => onToneChange({ blackCrush: Number(e.target.value) })}
                          />
                        )}
                      </Field>
                      <Field label="White clip" value={`${tone.whiteClip}%`} className="">
                        {(id) => (
                          <input
                            id={id}
                            type="range"
                            {...sliderGestureProps}
                            min={0}
                            max={100}
                            step={1}
                            value={tone.whiteClip}
                            onChange={(e) => onToneChange({ whiteClip: Number(e.target.value) })}
                          />
                        )}
                      </Field>
                    </div>

                    <Field label="Smoothing" value={`${tone.smoothing.toFixed(1)} px`}>
                      {(id) => (
                        <input
                          id={id}
                          type="range"
                          {...sliderGestureProps}
                          min={0}
                          max={4}
                          step={0.5}
                          value={tone.smoothing}
                          onChange={(e) => onToneChange({ smoothing: Number(e.target.value) })}
                        />
                      )}
                    </Field>

                    <label className="checkbox-row">
                      <span>Invert tones</span>
                      <input
                        type="checkbox"
                        checked={tone.invert}
                        onChange={(e) => onToneChange({ invert: e.target.checked })}
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>

            <div className="section">
              {hasPanelSplits ? (
                <div className="field-row" style={{ marginBottom: 10 }}>
                  <h3 className="section-title" style={{ margin: 0 }}>
                    Sections &amp; connectors
                  </h3>
                  <span className="plate-status-badge split tabular">Splits across plates</span>
                </div>
              ) : (
                <button
                  type="button"
                  className="collapsible-header"
                  onClick={() => setPlateFitOpen((v) => !v)}
                  aria-expanded={plateFitOpen}
                >
                  <span>Plate fit</span>
                  <span className="collapsible-meta">
                    <span className="plate-status-badge tabular">
                      1 plate/panel · {layout.plateWidthMm}×{layout.plateHeightMm}
                    </span>
                    {plateFitOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                  </span>
                </button>
              )}

              {(hasPanelSplits || plateFitOpen) && (
                <div style={{ marginTop: hasPanelSplits ? 0 : 10 }}>
                  <Field label="Build plate">
                    {(id) => (
                      <select
                        id={id}
                        className="select"
                        value={`${layout.plateWidthMm}x${layout.plateHeightMm}`}
                        onChange={(e) => {
                          const [w, h] = e.target.value.split('x').map(Number);
                          onLayoutChange({ plateWidthMm: w, plateHeightMm: h });
                        }}
                      >
                        {PLATE_PRESETS.map((p) => (
                          <option key={p.label} value={`${p.w}x${p.h}`}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>

                  {hasPanelSplits ? (
                    <div className="grid-2 field">
                      <div>
                        <div className="field-row">
                          <span className="field-label">Sections</span>
                        </div>
                        <select
                          className="select"
                          value={layout.sectionsPerPanel}
                          onChange={(e) =>
                            onLayoutChange({ sectionsPerPanel: Number(e.target.value) })
                          }
                        >
                          <option value={0}>Auto (fit plate)</option>
                          <option value={1}>1 (no split)</option>
                          <option value={2}>2 sections</option>
                          <option value={3}>3 sections</option>
                          <option value={4}>4 sections</option>
                        </select>
                      </div>
                      <div>
                        <div className="field-row">
                          <span className="field-label">Connectors</span>
                        </div>
                        <select
                          className="select"
                          value={layout.connectorStyle}
                          onChange={(e) =>
                            onLayoutChange({ connectorStyle: e.target.value as ConnectorStyle })
                          }
                        >
                          {CONNECTOR_STYLE_ORDER.map((style) => (
                            <option key={style} value={style}>
                              {getConnectorCopy(style).optionLabel}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ) : (
                    <div className="field">
                      <div className="field-row">
                        <span className="field-label">Sections</span>
                      </div>
                      <select
                        className="select"
                        value={layout.sectionsPerPanel}
                        onChange={(e) =>
                          onLayoutChange({ sectionsPerPanel: Number(e.target.value) })
                        }
                      >
                        <option value={0}>Auto (fit plate)</option>
                        <option value={1}>1 (no split)</option>
                        <option value={2}>2 sections</option>
                        <option value={3}>3 sections</option>
                        <option value={4}>4 sections</option>
                      </select>
                    </div>
                  )}

                  {hasPanelSplits &&
                    filament.orientation === 'face-down' &&
                    isConnectorEnabled(layout.connectorStyle) && (
                      <>
                        <div className="field">
                          <div className="field-row">
                            <span className="field-label label-with-help">
                              <span>Connector fit clearance</span>
                              <HelpTip
                                label="Connector fit clearance"
                                text="Extra gap around each connector so parts slide together cleanly without forcing. Increase if joints feel too tight."
                              />
                            </span>
                            <span className="field-value tabular">
                              {layout.connectorClearanceMm.toFixed(2)} mm
                            </span>
                          </div>
                          <input
                            type="range"
                            {...sliderGestureProps}
                            min={0.05}
                            max={0.35}
                            step={0.05}
                            value={layout.connectorClearanceMm}
                            onChange={(e) =>
                              onLayoutChange({ connectorClearanceMm: Number(e.target.value) })
                            }
                          />
                        </div>
                        {layout.connectorStyle === 'back-keys' && (
                          <>
                            <div className="field">
                              <div className="field-row">
                                <span className="field-label label-with-help">
                                  <span>Seam pull-tight preload</span>
                                  <HelpTip
                                    label="Seam pull-tight preload"
                                    text="Draws neighboring panel sections slightly closer as the key seats, closing hairline gaps along the seam."
                                  />
                                </span>
                                <span className="field-value tabular">
                                  {(layout.connectorDrawMm ?? 0.15).toFixed(2)} mm
                                </span>
                              </div>
                              <input
                                type="range"
                                {...sliderGestureProps}
                                min={0}
                                max={0.3}
                                step={0.05}
                                value={layout.connectorDrawMm ?? 0.15}
                                onChange={(e) =>
                                  onLayoutChange({ connectorDrawMm: Number(e.target.value) })
                                }
                              />
                            </div>
                            <div className="field">
                              <div className="field-row">
                                <span className="field-label label-with-help">
                                  <span>Pocket depth</span>
                                  <HelpTip
                                    label="Pocket depth"
                                    text="How deeply the connector slot is recessed into the back of each panel section."
                                  />
                                </span>
                                <span className="field-value tabular">
                                  {connGeom.pocketDepthMm.toFixed(2)} mm ({connGeom.pocketDepthLayers}L)
                                </span>
                              </div>
                              <input
                                type="range"
                                {...sliderGestureProps}
                                min={0.8}
                                max={3.6}
                                step={0.2}
                                value={layout.connectorPocketDepthMm ?? DEFAULT_CONNECTOR_POCKET_DEPTH_MM}
                                onChange={(e) => {
                                  const depth = Number(e.target.value);
                                  const proud = layout.connectorProudMm ?? DEFAULT_CONNECTOR_PROUD_MM;
                                  onLayoutChange({
                                    connectorPocketDepthMm: depth,
                                    connectorRibHeightMm: depth + proud,
                                  });
                                }}
                              />
                            </div>
                            <div className="field">
                              <div className="field-row">
                                <span className="field-label label-with-help">
                                  <span>Key raised height</span>
                                  <HelpTip
                                    label="Key raised height"
                                    text="How far the connector key stands above the back pocket to add stiffness across the joint."
                                  />
                                </span>
                                <span className="field-value tabular">
                                  {connGeom.proudMm.toFixed(2)} mm
                                </span>
                              </div>
                              <input
                                type="range"
                                {...sliderGestureProps}
                                min={0}
                                max={2.0}
                                step={0.1}
                                value={layout.connectorProudMm ?? DEFAULT_CONNECTOR_PROUD_MM}
                                onChange={(e) => {
                                  const proud = Number(e.target.value);
                                  const depth = layout.connectorPocketDepthMm ?? DEFAULT_CONNECTOR_POCKET_DEPTH_MM;
                                  onLayoutChange({
                                    connectorProudMm: proud,
                                    connectorRibHeightMm: depth + proud,
                                  });
                                }}
                              />
                            </div>
                          </>
                        )}
                        {isTabConnectorStyle(layout.connectorStyle) && (
                          <div className="field-row tabular" style={{ marginBottom: 8, fontSize: 11.5, color: 'var(--text-muted)' }}>
                            <span className="label-with-help">
                              <span>Estimated plate shrinkage</span>
                              <HelpTip
                                label="Estimated plate shrinkage"
                                text="Built-in allowance for slight plastic cooling shrinkage along each plate edge so tabs stay aligned across seams."
                              />
                            </span>
                            <span>{TAB_PLATE_SHRINKAGE_PER_SIDE_MM.toFixed(3)} mm/side</span>
                          </div>
                        )}
                        <div className="field">
                          <div className="field-row">
                            <span className="field-label label-with-help">
                              <span>First-layer seam chamfer</span>
                              <HelpTip
                                label="First-layer seam chamfer"
                                text="Slightly bevels the bottom print edge along seams so first-layer squish (elephant foot) does not stop panels from meeting flush."
                              />
                            </span>
                            <span className="field-value tabular">
                              {(layout.connectorElephantFootMm ?? 0.15).toFixed(2)} mm
                            </span>
                          </div>
                          <input
                            type="range"
                            {...sliderGestureProps}
                            min={0}
                            max={0.3}
                            step={0.05}
                            value={layout.connectorElephantFootMm ?? 0.15}
                            onChange={(e) =>
                              onLayoutChange({ connectorElephantFootMm: Number(e.target.value) })
                            }
                          />
                        </div>
                        <label className="checkbox-row">
                          <span className="label-with-help">
                            <span>Content-aware seam placement</span>
                            <HelpTip
                              label="Content-aware seam placement"
                              text="Nudges split lines toward darker or quieter regions of the image instead of cutting across bright detail."
                            />
                          </span>
                          <input
                            type="checkbox"
                            checked={layout.seamContentAware ?? true}
                            onChange={(e) => onLayoutChange({ seamContentAware: e.target.checked })}
                          />
                        </label>
                        {(layout.seamContentAware ?? true) && (
                          <div className="field">
                            <div className="field-row">
                              <span className="field-label">Seam search window</span>
                              <span className="field-value tabular">
                                ±{(layout.seamSearchWindowMm ?? 10).toFixed(0)} mm
                              </span>
                            </div>
                            <input
                              type="range"
                              {...sliderGestureProps}
                              min={0}
                              max={20}
                              step={1}
                              value={layout.seamSearchWindowMm ?? 10}
                              onChange={(e) =>
                                onLayoutChange({ seamSearchWindowMm: Number(e.target.value) })
                              }
                            />
                          </div>
                        )}
                        <label className="checkbox-row">
                          <span className="label-with-help">
                            <span>Stepped backing overlap</span>
                            <HelpTip
                              label="Stepped backing overlap"
                              text="Adds a stepped shiplap lip along the black backing joint so light cannot leak through the seam from behind."
                            />
                          </span>
                          <input
                            type="checkbox"
                            checked={layout.seamShiplap ?? true}
                            onChange={(e) => onLayoutChange({ seamShiplap: e.target.checked })}
                          />
                        </label>
                        <label className="checkbox-row">
                          <span className="label-with-help">
                            <span>Darken seam edges</span>
                            <HelpTip
                              label="Darken seam edges"
                              text="Darkens a narrow strip along each seam in bright areas so the physical split blends in."
                            />
                          </span>
                          <input
                            type="checkbox"
                            checked={layout.seamDarkEdgeEnabled ?? true}
                            onChange={(e) => onLayoutChange({ seamDarkEdgeEnabled: e.target.checked })}
                          />
                        </label>
                        {(layout.seamDarkEdgeEnabled ?? true) && (
                          <div className="grid-2 field">
                            <div>
                              <div className="field-row">
                                <span className="field-label">Band</span>
                                <span className="field-value tabular">
                                  {(layout.seamDarkEdgeWidthMm ?? 0.45).toFixed(2)} mm
                                </span>
                              </div>
                              <input
                                type="range"
                                {...sliderGestureProps}
                                min={0.2}
                                max={0.8}
                                step={0.05}
                                value={layout.seamDarkEdgeWidthMm ?? 0.45}
                                onChange={(e) =>
                                  onLayoutChange({ seamDarkEdgeWidthMm: Number(e.target.value) })
                                }
                              />
                            </div>
                            <div>
                              <div className="field-row">
                                <span className="field-label">Threshold</span>
                                <span className="field-value tabular">
                                  {(layout.seamDarkEdgeThreshold ?? 0.35).toFixed(2)}
                                </span>
                              </div>
                              <input
                                type="range"
                                {...sliderGestureProps}
                                min={0.1}
                                max={0.6}
                                step={0.05}
                                value={layout.seamDarkEdgeThreshold ?? 0.35}
                                onChange={(e) =>
                                  onLayoutChange({ seamDarkEdgeThreshold: Number(e.target.value) })
                                }
                              />
                            </div>
                          </div>
                        )}
                        <div className="field">
                          <button
                            type="button"
                            className="btn btn-full"
                            onClick={onExportConnectorCoupon}
                            disabled={isExporting}
                          >
                            <Download size={13} />
                            <span>Connector test coupon (.3mf)</span>
                          </button>
                        </div>
                      </>
                    )}

                  <div className="summary-box tabular" style={{ padding: '8px 10px' }}>
                    {firstPlan && (
                      <div className="summary-line">
                        <span>Per panel grid</span>
                        <strong>
                          {firstPlan.segCols}×{firstPlan.segRows} ({Math.round(firstPlan.sectionWidthMm)}×{Math.round(firstPlan.sectionHeightMm)} mm)
                        </strong>
                      </div>
                    )}
                    <div className="summary-line">
                      <span>Export segments</span>
                      <strong>{totalFiles} total files</strong>
                    </div>
                    {totalKeys > 0 && (
                      <>
                        <div className="summary-line">
                          <span>Connectors</span>
                          <strong>{formatConnectorSummary(layout.connectorStyle, totalKeys)}</strong>
                        </div>
                        <div className="summary-line">
                          <span>{isTabConnectorStyle(layout.connectorStyle) ? 'Slot depth' : 'Key total height'}</span>
                          <strong>
                            {isTabConnectorStyle(layout.connectorStyle)
                              ? `${connGeom.pocketDepthMm.toFixed(2)} mm (${connGeom.pocketDepthLayers}L)`
                              : `${connGeom.keyTotalHeightMm.toFixed(2)} mm (${Math.round(connGeom.engagementRatio * 100)}% seated)`}
                          </strong>
                        </div>
                        <div className="summary-line">
                          <span className="label-with-help">
                            <span>Backing &amp; raised pad</span>
                            <HelpTip
                              label="Backing & raised pad"
                              text="Solid black backing thickness plus any local raised pad added around connector slots so pockets stay deep enough."
                            />
                          </span>
                          <strong>
                            {connGeom.baseBackingMm.toFixed(2)} mm
                            {connGeom.bossExtraHeightMm > 0
                              ? ` + ${connGeom.bossExtraHeightMm.toFixed(2)} mm (${connGeom.bossTopZMm.toFixed(2)} mm)`
                              : ' (flush)'}
                          </strong>
                        </div>
                        <div className="summary-line">
                          <span className="label-with-help">
                            <span>Minimum black floor</span>
                            <HelpTip
                              label="Minimum black floor"
                              text="Minimum solid black plastic remaining behind the artwork under connector pockets to stop light from bleeding through."
                            />
                          </span>
                          <strong>{connGeom.minBlackFloorMm.toFixed(2)} mm min</strong>
                        </div>
                        <div className="summary-line">
                          <span className="label-with-help">
                            <span>Extra connector filament</span>
                            <HelpTip
                              label="Extra connector filament"
                              text="Estimated extra height and black filament added by the raised connector pads around seam pockets."
                            />
                          </span>
                          <strong>
                            +{filamentImpact.bossExtraHeightMm.toFixed(2)} mm · {filamentImpact.localBossExtraGrams >= 0 ? '+' : ''}
                            {filamentImpact.localBossExtraGrams.toFixed(1)} g ({filamentImpact.localBossExtraPct >= 0 ? '+' : ''}
                            {filamentImpact.localBossExtraPct.toFixed(1)}%)
                          </strong>
                        </div>
                      </>
                    )}
                    {firstEntry && (
                      <div className="summary-line">
                        <span>Plates / panel</span>
                        <strong>
                          {firstPlates}{' '}
                          {firstKeys > 0
                            ? `(${firstEntry.plan.sectionCount} + ${connectorCopy.shortUnitLabel})`
                            : firstPlates === 1
                              ? 'plate'
                              : 'plates'}
                        </strong>
                      </div>
                    )}
                    {firstPlates > BAMBU_MAX_PLATES && (
                      <div className="summary-line" style={{ color: '#fbbf24' }}>
                        <span>Exceeds Bambu max</span>
                        <strong>{BAMBU_MAX_PLATES} plates/file</strong>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        {activeTab === 'print' && (
          <>
            <div className="section">
              <h3 className="section-title">Orientation &amp; layers</h3>
              <Field label="Print orientation">
                {(id) => (
                  <select
                    id={id}
                    className="select"
                    value={filament.orientation}
                    onChange={(e) =>
                      onFilamentChange({ orientation: e.target.value as PrintOrientation })
                    }
                  >
                    <option value="face-down">Face-down · Smooth PEI (AMS)</option>
                    <option value="face-up">Face-up · Layered relief</option>
                  </select>
                )}
              </Field>

              <div className="grid-2 field">
                <Field label="First layer" className="">
                  {(id) => (
                    <select
                      id={id}
                      className="select tabular"
                      value={filament.initialLayerHeightMm}
                      onChange={(e) =>
                        onFilamentChange({ initialLayerHeightMm: Number(e.target.value) })
                      }
                    >
                      <option value={0.06}>0.06 mm</option>
                      <option value={0.08}>0.08 mm</option>
                      <option value={0.1}>0.10 mm</option>
                      <option value={0.12}>0.12 mm</option>
                      <option value={0.16}>0.16 mm</option>
                      <option value={0.2}>0.20 mm</option>
                    </select>
                  )}
                </Field>
                <Field label="Detail layer" className="">
                  {(id) => (
                    <select
                      id={id}
                      className="select tabular"
                      value={filament.layerHeightMm}
                      onChange={(e) => onFilamentChange({ layerHeightMm: Number(e.target.value) })}
                    >
                      <option value={0.06}>0.06 mm</option>
                      <option value={0.08}>0.08 mm</option>
                      <option value={0.1}>0.10 mm</option>
                      <option value={0.12}>0.12 mm</option>
                      <option value={0.16}>0.16 mm</option>
                      <option value={0.2}>0.20 mm</option>
                    </select>
                  )}
                </Field>
              </div>

              <label className="checkbox-row" style={{ marginBottom: filament.variableLayerHeights ? 8 : 10 }}>
                <span>Variable layer heights (finer detail + faster backing)</span>
                <input
                  type="checkbox"
                  checked={filament.variableLayerHeights}
                  onChange={(e) => onFilamentChange({ variableLayerHeights: e.target.checked })}
                />
              </label>

              {filament.variableLayerHeights && (
                <div className="grid-2 field">
                  <Field
                    label="Early layers (L2–4)"
                    help={
                      <HelpTip
                        label="Early layers (L2–4)"
                        text="Uses thinner layers near the front face (layers 2 to 4) for smoother dark-to-light shade transitions where filament translucency changes fastest."
                      />
                    }
                    className=""
                  >
                    {(id) => (
                      <select
                        id={id}
                        className="select tabular"
                        value={filament.earlyLayerHeightMm}
                        onChange={(e) =>
                          onFilamentChange({ earlyLayerHeightMm: Number(e.target.value) })
                        }
                      >
                        <option value={0.04}>0.04 mm</option>
                        <option value={0.06}>0.06 mm</option>
                        <option value={0.08}>0.08 mm</option>
                      </select>
                    )}
                  </Field>
                  <Field label="Backing layers" className="">
                    {(id) => (
                      <select
                        id={id}
                        className="select tabular"
                        value={filament.backingLayerHeightMm}
                        onChange={(e) =>
                          onFilamentChange({ backingLayerHeightMm: Number(e.target.value) })
                        }
                      >
                        <option value={0.12}>0.12 mm</option>
                        <option value={0.16}>0.16 mm</option>
                        <option value={0.2}>0.20 mm</option>
                      </select>
                    )}
                  </Field>
                </div>
              )}

              <Field
                label={filament.orientation === 'face-down' ? 'Black backing layers' : 'Base black layers'}
                value={`${filament.baseLayers} (${baseZ.toFixed(2)} mm)`}
              >
                {(id) => (
                  <input
                    id={id}
                    type="range"
                    {...sliderGestureProps}
                    min={3}
                    max={16}
                    step={1}
                    value={filament.baseLayers}
                    onChange={(e) => onFilamentChange({ baseLayers: Number(e.target.value) })}
                  />
                )}
              </Field>

              <Field
                label="White detail layers"
                value={`${filament.whiteLayers} (${detailZ.toFixed(2)} mm)`}
              >
                {(id) => (
                  <input
                    id={id}
                    type="range"
                    {...sliderGestureProps}
                    min={3}
                    max={16}
                    step={1}
                    value={filament.whiteLayers}
                    onChange={(e) => onFilamentChange({ whiteLayers: Number(e.target.value) })}
                  />
                )}
              </Field>

              <label className="checkbox-row">
                <span>Add mid-gray filament (Slot 3)</span>
                <input
                  type="checkbox"
                  checked={usesGray}
                  onChange={(e) =>
                    onFilamentChange(setGrayFilamentEnabled(filament, e.target.checked))
                  }
                />
              </label>

              {usesGray && (
                <div className="field-row" style={{ marginTop: 6, fontSize: 12, color: 'var(--text-muted)' }}>
                  <span className="tabular">{palette.length} combined tones · 3-color palette</span>
                  <button type="button" className="link-inline" onClick={onOpenCalibration}>
                    Calibrate gray
                  </button>
                </div>
              )}
            </div>

            <div className="section">
              <div className="field-row" style={{ marginBottom: 8 }}>
                <h3 className="section-title" style={{ margin: 0 }}>
                  Filament bleed
                </h3>
                <button type="button" className="link-inline" onClick={onOpenCalibration}>
                  Calibrate swatch
                </button>
              </div>

              {filament.calibrationMode === 'td' ? (
                <>
                  <Field label="Filament preset">
                    {(id) => (
                      <select
                        id={id}
                        className="select"
                        value={filament.whiteTDMm}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          const match = FILAMENT_PRESETS.find((p) => p.whiteTDMm === val);
                          onFilamentChange({
                            whiteTDMm: val,
                            profileName: match ? match.name : `TD ${val.toFixed(1)}`,
                          });
                        }}
                      >
                        {FILAMENT_PRESETS.map((p) => (
                          <option key={p.id} value={p.whiteTDMm}>
                            {p.name} ({p.whiteTDMm.toFixed(1)} mm TD)
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                  <Field
                    label="White translucency (TD)"
                    help={
                      <HelpTip
                        label="White translucency (TD)"
                        text="Transmission Distance (TD) is how far light passes through white filament before it looks solid. Higher values mean more translucent filament and softer shading."
                      />
                    }
                    value={`${filament.whiteTDMm.toFixed(1)} mm`}
                  >
                    {(id) => (
                      <input
                        id={id}
                        type="range"
                        {...sliderGestureProps}
                        min={0.8}
                        max={10}
                        step={0.1}
                        value={filament.whiteTDMm}
                        onChange={(e) =>
                          onFilamentChange({
                            whiteTDMm: Number(e.target.value),
                            profileName: `TD ${Number(e.target.value).toFixed(1)} mm`,
                          })
                        }
                      />
                    )}
                  </Field>
                </>
              ) : (
                <div className="field" style={{ color: 'var(--text-muted)', fontSize: 12.5 }}>
                  Active profile: <strong style={{ color: 'var(--text-light)' }}>{filament.profileName}</strong>
                </div>
              )}

              <div className="field" style={{ marginBottom: 8 }}>
                <div className="field-row" style={{ marginBottom: 5 }}>
                  <span className="field-label">Active palettes</span>
                  <span className="field-value tabular">{palette.length} tones</span>
                </div>
                <div className="preset-row">
                  {(
                    [
                      { key: 'white-on-black' as RampPairKey, label: 'W / Black' },
                      { key: 'white-on-gray' as RampPairKey, label: 'W / Gray' },
                      { key: 'gray-on-black' as RampPairKey, label: 'G / Black' },
                    ]
                  ).map((item) => {
                    const isOn = activeRampKeys.includes(item.key);
                    return (
                      <button
                        key={item.key}
                        type="button"
                        className="preset-item"
                        aria-pressed={isOn}
                        style={
                          isOn
                            ? {
                                borderColor: 'var(--accent)',
                                backgroundColor: 'rgba(37, 99, 235, 0.2)',
                                color: 'var(--text-light)',
                              }
                            : undefined
                        }
                        onClick={() => onFilamentChange(toggleActiveRampKey(filament, item.key))}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="curve-strip" title="Merged active palettes sorted dark to light">
                {palette.map((entry, i) => {
                  const v = Math.round(entry.brightness * 255);
                  return (
                    <div
                      key={i}
                      className="curve-swatch"
                      title={`${entry.layers}L ${entry.foreground} on ${entry.background} · ${Math.round(entry.brightness * 100)}%`}
                      style={{ backgroundColor: `rgb(${v},${v},${v})` }}
                    />
                  );
                })}
              </div>
            </div>

            <div className="section">
              <Field
                label="Export grid (mm)"
                value={`${filament.resolutionMm.toFixed(2)} mm · ${
                  filament.resolutionMm <= 0.25
                    ? 'Ultra'
                    : filament.resolutionMm <= 0.45
                      ? 'Fine'
                      : filament.resolutionMm <= 0.75
                        ? 'Standard'
                        : 'Fast'
                }`}
                footer={
                  selectedPanel ? (
                    <div className="field-row tabular" style={{ marginTop: 4, color: 'var(--text-muted)', fontSize: 11.5 }}>
                      <span>P{selectedIndex + 1} export mesh</span>
                      <span>
                        {Math.max(2, Math.round(layout.panelWidthMm / Math.max(0.2, filament.resolutionMm)) + 1)}×
                        {Math.max(2, Math.round(getPanelHeightMm(selectedPanel, layout) / Math.max(0.2, filament.resolutionMm)) + 1)} cells
                      </span>
                    </div>
                  ) : null
                }
              >
                {(id) => (
                  <input
                    id={id}
                    type="range"
                    {...sliderGestureProps}
                    min={0.2}
                    max={1.2}
                    step={0.05}
                    value={filament.resolutionMm}
                    onChange={(e) => onFilamentChange({ resolutionMm: Number(e.target.value) })}
                  />
                )}
              </Field>

              <Field
                label="Curve smoothing (SVG)"
                value={
                  filament.curveSmoothing === 0
                    ? 'Raw'
                    : filament.curveSmoothing === 1
                      ? 'Light'
                      : filament.curveSmoothing === 2
                        ? 'Smooth'
                        : 'Ultra'
                }
              >
                {(id) => (
                  <input
                    id={id}
                    type="range"
                    {...sliderGestureProps}
                    min={0}
                    max={3}
                    step={1}
                    value={filament.curveSmoothing}
                    onChange={(e) => onFilamentChange({ curveSmoothing: Number(e.target.value) })}
                  />
                )}
              </Field>

              <Field
                label="Dithering"
                help={
                  <HelpTip
                    label="Dithering"
                    text="Clean steps keep crisp flat bands between layers. Ordered pattern dither mixes neighboring layer steps in a fine grid to smooth gradual shading."
                  />
                }
              >
                {(id) => (
                  <select
                    id={id}
                    className="select"
                    value={filament.dithering}
                    onChange={(e) =>
                      onFilamentChange({ dithering: e.target.value as 'none' | 'bayer' })
                    }
                  >
                    <option value="none">Clean steps</option>
                    <option value="bayer">Ordered pattern dither</option>
                  </select>
                )}
              </Field>
            </div>

            <div className="summary-box tabular">
              <div className="summary-line">
                <span>AMS Slot 1</span>
                <strong>Black (backing / ink)</strong>
              </div>
              <div className="summary-line">
                <span>AMS Slot 2</span>
                <strong>White (detail bleed)</strong>
              </div>
              {usesGray && (
                <div className="summary-line">
                  <span>AMS Slot 3</span>
                  <strong>Gray (midtones)</strong>
                </div>
              )}
              <div className="summary-line">
                <span>Total thickness</span>
                <strong>{totalZ.toFixed(2)} mm</strong>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Always-visible pinned export footer */}
      <div className="inspector-export-footer">
        {isExporting ? (
          <div className="export-progress-card" role="status" aria-live="polite">
            <div className="export-progress-card-head">
              <span className="export-progress-stage" title={exportProgress?.stage ?? 'Starting export...'}>
                {exportProgress?.stage ?? 'Starting export...'}
              </span>
              <span className="export-progress-pct tabular">
                {Math.max(0, Math.min(100, Math.round(exportProgress?.percent ?? 0)))}%
              </span>
            </div>
            <div
              className="export-progress-track"
              role="progressbar"
              aria-valuenow={Math.max(0, Math.min(100, Math.round(exportProgress?.percent ?? 0)))}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={exportProgress?.stage ?? 'Export progress'}
            >
              <div
                className="export-progress-fill"
                style={{
                  width: `${Math.max(0, Math.min(100, Math.round(exportProgress?.percent ?? 0)))}%`,
                }}
              />
            </div>
            <div className="export-progress-card-foot">
              <span className="export-progress-detail tabular">
                {exportProgress && exportProgress.totalPanels > 0
                  ? `Panel ${exportProgress.panelIndex}/${exportProgress.totalPanels}${
                      exportProgress.totalSections > 0 && exportProgress.sectionIndex > 0
                        ? ` · Section ${exportProgress.sectionIndex}/${exportProgress.totalSections}`
                        : ''
                    }`
                  : 'Running in background worker'}
              </span>
              <button
                type="button"
                className="btn btn-cancel btn-xs"
                onClick={onCancelExport}
              >
                <X size={13} />
                <span>Cancel</span>
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-full"
            onClick={onExportMultiPlate3mf}
            title={
              panels.length === 1
                ? 'Single multi-plate .3MF project with all plates and connectors'
                : `ZIP containing ${panels.length} per-panel multi-plate .3MF projects`
            }
          >
            <Download size={14} />
            <span>
              {panels.length === 1
                ? `Export .3MF (${firstPlates} ${firstPlates === 1 ? 'plate' : 'plates'})`
                : `Export ${panels.length}× .3MF bundle (.zip · ${totalPlates} ${totalPlates === 1 ? 'plate' : 'plates'})`}
            </span>
          </button>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6, marginTop: 8 }}>
          <button
            type="button"
            className="btn"
            onClick={onExportSelectedPanel}
            disabled={isExporting}
            style={{ padding: '0 6px' }}
            title={`Multi-plate .3MF project for Panel ${selectedIndex + 1} only`}
          >
            P{selectedIndex + 1} .3mf
          </button>
          <button
            type="button"
            className="btn"
            onClick={onExportSelectedSvg}
            disabled={isExporting}
            style={{ padding: '0 6px' }}
            title={`Smoothed 2D layered vector SVG for Panel ${selectedIndex + 1}`}
          >
            P{selectedIndex + 1} .svg
          </button>
          <button
            type="button"
            className="btn"
            onClick={onExportAllZip}
            disabled={isExporting}
            style={{ padding: '0 6px' }}
            title="Flat ZIP of individual per-segment .3MF files for manual slicer layout"
          >
            Flat .zip
          </button>
        </div>
        <div className="export-format-note">
          {panels.length > 1
            ? 'Bundle .zip = 1 multi-plate .3MF/panel · Flat .zip = unbundled segment files'
            : '.3MF = all plates in 1 project · Flat .zip = unbundled segment files'}
        </div>
        {!isExporting && (
          <StatusAlert status={statusNotice} onDismiss={onDismissStatus} style={{ marginTop: 6 }} />
        )}
      </div>
    </aside>
  );
}
