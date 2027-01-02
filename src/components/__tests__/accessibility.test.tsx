import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { FilamentConfig, LayoutConfig, PanelConfig, ProcessedPanel, ToneConfig } from '../../types';
import { ActionToast } from '../ActionToast';
import { AiPromptModal } from '../AiPromptModal';
import { CalibrationModal } from '../CalibrationModal';
import { Field } from '../Field';
import { GuideModal } from '../GuideModal';
import { Inspector } from '../Inspector';
import { InspectorPrintTab } from '../InspectorPrintTab';
import { PanelSwitcher } from '../PanelSwitcher';
import { Preview3D } from '../Preview3D';
import { StatusAlert } from '../StatusAlert';
import { TopBar } from '../TopBar';
import { getNextIndexForKey, handleTabListKeyDown } from '../tablistKeyboard';

const SAMPLE_LAYOUT: LayoutConfig = {
  panelCount: 3,
  panelWidthMm: 80,
  panelHeightMm: 240,
  gapMm: 10,
  plateWidthMm: 256,
  plateHeightMm: 256,
  sectionsPerPanel: 0,
  connectorStyle: 'back-keys',
  connectorClearanceMm: 0.1,
  connectorDrawMm: 0.15,
  connectorPocketDepthMm: 2.2,
  connectorProudMm: 0.6,
  connectorRibHeightMm: 2.8,
  connectorElephantFootMm: 0,
  seamContentAware: true,
  seamSearchWindowMm: 10,
  seamShiplap: true,
  seamDarkEdgeEnabled: true,
  seamDarkEdgeWidthMm: 0.45,
  seamDarkEdgeThreshold: 0.35,
  mappingMode: 'wall',
  imageScale: 1,
  imagePanX: 0,
  imagePanY: 0,
};

const SAMPLE_PANELS: PanelConfig[] = [
  { id: 1, yOffsetMm: 0, heightMmOverride: null, cropBox: null },
  { id: 2, yOffsetMm: 25, heightMmOverride: null, cropBox: null },
  { id: 3, yOffsetMm: -15, heightMmOverride: null, cropBox: null },
];

const SAMPLE_FILAMENT: FilamentConfig = {
  orientation: 'face-down',
  layerHeightMm: 0.08,
  initialLayerHeightMm: 0.08,
  variableLayerHeights: false,
  earlyLayerHeightMm: 0.06,
  backingLayerHeightMm: 0.2,
  baseLayers: 6,
  whiteLayers: 10,
  whiteTDMm: 4.5,
  useGrayFilament: false,
  grayLayers: 3,
  grayTDMm: 2.5,
  calibrationMode: 'td',
  measuredSteps: [],
  measuredGraySteps: [],
  measuredGrayOnBlackSteps: [],
  resolutionMm: 0.4,
  curveSmoothing: 2,
  dithering: 'none',
  profileName: 'Standard White PLA',
};

const SAMPLE_TONE: ToneConfig = {
  brightness: 0,
  contrast: 10,
  gamma: 1,
  blackCrush: 0,
  whiteClip: 0,
  smoothing: 0,
  invert: false,
};

const SAMPLE_PROCESSED_PANEL: ProcessedPanel = {
  id: 1,
  widthMm: 80,
  heightMm: 240,
  yOffsetMm: 0,
  cols: 20,
  rows: 60,
  maxZMm: 1.28,
  baseZMm: 0.48,
  triangleCount: 0,
  layerGrid: new Uint8Array(20 * 60),
  floatLayerGrid: new Float32Array(20 * 60),
  simulatedData: { width: 20, height: 60, data: new Uint8ClampedArray(20 * 60 * 4) } as ImageData,
  layerMapData: { width: 20, height: 60, data: new Uint8ClampedArray(20 * 60 * 4) } as ImageData,
  sourceData: { width: 20, height: 60, data: new Uint8ClampedArray(20 * 60 * 4) } as ImageData,
};

