import type { ExportProgress, FilamentConfig, LayoutConfig, PanelConfig, ToneConfig } from '../types';

export type ExportJobKind =
  | 'multi-plate-3mf'
  | 'all-zip'
  | 'selected-panel'
  | 'connector-coupon'
  | 'selected-svg';

export interface TransferredPanelImageData {
  panelId: number;
  width: number;
  height: number;
  buffer: ArrayBuffer;
}

export type WorkerImageSourcePayload =
  | { kind: 'bitmap'; bitmap: ImageBitmap }
  | { kind: 'imageData'; panels: TransferredPanelImageData[] }
  | { kind: 'none' };

export interface ExportWorkerRequest {
  jobId: number;
  kind: ExportJobKind;
  panels: PanelConfig[];
  layout: LayoutConfig;
  filament: FilamentConfig;
  tone: ToneConfig;
  selectedPanelIndex?: number;
  source: WorkerImageSourcePayload;
}

export type ExportWorkerResponse =
  | {
      jobId: number;
      type: 'progress';
      progress: ExportProgress;
    }
  | {
      jobId: number;
      type: 'complete';
      buffer: ArrayBuffer;
      mimeType: string;
      filename: string;
      message: string;
    }
  | {
      jobId: number;
      type: 'error';
      message: string;
    };
