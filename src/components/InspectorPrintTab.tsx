import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Field } from './Field';
import { HelpTip } from './HelpTip';
import type {
  FilamentConfig,
  LayoutConfig,
  PanelConfig,
  PrintOrientation,
  RampPairKey,
} from '../types';
import {
  ALL_RAMP_PAIR_KEYS,
  buildDualBackingPalette,
  FILAMENT_PRESETS,
  getActiveRampKeys,
  getLayerHeightSchedule,
  RAMP_PAIR_LABELS,
  setGrayFilamentEnabled,
  toggleActiveRampKey,
} from '../lib/calibration';
import { getPanelHeightMm } from '../lib/imageProcessor';

interface InspectorPrintTabProps {
  filament: FilamentConfig;
  layout: LayoutConfig;
  selectedPanel: PanelConfig | undefined;
  selectedIndex: number;
  usesGray: boolean;
  sliderGestureProps: {
    onPointerDown: () => void;
    onPointerUp: () => void;
    onPointerCancel: () => void;
    onBlur: () => void;
  };
  onFilamentChange: (patch: Partial<FilamentConfig>) => void;
  onOpenCalibration: () => void;
}

export function InspectorPrintTab({
  filament,
  layout,
  selectedPanel,
  selectedIndex,
  usesGray,
  sliderGestureProps,
  onFilamentChange,
  onOpenCalibration,
}: InspectorPrintTabProps) {
  const [layersOpen, setLayersOpen] = useState(false);
  const [advancedMeshOpen, setAdvancedMeshOpen] = useState(false);
  const activeRampKeys = getActiveRampKeys(filament);
  const palette = buildDualBackingPalette(filament);
  const schedule = getLayerHeightSchedule(filament);
  const baseZ = schedule.backingZMm;
  const detailZ = schedule.detailZMm;
  const totalZ = schedule.totalZMm;
  const totalLayers = filament.baseLayers + filament.whiteLayers;

  return (
    <>
      <div className="section">
        <h2 className="section-title">Print setup</h2>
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

        <div className="subsection-divider">
          <button
            type="button"
            className="collapsible-header sub"
            onClick={() => setLayersOpen((v) => !v)}
            aria-expanded={layersOpen}
          >
            <span>Layer heights</span>
            <span className="collapsible-meta">
              <span className="plate-status-badge tabular">
                {filament.layerHeightMm.toFixed(2)} mm · {totalLayers}L
              </span>
              {layersOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </span>
          </button>

          {layersOpen && (
            <div style={{ marginTop: 10 }}>
              <div className="grid-2 field">
                {(
                  [
                    {
                      label: 'First layer',
                      key: 'initialLayerHeightMm',
                      value: filament.initialLayerHeightMm,
                    },
                    {
                      label: 'Detail layer',
                      key: 'layerHeightMm',
                      value: filament.layerHeightMm,
                    },
                  ] as const
                ).map((field) => (
                  <Field key={field.key} label={field.label} className="">
                    {(id) => (
                      <select
                        id={id}
                        className="select tabular"
                        value={field.value}
                        onChange={(e) => onFilamentChange({ [field.key]: Number(e.target.value) })}
                      >
                        {[0.06, 0.08, 0.1, 0.12, 0.16, 0.2].map((lh) => (
                          <option key={lh} value={lh}>
                            {lh.toFixed(2)} mm
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                ))}
              </div>

              <label className="checkbox-row" style={{ marginBottom: filament.variableLayerHeights ? 8 : 10 }}>
                <span className="label-with-help">
                  <span>Variable layer heights</span>
                  <HelpTip
                    label="Variable layer heights"
                    text="Uses finer layers near the front face for smoother shading and thicker layers for faster backing."
                  />
                </span>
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
                className=""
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
            </div>
          )}
        </div>
      </div>

      <div className="section">
        <div className="field-row" style={{ marginBottom: 8 }}>
          <h2 className="section-title" style={{ margin: 0 }}>
            Filament bleed
          </h2>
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
          <div className={`preset-row ${usesGray ? '' : 'cols-2'}`}>
            {(usesGray
              ? ALL_RAMP_PAIR_KEYS
              : (['white-on-black', 'black-on-white'] as readonly RampPairKey[])
            ).map((key) => {
              const isOn = activeRampKeys.includes(key);
              const meta = RAMP_PAIR_LABELS[key];
              return (
                <button
                  key={key}
                  type="button"
                  className={`preset-item ${isOn ? 'active' : ''}`}
                  aria-pressed={isOn}
                  title={meta.full}
                  onClick={() => onFilamentChange(toggleActiveRampKey(filament, key))}
                >
                  {meta.short}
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
        <button
          type="button"
          className="collapsible-header"
          onClick={() => setAdvancedMeshOpen((v) => !v)}
          aria-expanded={advancedMeshOpen}
        >
          <span>Mesh &amp; dithering</span>
          <span className="collapsible-meta">
            <span className="plate-status-badge tabular">
              {filament.resolutionMm.toFixed(2)} mm · {filament.dithering === 'bayer' ? 'Dither' : 'Clean'}
            </span>
            {advancedMeshOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          </span>
        </button>

        {advancedMeshOpen && (
          <div style={{ marginTop: 12 }}>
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
        )}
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
  );
}