function renderInspectorMarkup(): string {
  const noop = () => {};
  return renderToStaticMarkup(
    <Inspector
      activeTab="panels"
      onTabChange={noop}
      panels={SAMPLE_PANELS}
      selectedPanelId={1}
      layout={SAMPLE_LAYOUT}
      filament={SAMPLE_FILAMENT}
      tone={SAMPLE_TONE}
      isExporting={false}
      statusNotice={null}
      onDismissStatus={noop}
      exportProgress={null}
      onLayoutChange={noop}
      onPanelCountChange={noop}
      onSelectPanel={noop}
      onUpdatePanel={noop}
      onApplyStaggerPreset={noop}
      onFilamentChange={noop}
      onToneChange={noop}
      onResetFraming={noop}
      onResetTone={noop}
      onOpenCalibration={noop}
      onOpenCropPanels={noop}
      onExportMultiPlate3mf={noop}
      onExportSelectedPanel={noop}
      onExportSelectedSvg={noop}
      onExportAllZip={noop}
      onExportConnectorCoupon={noop}
      onCancelExport={noop}
    />
  );
}

function getMatchedIds(html: string, tag: 'input' | 'select'): string[] {
  const regex = new RegExp(`<${tag}\\b[^>]*>`, 'g');
  const tags = html.match(regex) ?? [];
  return tags
    .filter((el) => !/type="checkbox"|type="file"|type="hidden"/.test(el))
    .map((el) => el.match(/\bid="([^"]+)"/)?.[1] ?? '');
}

function getLabelForIds(html: string): Set<string> {
  const matches = html.matchAll(/<label\b[^>]*\bfor="([^"]+)"/g);
  return new Set(Array.from(matches, (m) => m[1]));
}

