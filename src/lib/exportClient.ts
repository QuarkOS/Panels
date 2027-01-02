import type { ExportProgress, FilamentConfig, LayoutConfig, PanelConfig, ToneConfig } from '../types';
import {
  canUseOffscreenCanvasSampling,
  samplePanelImageData,
} from './imageProcessor';
import { downloadBlob } from './panelPlanning';
import type {
  ExportJobKind,
  ExportWorkerRequest as ProtocolWorkerRequest,
  ExportWorkerResponse as ProtocolWorkerResponse,
  TransferredPanelImageData,
  WorkerImageSourcePayload,
} from '../workers/exportProtocol';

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
      this.worker.onmessageerror = null;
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

      worker.onmessageerror = () => {
        if (jobId !== this.activeJobId) return;
        this.terminateWorker();
        params.onError('Export worker returned an unreadable message');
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

