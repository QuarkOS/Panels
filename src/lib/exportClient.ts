import type { ExportProgress, FilamentConfig, LayoutConfig, PanelConfig, ToneConfig } from '../types';
import {
  canUseOffscreenCanvasSampling,
  samplePanelImageData,
  samplePanelSourceRgba,
} from './imageProcessor';
import { downloadBlob } from './panelPlanning';
import { buildFastZipBlob, type FastZipEntry } from './fastZip';
import type {
  ExportJobKind,
  ExportWorkerRequest as ProtocolWorkerRequest,
  ExportWorkerResponse as ProtocolWorkerResponse,
  TransferredPanelImageData,
  WorkerImageSourcePayload,
} from '../workers/exportProtocol';
import type {
  ExportWorkerRequest as PoolWorkerRequest,
  ExportWorkerResponse as PoolWorkerResponse,
  PanelSamplePayload,
} from './exportWorker';

export interface StartExportParams {
  kind: ExportJobKind;
  sourceCanvas: HTMLCanvasElement | HTMLImageElement;
  panels: PanelConfig[];
  layout: LayoutConfig;
  filament: FilamentConfig;
  tone: ToneConfig;
  selectedPanelIndex?: number;
  onProgress: (progress: ExportProgress) => void;
  onComplete: (message: string) => void;
  onError: (message: string) => void;
}

export class ExportWorkerClient {
  private worker: Worker | null = null;
  private activeJobId = 0;

  cancel(): void {
    this.activeJobId += 1;
    this.terminateWorker();
  }

  dispose(): void {
    this.cancel();
  }