describe('Accessibility & keyboard invariants', () => {
  describe('tablistKeyboard helpers', () => {
    it('wraps horizontal ArrowLeft/ArrowRight and handles Home/End', () => {
      expect(getNextIndexForKey('ArrowRight', 0, 3, 'horizontal')).toBe(1);
      expect(getNextIndexForKey('ArrowRight', 2, 3, 'horizontal')).toBe(0);
      expect(getNextIndexForKey('ArrowLeft', 0, 3, 'horizontal')).toBe(2);
      expect(getNextIndexForKey('Home', 2, 3, 'horizontal')).toBe(0);
      expect(getNextIndexForKey('End', 0, 3, 'horizontal')).toBe(2);
      expect(getNextIndexForKey('ArrowDown', 0, 3, 'horizontal')).toBeNull();
    });

    it('wraps vertical ArrowUp/ArrowDown for menus', () => {
      expect(getNextIndexForKey('ArrowDown', 0, 4, 'vertical')).toBe(1);
      expect(getNextIndexForKey('ArrowDown', 3, 4, 'vertical')).toBe(0);
      expect(getNextIndexForKey('ArrowUp', 0, 4, 'vertical')).toBe(3);
      expect(getNextIndexForKey('Home', 2, 4, 'vertical')).toBe(0);
      expect(getNextIndexForKey('End', 1, 4, 'vertical')).toBe(3);
    });

    it('invokes onSelect and prevents default on ArrowRight', () => {
      const onSelect = vi.fn();
      const preventDefault = vi.fn();
      const focus = vi.fn();
      const event = {
        key: 'ArrowRight',
        preventDefault,
        currentTarget: {
          closest: () => ({
            querySelectorAll: () => [{ focus: vi.fn() }, { focus }, { focus: vi.fn() }],
          }),
        },
      } as unknown as React.KeyboardEvent<HTMLElement>;

      handleTabListKeyDown(event, ['wall', 'crop', 'plates'] as const, 0, onSelect);
      expect(preventDefault).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledWith('crop');
      expect(focus).toHaveBeenCalledTimes(1);
    });
  });

  describe('Programmatic labels (WCAG 1.3.1 & 4.1.2)', () => {
    it('wires Field label[for] to the child control id', () => {
      const html = renderToStaticMarkup(
        <Field label="Panel count" value={6}>
          {(id) => <input id={id} type="range" min={1} max={12} defaultValue={6} />}
        </Field>
      );
      const labelFors = getLabelForIds(html);
      const inputIds = getMatchedIds(html, 'input');
      expect(inputIds.length).toBe(1);
      expect(labelFors.has(inputIds[0])).toBe(true);
    });

    it('labels every non-checkbox input and select in Inspector and InspectorPrintTab', () => {
      const noop = () => {};
      const inspectorHtml = renderInspectorMarkup();
      const inspectorLabels = getLabelForIds(inspectorHtml);
      for (const id of [...getMatchedIds(inspectorHtml, 'input'), ...getMatchedIds(inspectorHtml, 'select')]) {
        expect(id).not.toBe('');
        expect(inspectorLabels.has(id)).toBe(true);
      }

      const printHtml = renderToStaticMarkup(
        <InspectorPrintTab
          filament={SAMPLE_FILAMENT}
          layout={SAMPLE_LAYOUT}
          selectedPanel={SAMPLE_PANELS[0]}
          selectedIndex={0}
          usesGray={false}
          sliderGestureProps={{
            onPointerDown: noop,
            onPointerUp: noop,
            onPointerCancel: noop,
            onBlur: noop,
          }}
          onFilamentChange={noop}
          onOpenCalibration={noop}
        />
      );
      const printLabels = getLabelForIds(printHtml);
      for (const id of [...getMatchedIds(printHtml, 'input'), ...getMatchedIds(printHtml, 'select')]) {
        expect(id).not.toBe('');
        expect(printLabels.has(id)).toBe(true);
      }
    });

    it('labels Quality select and Depth slider and exposes keyboard focusable viewport in Preview3D', () => {
      const html = renderToStaticMarkup(
        <Preview3D
          panels={SAMPLE_PANELS}
          selectedPanelId={1}
          panel={SAMPLE_PROCESSED_PANEL}
          filament={SAMPLE_FILAMENT}
          layout={SAMPLE_LAYOUT}
          previewQuality="sharp"
          onSelectPanel={() => {}}
          onPreviewQualityChange={() => {}}
        />
      );
      const labels = getLabelForIds(html);
      const inputs = getMatchedIds(html, 'input');
      const selects = getMatchedIds(html, 'select');
      expect(inputs.length).toBe(1);
      expect(selects.length).toBe(1);
      expect(labels.has(inputs[0])).toBe(true);
      expect(labels.has(selects[0])).toBe(true);
      expect(html).toContain('aria-roledescription="3D panel preview"');
      expect(html).toContain('tabindex="0"');
      expect(html).toContain('aria-pressed="false"');
      expect(html).toContain('role="status"');
    });
  });

  describe('Landmarks, headings, tablists, modals & live regions', () => {
    it('renders page-level h1 and accessible controls in TopBar', () => {
      const noop = () => {};
      const html = renderToStaticMarkup(
        <TopBar
          onUploadClick={noop}
          onSaveConfig={noop}
          onImportConfigClick={noop}
          panelCount={3}
          selectedPanelNumber={1}
          firstPlates={1}
          onExportMultiPlate3mf={noop}
          onExportSelectedPanel={noop}
          onExportAllZip={noop}
          onExportSelectedSvg={noop}
          onCancelExport={noop}
          isExporting={false}
          exportProgress={null}
          canUndo={false}
          canRedo={false}
          onUndo={noop}
          onRedo={noop}
          saveStatus="saved"
          showResetSample={false}
          onResetToSample={noop}
          onOpenGuide={noop}
          onOpenAiPrompt={noop}
        />
      );
      expect(html).toContain('<header class="topbar">');
      expect(html).toContain('<h1 class="brand-mark">');
      expect(html).toContain('aria-label="Undo"');
      expect(html).toContain('aria-label="Redo"');
      expect(html).toContain('aria-haspopup="menu"');
      expect(html).toContain('role="status"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain('>Guide<');
    });

    it('uses roving tabIndex on PanelSwitcher tabs', () => {
      const html = renderToStaticMarkup(
        <PanelSwitcher
          panels={SAMPLE_PANELS}
          selectedPanelId={2}
          onSelectPanel={() => {}}
        />
      );
      expect(html).toContain('role="tablist"');
      expect((html.match(/tabindex="0"/g) ?? []).length).toBe(1);
      expect((html.match(/tabindex="-1"/g) ?? []).length).toBe(2);
      expect((html.match(/aria-selected="true"/g) ?? []).length).toBe(1);
    });

    it('maintains sequential h2 headings in Inspector and h2->h3 in CalibrationModal without button-in-label nesting', () => {
      const noop = () => {};
      const inspectorHtml = renderInspectorMarkup();
      expect(inspectorHtml).toContain('<h2 class="section-title"');
      expect(inspectorHtml).not.toContain('<h3 ');
      expect(inspectorHtml).toContain('role="tabpanel"');
      expect(inspectorHtml).toContain('aria-controls=');

      const modalHtml = renderToStaticMarkup(
        <CalibrationModal
          filament={SAMPLE_FILAMENT}
          onFilamentChange={noop}
          onClose={noop}
        />
      );
      expect(modalHtml).toContain('role="dialog"');
      expect(modalHtml).toContain('aria-modal="true"');
      expect((modalHtml.match(/<h2\b/g) ?? []).length).toBe(1);
      expect((modalHtml.match(/<h3\b/g) ?? []).length).toBe(2);
      expect(modalHtml).not.toMatch(/<label\b[^>]*>(?:(?!<\/label>)[\s\S])*?<button\b/);
      for (const pairLabel of [
        'White on Gray',
        'Gray on Black',
        'White on Black',
        'Gray on White',
        'Black on White',
        'Black on Gray',
      ]) {
        expect(modalHtml).toContain(pairLabel);
      }
    });

    it('surfaces all 6 active palette buttons in InspectorPrintTab when Mid-Gray is enabled', () => {
      const noop = () => {};
      const grayHtml = renderToStaticMarkup(
        <InspectorPrintTab
          filament={{ ...SAMPLE_FILAMENT, useGrayFilament: true }}
          layout={SAMPLE_LAYOUT}
          selectedPanel={SAMPLE_PANELS[0]}
          selectedIndex={0}
          usesGray={true}
          sliderGestureProps={{
            onPointerDown: noop,
            onPointerUp: noop,
            onPointerCancel: noop,
            onBlur: noop,
          }}
          onFilamentChange={noop}
          onOpenCalibration={noop}
        />
      );
      for (const label of [
        'White on Gray',
        'Gray on Black',
        'White on Black',
        'Gray on White',
        'Black on White',
        'Black on Gray',
      ]) {
        expect(grayHtml).toContain(`title="${label}"`);
      }
    });

    it('renders accessible AiPromptModal builder with live SVG preview, radiogroups, and subject input', () => {
      const html = renderToStaticMarkup(
        <AiPromptModal panelCount={6} onClose={() => {}} />
      );
      expect(html).toContain('role="dialog"');
      expect(html).toContain('aria-modal="true"');
      expect(html).toContain('aria-labelledby=');
      expect(html).toContain('AI Art Prompt Builder');
      expect(html).toContain('6-panel');
      expect(html).toContain('role="img"');
      expect(html).toContain('Live monochrome preview of 6 vertical wall panels');
      expect((html.match(/role="radiogroup"/g) ?? []).length).toBe(3);
      expect(html).toContain('role="radio"');
      expect(html).toContain('aria-checked="true"');
      expect(html).toContain('Continuous Cross-Panel Thread');
      expect(html).toContain('Chiaroscuro / Rim Light');
      expect(html).toContain('Sculpted Mid-Gray Depth');
      expect(html).toContain('Subject / Motif (optional)');
      expect(html).toContain('aria-label="Close AI prompt builder"');
      expect(html).toContain('role="status"');
      expect(html).toContain('aria-live="polite"');

      const labels = getLabelForIds(html);
      const inputs = getMatchedIds(html, 'input');
      expect(inputs.length).toBe(1);
      expect(labels.has(inputs[0])).toBe(true);
    });

    it('renders accessible step-by-step GuideModal wizard for Step 1 paths and calibration steps', () => {
      const step1Html = renderToStaticMarkup(
        <GuideModal
          onClose={() => {}}
          onOpenCalibration={() => {}}
          onStartFresh={() => {}}
          onStartWithPresets={() => {}}
        />
      );
      expect(step1Html).toContain('role="dialog"');
      expect(step1Html).toContain('aria-modal="true"');
      expect(step1Html).toContain('aria-labelledby=');
      expect(step1Html).toContain('Step 1 of 5');
      expect(step1Html).toContain('aria-current="step"');
      expect(step1Html).toContain('Start with nothing (blank / upload your own)');
      expect(step1Html).toContain('Start with our presets &amp; calibrations');
      expect(step1Html).toContain('Calibrate yourself');
      expect(step1Html).toContain('aria-label="Close guide"');
      expect(step1Html).toContain('role="status"');

      const step2Html = renderToStaticMarkup(
        <GuideModal onClose={() => {}} onOpenCalibration={() => {}} initialStep={1} />
      );
      expect(step2Html).toContain('Step 2 of 5');
      expect(step2Html).toContain('Orientation &amp; layers');
      expect(step2Html).toContain('Calibrate filament');
      expect(step2Html).toContain('>Back<');
      expect(step2Html).toContain('>Next<');

      const step3Html = renderToStaticMarkup(
        <GuideModal onClose={() => {}} onOpenCalibration={() => {}} initialStep={2} />
      );
      expect(step3Html).toContain('Step 3 of 5');
      expect(step3Html).toContain('Print calibration swatches');
      for (const pairLabel of [
        'White on Gray',
        'Gray on Black',
        'White on Black',
        'Gray on White',
        'Black on White',
        'Black on Gray',
      ]) {
        expect(step3Html).toContain(pairLabel);
      }

      const step4Html = renderToStaticMarkup(
        <GuideModal onClose={() => {}} onOpenCalibration={() => {}} initialStep={3} />
      );
      expect(step4Html).toContain('Step 4 of 5');
      expect(step4Html).toContain('Photo-sample on White A4 paper');
      expect(step4Html).toContain('Auto-calibrate vs A4');

      const step5Html = renderToStaticMarkup(
        <GuideModal onClose={() => {}} onOpenCalibration={() => {}} initialStep={4} />
      );
      expect(step5Html).toContain('Step 5 of 5');
      expect(step5Html).toContain('Activate palettes, save &amp; export');
      expect(step5Html).toContain('Save &amp; apply');
      expect(step5Html).toContain('Export .3MF');
      expect(step5Html).toContain('Calibrate filament');
    });

    it('announces StatusAlert and ActionToast with appropriate live regions', () => {
      const errHtml = renderToStaticMarkup(
        <StatusAlert
          status={{ severity: 'error', message: 'Export failed' }}
          onDismiss={() => {}}
        />
      );
      expect(errHtml).toContain('role="alert"');
      expect(errHtml).toContain('aria-live="assertive"');
      expect(errHtml).toContain('aria-label="Dismiss alert"');

      const okHtml = renderToStaticMarkup(
        <StatusAlert status={{ severity: 'success', message: 'Saved' }} />
      );
      expect(okHtml).toContain('role="status"');
      expect(okHtml).toContain('aria-live="polite"');

      const toastHtml = renderToStaticMarkup(
        <ActionToast
          toast={{ id: 1, message: 'Applied Wave stagger', undoable: true }}
          canUndo
          onUndo={() => {}}
          onDismiss={() => {}}
        />
      );
      expect(toastHtml).toContain('role="status"');
      expect(toastHtml).toContain('aria-live="polite"');
      expect(toastHtml).toContain('aria-label="Dismiss notification"');
    });
  });
});
