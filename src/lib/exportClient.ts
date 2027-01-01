import type {
  FilamentConfig,
  LayoutConfig,
  PanelConfig,
  ToneConfig,
} from '../types';
import { samplePanelSourceRgba } from './imageProcessor';
import { buildFastZipBlob, type FastZipEntry } from './fastZip';
import type {
  ExportWorkerRequest,
  ExportWorkerResponse,
  PanelSamplePayload,
} from './exportWorker';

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
  request: ExportWorkerRequest,
  transfer: Transferable[]
): Promise<ExportWorkerResponse> {
  return new Promise((resolve, reject) => {
    const onMessage = (ev: MessageEvent<ExportWorkerResponse>) => {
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