  private terminateWorker(): void {
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
      this.worker = null;
    }
  }

  async startExport(params: StartExportParams): Promise<void> {
    // Terminate any previous worker and start a fresh job
    this.terminateWorker();
    const jobId = ++this.activeJobId;

    const totalPanels =
      params.kind === 'connector-coupon'
        ? 0
        : params.kind === 'selected-panel' || params.kind === 'selected-svg'
          ? 1
          : params.panels.length;

    params.onProgress({
      panelIndex: totalPanels > 0 ? 1 : 0,
      totalPanels,
      sectionIndex: 0,
      totalSections: 0,
      stage:
        params.kind === 'connector-coupon'
          ? 'Preparing connector coupon...'
          : 'Preparing artwork for worker...',
      percent: 1,
    });

    let sourcePayload: WorkerImageSourcePayload = { kind: 'none' };
    let transferables: Transferable[] = [];
    let bitmapToReleaseOnAbort: ImageBitmap | null = null;

    try {
      if (params.kind !== 'connector-coupon') {
        const needsBlur = params.tone.smoothing > 0;
        let usedBitmap = false;

        if (canUseOffscreenCanvasSampling(needsBlur)) {
          try {
            const bitmap = await createImageBitmap(params.sourceCanvas);
            if (this.activeJobId !== jobId) {
              bitmap.close();
              return;
            }
            bitmapToReleaseOnAbort = bitmap;
            sourcePayload = { kind: 'bitmap', bitmap };
            transferables = [bitmap];
            usedBitmap = true;
          } catch {
            usedBitmap = false;
          }
        }

        if (!usedBitmap) {
          const targetIndices =
            params.kind === 'selected-panel' || params.kind === 'selected-svg'
              ? [Math.max(0, Math.min(params.panels.length - 1, params.selectedPanelIndex ?? 0))]
              : params.panels.map((_, i) => i);

          const sampledPanels: TransferredPanelImageData[] = [];
          const buffers: Transferable[] = [];

          for (const idx of targetIndices) {
            if (this.activeJobId !== jobId) return;
            const panel = params.panels[idx];
            const imgData = samplePanelImageData(
              params.sourceCanvas,
              panel,
              params.panels,
              params.layout,
              params.filament,
              params.tone,
              { forExport: true, preferOffscreen: false }
            );
            const buffer = imgData.data.buffer as ArrayBuffer;
            sampledPanels.push({
              panelId: panel.id,
              width: imgData.width,
              height: imgData.height,
              buffer,
            });
            buffers.push(buffer);
          }

          sourcePayload = { kind: 'imageData', panels: sampledPanels };
          transferables = buffers;
        }
      }

      if (this.activeJobId !== jobId) {
        if (bitmapToReleaseOnAbort) {
          bitmapToReleaseOnAbort.close();
        }
        return;
      }

      const worker = new Worker(new URL('../workers/exportWorker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker = worker;

      worker.onmessage = (event: MessageEvent<ProtocolWorkerResponse>) => {
        const msg = event.data;
        if (msg.jobId !== this.activeJobId) return;

        if (msg.type === 'progress') {
          params.onProgress(msg.progress);
          return;
        }

        // Job finished (complete or error): release worker reference
        this.terminateWorker();

        if (msg.type === 'complete') {
          const blob = new Blob([msg.buffer], { type: msg.mimeType });
          downloadBlob(blob, msg.filename);
          params.onComplete(msg.message);
        } else {
          params.onError(msg.message);
        }
      };

      worker.onerror = (err) => {
        if (jobId !== this.activeJobId) return;
        this.terminateWorker();
        params.onError(err.message || 'Export worker crashed');
      };

      const request: ProtocolWorkerRequest = {
        jobId,
        kind: params.kind,
        panels: params.panels,
        layout: params.layout,
        filament: params.filament,
        tone: params.tone,
        selectedPanelIndex: params.selectedPanelIndex,
        source: sourcePayload,
      };

      worker.postMessage(request, transferables);
      // Ownership of transferred bitmap now belongs to the worker
      bitmapToReleaseOnAbort = null;
    } catch (err) {
      if (bitmapToReleaseOnAbort) {
        try {
          bitmapToReleaseOnAbort.close();
        } catch {
          // Ignore
        }
      }
      if (this.activeJobId !== jobId) return;
      this.terminateWorker();
      params.onError(err instanceof Error ? err.message : String(err));
    }
  }
}

function canUseWorkers(): boolean {
  return typeof Worker !== 'undefined';
}

function createExportWorker(): Worker {
  return new Worker(new URL('./exportWorker.ts', import.meta.url), {
    type: 'module',
  });
}

function samplePanelForExport(
  source: HTMLImageElement | HTMLCanvasElement,
  panelIndex: number,
  panels: PanelConfig[],
  layout: LayoutConfig,
  filament: FilamentConfig,
  tone: ToneConfig
): PanelSamplePayload {
  const panel = panels[panelIndex];
  const sampled = samplePanelSourceRgba(source, panel, panels, layout, filament, tone, {
    forExport: true,
  });
  // Ensure we own a standalone ArrayBuffer for zero-copy transfer to the worker.
  const data = sampled.sourceData.data;
  const rgbaBuffer =
    data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
      ? data.buffer
      : data.slice().buffer;

  return {
    panelIndex,
    panelId: panel.id,
    rgbaBuffer,
    cols: sampled.cols,
    rows: sampled.rows,
    exactCols: sampled.exactCols,
    exactRows: sampled.exactRows,
    widthMm: sampled.widthMm,
    heightMm: sampled.heightMm,
    yOffsetMm: panel.yOffsetMm,
  };
}

function runWorkerRequest(
  worker: Worker,
  request: PoolWorkerRequest,
  transfer: Transferable[]
): Promise<PoolWorkerResponse> {
  return new Promise((resolve, reject) => {
    const onMessage = (ev: MessageEvent<PoolWorkerResponse>) => {
      if (ev.data.id !== request.id) return;
      cleanup();
      resolve(ev.data);
    };
    const onError = (err: ErrorEvent) => {
      cleanup();
      reject(new Error(err.message || 'Export worker failed'));
    };
    const cleanup = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.postMessage(request, transfer);
  });
}

export async function exportSinglePanelMultiPlate3mf(
  source: HTMLImageElement | HTMLCanvasElement,
  panelIndex: number,
  panels: PanelConfig[],
  layout: LayoutConfig,
  filament: FilamentConfig,
  tone: ToneConfig
): Promise<{ name: string; plateCount: number; keyCount: number; blob: Blob }> {
  const sample = samplePanelForExport(source, panelIndex, panels, layout, filament, tone);

  if (canUseWorkers()) {
    const worker = createExportWorker();
    try {
      const resp = await runWorkerRequest(
        worker,
        { id: 1, type: 'panel-multiplate-3mf', sample, layout, filament, tone },
        [sample.rgbaBuffer]
      );
      if (!resp.ok) throw new Error(resp.error);
      if (resp.type !== 'panel-multiplate-3mf') {
        throw new Error('Unexpected worker response type');
      }
      return {
        name: resp.name,
        plateCount: resp.plateCount,
        keyCount: resp.keyCount,
        blob: new Blob([resp.buffer], { type: 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml' }),
      };
    } finally {
      worker.terminate();
    }
  }

  const { runPanelMultiPlate3mfJob } = await import('./exportWorker');
  const res = await runPanelMultiPlate3mfJob(sample, layout, filament, tone);
  return {
    name: res.name,
    plateCount: res.plateCount,
    keyCount: res.keyCount,
    blob: new Blob([res.buffer], { type: 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml' }),
  };
}

export async function exportMultiPanelMultiPlateZip(
  source: HTMLImageElement | HTMLCanvasElement,
  panels: PanelConfig[],
  layout: LayoutConfig,
  filament: FilamentConfig,
  tone: ToneConfig,
  onProgress?: (completed: number, total: number) => void
): Promise<Blob> {
  const total = panels.length;
  const samples: PanelSamplePayload[] = [];
  for (let i = 0; i < total; i++) {
    samples.push(samplePanelForExport(source, i, panels, layout, filament, tone));
  }

  const results = new Array<{
    name: string;
    plateCount: number;
    keyCount: number;
    buffer: ArrayBuffer;
  }>(total);

  let completed = 0;

  if (canUseWorkers()) {
    const hw = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
    const poolSize = Math.max(1, Math.min(total, Math.min(4, hw)));
    const workers: Worker[] = [];
    for (let i = 0; i < poolSize; i++) {
      workers.push(createExportWorker());
    }

    let nextIndex = 0;
    try {
      await Promise.all(
        workers.map(async (worker, workerIdx) => {
          while (true) {
            const idx = nextIndex++;
            if (idx >= total) break;
            const sample = samples[idx];
            const resp = await runWorkerRequest(
              worker,
              {
                id: workerIdx * 10000 + idx + 1,
                type: 'panel-multiplate-3mf',
                sample,
                layout,
                filament,
                tone,
              },
              [sample.rgbaBuffer]
            );
            if (!resp.ok) throw new Error(resp.error);
            if (resp.type !== 'panel-multiplate-3mf') {
              throw new Error('Unexpected worker response type');
            }
            results[idx] = {
              name: resp.name,
              plateCount: resp.plateCount,
              keyCount: resp.keyCount,
              buffer: resp.buffer,
            };
            completed += 1;
            onProgress?.(completed, total);
          }
        })
      );
    } finally {
      for (const w of workers) w.terminate();
    }
  } else {
    const { runPanelMultiPlate3mfJob } = await import('./exportWorker');
    for (let i = 0; i < total; i++) {
      results[i] = await runPanelMultiPlate3mfJob(samples[i], layout, filament, tone);
      completed += 1;
      onProgress?.(completed, total);
    }
  }

  let totalKeys = 0;
  const entries: FastZipEntry[] = [];
  for (let i = 0; i < total; i++) {
    const r = results[i];
    totalKeys += r.keyCount;
    entries.push({
      name: `${r.name}.3mf`,
      data: new Uint8Array(r.buffer),
      compress: false, // Already DEFLATE-compressed .3mf archive
    });
  }

  const { buildPrintInstructions } = await import('./mesh3mf');
  entries.push({
    name: 'PRINT_INSTRUCTIONS.txt',
    data: buildPrintInstructions(panels, layout, filament, totalKeys),
    compress: true,
  });

  return buildFastZipBlob(entries);
}

export async function exportSinglePanelSvg(
  source: HTMLImageElement | HTMLCanvasElement,
  panelIndex: number,
  panels: PanelConfig[],
  layout: LayoutConfig,
  filament: FilamentConfig,
  tone: ToneConfig
): Promise<string> {
  const sample = samplePanelForExport(source, panelIndex, panels, layout, filament, tone);

  if (canUseWorkers()) {
    const worker = createExportWorker();
    try {
      const resp = await runWorkerRequest(
        worker,
        { id: 1, type: 'panel-svg', sample, filament, tone },
        [sample.rgbaBuffer]
      );
      if (!resp.ok) throw new Error(resp.error);
      if (resp.type !== 'panel-svg') {
        throw new Error('Unexpected worker response type');
      }
      return resp.svg;
    } finally {
      worker.terminate();
    }
  }

  const { runPanelSvgJob } = await import('./exportWorker');
  return runPanelSvgJob(sample, filament, tone);
}
