import type { ExportObjectGroup, ExportProgress, ProcessedPanel } from '../types';
import { getTotalDetailLayers } from '../lib/calibration';
import { processPanel, processPanelFromImageData } from '../lib/imageProcessor';
import {
  assembleFastZipBytes,
  prepareFastZipEntry,
  type PreparedFastZipEntry,
} from '../lib/fastZip';
import {
  buildAllPanelsZipMetadata,
  buildAllZipConnectorEntry,
  buildConnectorTestCoupon3mf,
  buildMultiPlateProject3mfBytes,
  buildPanelMultiMaterialParts,
  buildPrintInstructions,
  computeContentAwareSeamCuts,
  computePanelSections,
  generateMultiMaterial3mfBytes,
  isConnectorEnabled,
} from '../lib/mesh3mf';
import { buildLayeredSvgString } from '../lib/vectorize';
import { initPanelsWasm } from '../lib/wasm/panelsWasm';
import type { ExportWorkerRequest, ExportWorkerResponse } from './exportProtocol';

export interface ExportJobResult {
  buffer: ArrayBuffer;
  mimeType: string;
  filename: string;
  message: string;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function buildImageDataFromTransfer(
  width: number,
  height: number,
  buffer: ArrayBuffer
): ImageData {
  const bytes = new Uint8ClampedArray(buffer);
  if (typeof ImageData !== 'undefined') {
    return new ImageData(bytes, width, height);
  }
  return {
    width,
    height,
    data: bytes,
    colorSpace: 'srgb',
  } as ImageData;
}

function processPanelForWorker(
  req: ExportWorkerRequest,
  panelIndex: number
): ProcessedPanel {
  const panel = req.panels[panelIndex] ?? req.panels[0];
  if (!panel) {
    throw new Error('Cannot export: project has no panels.');
  }
  if (req.source.kind === 'bitmap') {
    return processPanel(
      req.source.bitmap,
      panel,
      req.panels,
      req.layout,
      req.filament,
      req.tone,
      { forExport: true, preferOffscreen: true }
    );
  }
  if (req.source.kind === 'imageData') {
    const entry =
      req.source.panels.find((p) => p.panelId === panel.id) ?? req.source.panels[0];
    if (!entry) {
      throw new Error(`Missing sampled image data for panel ${panel.id}`);
    }
    const imageData = buildImageDataFromTransfer(entry.width, entry.height, entry.buffer);
    return processPanelFromImageData(
      imageData,
      panel,
      req.panels,
      req.layout,
      req.filament,
      req.tone,
      { forExport: true }
    );
  }
  throw new Error('Export job requires source image data');
}

function buildPanelProjectInWorker(
  req: ExportWorkerRequest,
  panelIndex: number,
  panelOrderIdx: number,
  totalPanels: number,
  emitProgress: (progress: ExportProgress) => void
) {
  const panelNum = panelIndex + 1;
  const panelStartPct = (panelOrderIdx / Math.max(1, totalPanels)) * 92;
  const panelSpanPct = 92 / Math.max(1, totalPanels);

  emitProgress({
    panelIndex: panelOrderIdx + 1,
    totalPanels,
    sectionIndex: 0,
    totalSections: 0,
    stage:
      totalPanels > 1
        ? `Sampling P${panelNum} (${panelOrderIdx + 1}/${totalPanels})...`
        : `Sampling P${panelNum}...`,
    percent: clampPercent(panelStartPct + panelSpanPct * 0.05),
  });

  const processed = processPanelForWorker(req, panelIndex);
  const plan = computePanelSections(
    processed.heightMm,
    req.layout.plateWidthMm,
    req.layout.plateHeightMm,
    processed.widthMm,
    req.layout.sectionsPerPanel
  );
  const totalSections = plan.segRows * plan.segCols;

  emitProgress({
    panelIndex: panelOrderIdx + 1,
    totalPanels,
    sectionIndex: 0,
    totalSections,
    stage:
      totalPanels > 1
        ? `Seam analysis · P${panelNum}/${totalPanels}`
        : `Seam analysis · P${panelNum}`,
    percent: clampPercent(panelStartPct + panelSpanPct * 0.14),
  });

  const seamCuts = computeContentAwareSeamCuts(processed, plan, {
    enabled: req.layout.seamContentAware ?? true,
    searchWindowMm: req.layout.seamSearchWindowMm ?? 10,
    maxStep: getTotalDetailLayers(req.filament),
    orientation: req.filament.orientation,
    plateWidthMm: req.layout.plateWidthMm,
    plateHeightMm: req.layout.plateHeightMm,
  });

  const segments: ExportObjectGroup[] = [];
  let sectionCursor = 0;
  let totalCarvedPockets = 0;

  for (let sr = 0; sr < plan.segRows; sr++) {
    for (let sc = 0; sc < plan.segCols; sc++) {
      sectionCursor += 1;
      const secFraction = 0.18 + ((sectionCursor - 1) / Math.max(1, totalSections)) * 0.62;
      emitProgress({
        panelIndex: panelOrderIdx + 1,
        totalPanels,
        sectionIndex: sectionCursor,
        totalSections,
        stage:
          totalSections > 1
            ? `Meshing P${panelNum}${totalPanels > 1 ? `/${totalPanels}` : ''} · S${sectionCursor}/${totalSections}`
            : `Meshing P${panelNum}${totalPanels > 1 ? `/${totalPanels}` : ''}`,
        percent: clampPercent(panelStartPct + panelSpanPct * secFraction),
      });

      const built = buildPanelMultiMaterialParts(processed, req.filament, {
        segCol: sc,
        segRow: sr,
        segCols: plan.segCols,
        segRows: plan.segRows,
        connectorStyle: req.layout.connectorStyle,
        connectorClearanceMm: req.layout.connectorClearanceMm,
        connectorDrawMm: req.layout.connectorDrawMm,
        connectorPocketDepthMm: req.layout.connectorPocketDepthMm,
        connectorProudMm: req.layout.connectorProudMm,
        connectorElephantFootMm: req.layout.connectorElephantFootMm,
        seamRowCuts: seamCuts.rowCuts,
        seamColCuts: seamCuts.colCuts,
        seamShiplap: req.layout.seamShiplap ?? true,
        seamDarkEdgeEnabled: req.layout.seamDarkEdgeEnabled ?? true,
        seamDarkEdgeWidthMm: req.layout.seamDarkEdgeWidthMm ?? 0.45,
        seamDarkEdgeThreshold: req.layout.seamDarkEdgeThreshold ?? 0.35,
      });
      totalCarvedPockets += built.pocketCount;
      const label =
        plan.segCols > 1
          ? `panel_${String(panelIndex + 1).padStart(2, '0')}_r${sr + 1}c${sc + 1}`
          : plan.segRows > 1
            ? `panel_${String(panelIndex + 1).padStart(2, '0')}_s${sr + 1}`
            : `panel_${String(panelIndex + 1).padStart(2, '0')}`;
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
    req.filament.orientation === 'face-down' && isConnectorEnabled(req.layout.connectorStyle)
      ? Math.floor(totalCarvedPockets / 2)
      : 0;

  return {
    name: `panel_${String(panelIndex + 1).padStart(2, '0')}`,
    segments,
    keyCount,
    plan,
  };
}

async function packageSinglePanelMultiPlate3mf(
  proj: ReturnType<typeof buildPanelProjectInWorker>,
  req: ExportWorkerRequest,
  stage: string,
  formatMessage: (plateCount: number) => string,
  emitProgress: (progress: ExportProgress) => void
): Promise<ExportJobResult> {
  emitProgress({
    panelIndex: 1,
    totalPanels: 1,
    sectionIndex: proj.segments.length,
    totalSections: proj.segments.length,
    stage,
    percent: 92,
  });
  const { bytes, plateCount } = await buildMultiPlateProject3mfBytes(
    proj.segments,
    req.layout,
    req.filament,
    proj.keyCount
  );
  return {
    buffer: bytes.buffer,
    mimeType: 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml',
    filename: `${proj.name}_${plateCount}plates.3mf`,
    message: formatMessage(plateCount),
  };
}

export async function runExportJob(
  req: ExportWorkerRequest,
  emitProgress: (progress: ExportProgress) => void
): Promise<ExportJobResult> {
  await initPanelsWasm();
  try {
    if (req.kind === 'connector-coupon') {
      emitProgress({
        panelIndex: 0,
        totalPanels: 0,
        sectionIndex: 1,
        totalSections: 1,
        stage: 'Building connector test coupon...',
        percent: 30,
      });
      const { blob, filename, plateCount } = await buildConnectorTestCoupon3mf(
        req.layout,
        req.filament
      );
      emitProgress({
        panelIndex: 0,
        totalPanels: 0,
        sectionIndex: 1,
        totalSections: 1,
        stage: 'Packaging coupon .3MF...',
        percent: 95,
      });
      const buffer = await blob.arrayBuffer();
      return {
        buffer,
        mimeType: blob.type || 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml',
        filename,
        message: `Exported ${filename} (${plateCount} plate${plateCount === 1 ? '' : 's'})`,
      };
    }

    if (!Array.isArray(req.panels) || req.panels.length === 0) {
      throw new Error('Cannot export: project has no panels.');
    }

    if (req.kind === 'selected-svg') {
      const idx = Math.max(0, Math.min(req.panels.length - 1, req.selectedPanelIndex ?? 0));
      emitProgress({
        panelIndex: 1,
        totalPanels: 1,
        sectionIndex: 1,
        totalSections: 1,
        stage: `Sampling P${idx + 1}...`,
        percent: 20,
      });
      const processed = processPanelForWorker(req, idx);
      emitProgress({
        panelIndex: 1,
        totalPanels: 1,
        sectionIndex: 1,
        totalSections: 1,
        stage: `Vectorizing contours · P${idx + 1}`,
        percent: 60,
      });
      const svg = buildLayeredSvgString(processed, req.filament);
      const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
      emitProgress({
        panelIndex: 1,
        totalPanels: 1,
        sectionIndex: 1,
        totalSections: 1,
        stage: `Packaging P${idx + 1}.svg...`,
        percent: 95,
      });
      const buffer = await blob.arrayBuffer();
      return {
        buffer,
        mimeType: 'image/svg+xml;charset=utf-8',
        filename: `panel_${String(idx + 1).padStart(2, '0')}.svg`,
        message: `Downloaded P${idx + 1}.svg (smoothed vectors)`,
      };
    }

    if (req.kind === 'selected-panel') {
      const idx = Math.max(0, Math.min(req.panels.length - 1, req.selectedPanelIndex ?? 0));
      const proj = buildPanelProjectInWorker(req, idx, 0, 1, emitProgress);
      return packageSinglePanelMultiPlate3mf(
        proj,
        req,
        `Packaging P${idx + 1}.3mf...`,
        (plateCount) => `Downloaded P${idx + 1}.3mf (${plateCount} plates)`,
        emitProgress
      );
    }

    if (req.kind === 'all-zip') {
      const totalPanels = req.panels.length;
      const panelSpanPct = 92 / Math.max(1, totalPanels);
      const prepared: PreparedFastZipEntry[] = [];
      let totalFiles = 0;
      let totalKeys = 0;
      for (let i = 0; i < totalPanels; i++) {
        const proj = buildPanelProjectInWorker(req, i, i, totalPanels, emitProgress);
        const panelStartPct = (i / Math.max(1, totalPanels)) * 92;
        emitProgress({
          panelIndex: i + 1,
          totalPanels,
          sectionIndex: proj.segments.length,
          totalSections: proj.segments.length,
          stage:
            totalPanels > 1
              ? `Packaging P${i + 1}/${totalPanels} .3MF...`
              : `Packaging P${i + 1} .3MF...`,
          percent: clampPercent(panelStartPct + panelSpanPct * 0.9),
        });
        const segMetadata = buildAllPanelsZipMetadata(req.layout, req.filament, proj.keyCount > 0);
        for (const seg of proj.segments) {
          const segBytes = await generateMultiMaterial3mfBytes([seg], {
            ...segMetadata,
            title: seg.name,
          });
          prepared.push(
            await prepareFastZipEntry({
              name: `${seg.name}.3mf`,
              data: segBytes,
              compress: false,
            })
          );
          totalFiles += 1;
        }
        totalKeys += proj.keyCount;
        // Release raw MeshData typed arrays immediately after compressing this panel's .3MF entries
        proj.segments.length = 0;
      }

      emitProgress({
        panelIndex: totalPanels,
        totalPanels,
        sectionIndex: 0,
        totalSections: 0,
        stage: `Assembling ${totalFiles} .3MF files into .zip...`,
        percent: 96,
      });
      const finalMetadata = buildAllPanelsZipMetadata(req.layout, req.filament, totalKeys > 0);
      const connectorEntry = await buildAllZipConnectorEntry(
        req.layout,
        req.filament,
        totalKeys,
        finalMetadata
      );
      if (connectorEntry) {
        prepared.push(await prepareFastZipEntry(connectorEntry));
      }
      prepared.push(
        await prepareFastZipEntry({
          name: 'PRINT_INSTRUCTIONS.txt',
          data: buildPrintInstructions(req.panels, req.layout, req.filament, totalKeys),
          compress: true,
        })
      );
      const zipBytes = await assembleFastZipBytes(prepared);
      return {
        buffer: zipBytes.buffer,
        mimeType: 'application/zip',
        filename: `panel_${req.panels.length}_panels_${req.filament.orientation}.zip`,
        message: `Exported ${totalFiles} file${totalFiles === 1 ? '' : 's'}${
          totalKeys > 0 ? ` + ${totalKeys} keys` : ''
        }`,
      };
    }

    // Default: 'multi-plate-3mf'
    const totalPanels = req.panels.length;
    if (totalPanels === 1) {
      const proj = buildPanelProjectInWorker(req, 0, 0, 1, emitProgress);
      return packageSinglePanelMultiPlate3mf(
        proj,
        req,
        'Packaging multi-plate .3MF...',
        (plateCount) => `Exported ${proj.name}.3mf (${plateCount} plates)`,
        emitProgress
      );
    }

    const panelSpanPct = 92 / Math.max(1, totalPanels);
    const prepared: PreparedFastZipEntry[] = [];
    let totalKeys = 0;
    // Bounded 1-panel pipeline: overlap panel i's background DEFLATE threads with panel i+1's meshing
    let pendingPanelPkg: Promise<PreparedFastZipEntry> | null = null;
    for (let i = 0; i < totalPanels; i++) {
      const proj = buildPanelProjectInWorker(req, i, i, totalPanels, emitProgress);
      const panelStartPct = (i / Math.max(1, totalPanels)) * 92;
      emitProgress({
        panelIndex: i + 1,
        totalPanels,
        sectionIndex: proj.segments.length,
        totalSections: proj.segments.length,
        stage: `Packaging P${i + 1}/${totalPanels} multi-plate .3MF...`,
        percent: clampPercent(panelStartPct + panelSpanPct * 0.9),
      });
      if (pendingPanelPkg) {
        prepared.push(await pendingPanelPkg);
      }
      const pkgPromise = buildMultiPlateProject3mfBytes(
        proj.segments,
        req.layout,
        req.filament,
        proj.keyCount
      );
      // XML serialization & background deflate dispatch already ran synchronously inside
      // buildMultiPlateProject3mfBytes; release raw MeshData typed arrays immediately.
      proj.segments.length = 0;
      const entryName = `${proj.name}.3mf`;
      pendingPanelPkg = pkgPromise.then(({ bytes }) =>
        prepareFastZipEntry({
          name: entryName,
          data: bytes,
          compress: false, // Already DEFLATE-compressed .3mf
        })
      );
      totalKeys += proj.keyCount;
    }
    if (pendingPanelPkg) {
      prepared.push(await pendingPanelPkg);
    }

    emitProgress({
      panelIndex: totalPanels,
      totalPanels,
      sectionIndex: 0,
      totalSections: 0,
      stage: `Assembling ${totalPanels} multi-plate .3MF files...`,
      percent: 96,
    });
    prepared.push(
      await prepareFastZipEntry({
        name: 'PRINT_INSTRUCTIONS.txt',
        data: buildPrintInstructions(req.panels, req.layout, req.filament, totalKeys),
        compress: true,
      })
    );
    const zipBytes = await assembleFastZipBytes(prepared);
    return {
      buffer: zipBytes.buffer,
      mimeType: 'application/zip',
      filename: `panel_${totalPanels}_characters.zip`,
      message: `Exported ${totalPanels}× multi-plate .3MF files (.zip)`,
    };
  } finally {
    if (req.source.kind === 'bitmap') {
      try {
        req.source.bitmap.close();
      } catch {
        // Ignore if already closed
      }
    }
  }
}

interface DedicatedWorkerLike {
  onmessage: ((ev: MessageEvent<ExportWorkerRequest>) => void) | null;
  postMessage: (message: ExportWorkerResponse, transfer?: Transferable[]) => void;
}

const isWorkerRuntime =
  typeof self !== 'undefined' &&
  typeof (self as unknown as { document?: unknown }).document === 'undefined' &&
  typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function';

if (isWorkerRuntime) {
  void initPanelsWasm();
  const workerSelf = self as unknown as DedicatedWorkerLike;
  workerSelf.onmessage = async (event: MessageEvent<ExportWorkerRequest>) => {
    const req = event.data;
    try {
      const result = await runExportJob(req, (progress) => {
        workerSelf.postMessage({
          jobId: req.jobId,
          type: 'progress',
          progress,
        });
      });
      workerSelf.postMessage(
        {
          jobId: req.jobId,
          type: 'complete',
          buffer: result.buffer,
          mimeType: result.mimeType,
          filename: result.filename,
          message: result.message,
        },
        [result.buffer]
      );
    } catch (err) {
      workerSelf.postMessage({
        jobId: req.jobId,
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };
}
