import type {
  ExportObjectGroup,
  FilamentConfig,
  LayoutConfig,
  ToneConfig,
} from '../types';
import { getTotalDetailLayers } from './calibration';
import { processPanelRgba } from './imageProcessor';
import {
  buildMultiPlateProject3mf,
  buildPanelMultiMaterialParts,
  computeContentAwareSeamCuts,
  computePanelSections,
  countKeysForSectionPlan,
  isConnectorEnabled,
} from './mesh3mf';
import { buildLayeredSvgString } from './vectorize';
import { initPanelsWasm } from './wasm/panelsWasm';

export interface PanelSamplePayload {
  panelIndex: number;
  panelId: number;
  rgbaBuffer: ArrayBuffer;
  cols: number;
  rows: number;
  exactCols: number;
  exactRows: number;
  widthMm: number;
  heightMm: number;
  yOffsetMm: number;
}

export type ExportWorkerRequest =
  | {
      id: number;
      type: 'panel-multiplate-3mf';
      sample: PanelSamplePayload;
      layout: LayoutConfig;
      filament: FilamentConfig;
      tone: ToneConfig;
    }
  | {
      id: number;
      type: 'panel-svg';
      sample: PanelSamplePayload;
      filament: FilamentConfig;
      tone: ToneConfig;
    };

export type ExportWorkerResponse =
  | {
      id: number;
      ok: true;
      type: 'panel-multiplate-3mf';
      name: string;
      plateCount: number;
      keyCount: number;
      buffer: ArrayBuffer;
    }
  | {
      id: number;
      ok: true;
      type: 'panel-svg';
      svg: string;
    }
  | {
      id: number;
      ok: false;
      error: string;
    };

export async function runPanelMultiPlate3mfJob(
  sample: PanelSamplePayload,
  layout: LayoutConfig,
  filament: FilamentConfig,
  tone: ToneConfig
): Promise<{
  name: string;
  plateCount: number;
  keyCount: number;
  buffer: ArrayBuffer;
}> {
  const processed = processPanelRgba(
    new Uint8ClampedArray(sample.rgbaBuffer),
    sample.cols,
    sample.rows,
    sample.exactCols,
    sample.exactRows,
    sample.widthMm,
    sample.heightMm,
    sample.yOffsetMm,
    sample.panelId,
    filament,
    tone,
    { forExport: true }
  );

  const plan = computePanelSections(
    processed.heightMm,
    layout.plateWidthMm,
    layout.plateHeightMm,
    processed.widthMm,
    layout.sectionsPerPanel
  );
  const seamCuts = computeContentAwareSeamCuts(processed, plan, {
    enabled: layout.seamContentAware ?? true,
    searchWindowMm: layout.seamSearchWindowMm ?? 10,
    maxStep: getTotalDetailLayers(filament),
    orientation: filament.orientation,
    plateWidthMm: layout.plateWidthMm,
    plateHeightMm: layout.plateHeightMm,
  });

  const segments: ExportObjectGroup[] = [];
  for (let sr = 0; sr < plan.segRows; sr++) {
    for (let sc = 0; sc < plan.segCols; sc++) {
      const built = buildPanelMultiMaterialParts(processed, filament, {
        segCol: sc,
        segRow: sr,
        segCols: plan.segCols,
        segRows: plan.segRows,
        connectorStyle: layout.connectorStyle,
        connectorClearanceMm: layout.connectorClearanceMm,
        connectorDrawMm: layout.connectorDrawMm,
        connectorPocketDepthMm: layout.connectorPocketDepthMm,
        connectorProudMm: layout.connectorProudMm,
        connectorElephantFootMm: layout.connectorElephantFootMm,
        seamRowCuts: seamCuts.rowCuts,
        seamColCuts: seamCuts.colCuts,
        seamShiplap: layout.seamShiplap ?? true,
        seamDarkEdgeEnabled: layout.seamDarkEdgeEnabled ?? true,
        seamDarkEdgeWidthMm: layout.seamDarkEdgeWidthMm ?? 0.45,
        seamDarkEdgeThreshold: layout.seamDarkEdgeThreshold ?? 0.35,
      });
      const label =
        plan.segCols > 1
          ? `panel_${String(sample.panelIndex + 1).padStart(2, '0')}_r${sr + 1}c${sc + 1}`
          : plan.segRows > 1
            ? `panel_${String(sample.panelIndex + 1).padStart(2, '0')}_s${sr + 1}`
            : `panel_${String(sample.panelIndex + 1).padStart(2, '0')}`;
      segments.push({
        name: label,
        plateName: label,
        widthMm: built.sectionWidthMm,
        heightMm: built.sectionHeightMm,
        parts: built.parts,
      });
    }
  }

  const keyCount =
    filament.orientation === 'face-down' && isConnectorEnabled(layout.connectorStyle)
      ? countKeysForSectionPlan(plan, processed.widthMm, processed.heightMm)
      : 0;

  const { blob, plateCount } = await buildMultiPlateProject3mf(
    segments,
    layout,
    filament,
    keyCount
  );
  const buffer = await blob.arrayBuffer();
  return {
    name: `panel_${String(sample.panelIndex + 1).padStart(2, '0')}`,
    plateCount,
    keyCount,
    buffer,
  };
}

export function runPanelSvgJob(
  sample: PanelSamplePayload,
  filament: FilamentConfig,
  tone: ToneConfig
): string {
  const processed = processPanelRgba(
    new Uint8ClampedArray(sample.rgbaBuffer),
    sample.cols,
    sample.rows,
    sample.exactCols,
    sample.exactRows,
    sample.widthMm,
    sample.heightMm,
    sample.yOffsetMm,
    sample.panelId,
    filament,
    tone,
    { forExport: true }
  );
  return buildLayeredSvgString(processed, filament);
}

// Worker message listener (only active when loaded in a DedicatedWorkerGlobalScope)
const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<ExportWorkerRequest>) => void) | null;
  postMessage: (msg: ExportWorkerResponse, transfer?: Transferable[]) => void;
};

if (typeof window === 'undefined' && typeof workerScope?.postMessage === 'function') {
  void initPanelsWasm();
  workerScope.onmessage = async (ev: MessageEvent<ExportWorkerRequest>) => {
    const req = ev.data;
    try {
      await initPanelsWasm();
      if (req.type === 'panel-multiplate-3mf') {
        const res = await runPanelMultiPlate3mfJob(
          req.sample,
          req.layout,
          req.filament,
          req.tone
        );
        workerScope.postMessage(
          {
            id: req.id,
            ok: true,
            type: 'panel-multiplate-3mf',
            name: res.name,
            plateCount: res.plateCount,
            keyCount: res.keyCount,
            buffer: res.buffer,
          },
          [res.buffer]
        );
      } else if (req.type === 'panel-svg') {
        const svg = runPanelSvgJob(req.sample, req.filament, req.tone);
        workerScope.postMessage({
          id: req.id,
          ok: true,
          type: 'panel-svg',
          svg,
        });
      }
    } catch (err) {
      workerScope.postMessage({
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };
}
