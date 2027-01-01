import type { FilamentConfig, LayoutConfig, PanelConfig, ToneConfig } from '../types';

const WORKSPACE_DB_NAME = 'panelforge_workspace_v1';
const WORKSPACE_DB_VERSION = 1;
const WORKSPACE_STORE_NAME = 'drafts';
const ACTIVE_DRAFT_KEY = 'active';

export interface PersistedWorkspaceDraft {
  version: 1;
  savedAt: number;
  layout: LayoutConfig;
  panels: PanelConfig[];
  filament: FilamentConfig;
  tone: ToneConfig;
  usingSampleArt: boolean;
  artworkBlob: Blob | null;
}

export type StorageResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

const sourceBlobCache = new WeakMap<HTMLCanvasElement | HTMLImageElement, Promise<Blob | null>>();

export function cacheSourceBlob(
  source: HTMLCanvasElement | HTMLImageElement,
  blob: Blob
): void {
  sourceBlobCache.set(source, Promise.resolve(blob));
}

export function renderSourceToScaledCanvas(
  source: HTMLCanvasElement | HTMLImageElement,
  maxDim = 2400
): HTMLCanvasElement | null {
  const srcW =
    source instanceof HTMLCanvasElement
      ? source.width
      : source.naturalWidth || source.width;
  const srcH =
    source instanceof HTMLCanvasElement
      ? source.height
      : source.naturalHeight || source.height;
  if (srcW <= 0 || srcH <= 0) return null;

  const scale = Math.min(1, maxDim / Math.max(1, Math.max(srcW, srcH)));
  const outW = Math.max(1, Math.round(srcW * scale));
  const outH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, outW, outH);
  return canvas;
}

export function sourceToBlob(
  source: HTMLCanvasElement | HTMLImageElement,
  maxDim = 2400
): Promise<Blob | null> {
  const cached = sourceBlobCache.get(source);
  if (cached) return cached;

  const promise = new Promise<Blob | null>((resolve) => {
    try {
      const canvas = renderSourceToScaledCanvas(source, maxDim);
      if (!canvas) {
        resolve(null);
        return;
      }

      canvas.toBlob(
        (webpBlob) => {
          if (webpBlob && webpBlob.size > 0) {
            resolve(webpBlob);
            return;
          }
          canvas.toBlob(
            (pngBlob) => {
              resolve(pngBlob && pngBlob.size > 0 ? pngBlob : null);
            },
            'image/png'
          );
        },
        'image/webp',
        0.92
      );
    } catch {
      resolve(null);
    }
  });

  sourceBlobCache.set(source, promise);
  return promise;
}

export function blobToImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      cacheSourceBlob(img, blob);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode autosaved artwork blob.'));
    };
    img.src = url;
  });
}

function getIndexedDB(): IDBFactory | null {
  try {
    if (typeof indexedDB === 'undefined' || !indexedDB) return null;
    return indexedDB;
  } catch {
    return null;
  }
}

function openWorkspaceDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const idb = getIndexedDB();
    if (!idb) {
      reject(new Error('IndexedDB is not available in this browser context.'));
      return;
    }

    let req: IDBOpenDBRequest;
    try {
      req = idb.open(WORKSPACE_DB_NAME, WORKSPACE_DB_VERSION);
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Failed to open IndexedDB.'));
      return;
    }

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(WORKSPACE_STORE_NAME)) {
        db.createObjectStore(WORKSPACE_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error('Failed to open IndexedDB workspace store.'));
    req.onblocked = () =>
      reject(new Error('IndexedDB workspace store is blocked.'));
  });
}

export function normalizePersistedDraft(raw: unknown): PersistedWorkspaceDraft | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<PersistedWorkspaceDraft>;
  if (
    !obj.layout ||
    !Array.isArray(obj.panels) ||
    obj.panels.length === 0 ||
    !obj.filament ||
    !obj.tone
  ) {
    return null;
  }

  const rawLayout = obj.layout;
  const pocketDepthMm = rawLayout.connectorPocketDepthMm ?? 2.2;
  const proudMm = rawLayout.connectorProudMm ?? 0.6;
  const rawStyle = rawLayout.connectorStyle;
  const connectorStyle =
    rawStyle === 'tab-hook' ||
    rawStyle === 'tab-dovetail' ||
    rawStyle === 'back-keys' ||
    rawStyle === 'none'
      ? rawStyle
      : 'tab-hook';

  const layout: LayoutConfig = {
    ...rawLayout,
    connectorStyle,
    connectorDrawMm: rawLayout.connectorDrawMm ?? 0.15,
    connectorPocketDepthMm: pocketDepthMm,
    connectorProudMm: proudMm,
    connectorRibHeightMm: rawLayout.connectorRibHeightMm ?? pocketDepthMm + proudMm,
    connectorElephantFootMm: rawLayout.connectorElephantFootMm ?? 0.15,
    seamContentAware: rawLayout.seamContentAware ?? true,
    seamSearchWindowMm: rawLayout.seamSearchWindowMm ?? 10,
    seamShiplap: rawLayout.seamShiplap ?? true,
    seamDarkEdgeEnabled: rawLayout.seamDarkEdgeEnabled ?? true,
    seamDarkEdgeWidthMm: rawLayout.seamDarkEdgeWidthMm ?? 0.45,
    seamDarkEdgeThreshold: rawLayout.seamDarkEdgeThreshold ?? 0.35,
  };

  const rawFilament = obj.filament;
  const filament: FilamentConfig = {
    ...rawFilament,
    initialLayerHeightMm: rawFilament.initialLayerHeightMm ?? rawFilament.layerHeightMm ?? 0.08,
    variableLayerHeights: rawFilament.variableLayerHeights ?? false,
    earlyLayerHeightMm: rawFilament.earlyLayerHeightMm ?? 0.06,
    backingLayerHeightMm: rawFilament.backingLayerHeightMm ?? 0.2,
    measuredGraySteps: rawFilament.measuredGraySteps ?? [],
    measuredGrayOnBlackSteps: rawFilament.measuredGrayOnBlackSteps ?? [],
    calibratedRamps: rawFilament.calibratedRamps,
    activeRamps: rawFilament.activeRamps,
  };

  const artworkBlob =
    typeof Blob !== 'undefined' && obj.artworkBlob instanceof Blob
      ? obj.artworkBlob
      : null;

  return {
    version: 1,
    savedAt: typeof obj.savedAt === 'number' ? obj.savedAt : Date.now(),
    layout,
    panels: obj.panels,
    filament,
    tone: obj.tone,
    usingSampleArt: Boolean(obj.usingSampleArt) || artworkBlob === null,
    artworkBlob,
  };
}

export async function loadWorkspaceDraft(): Promise<StorageResult<PersistedWorkspaceDraft | null>> {
  let db: IDBDatabase | null = null;
  try {
    db = await openWorkspaceDb();
    const record = await new Promise<unknown>((resolve, reject) => {
      const tx = db!.transaction(WORKSPACE_STORE_NAME, 'readonly');
      const store = tx.objectStore(WORKSPACE_STORE_NAME);
      const req = store.get(ACTIVE_DRAFT_KEY);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error ?? new Error('Failed to read workspace draft.'));
      tx.onabort = () => reject(tx.error ?? new Error('Workspace draft read aborted.'));
    });
    return { ok: true, data: normalizePersistedDraft(record) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'IndexedDB storage is unavailable.',
    };
  } finally {
    db?.close();
  }
}

export async function saveWorkspaceDraft(
  draft: PersistedWorkspaceDraft
): Promise<StorageResult<void>> {
  let db: IDBDatabase | null = null;
  try {
    db = await openWorkspaceDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(WORKSPACE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(WORKSPACE_STORE_NAME);
      const req = store.put(draft, ACTIVE_DRAFT_KEY);
      req.onerror = () => reject(req.error ?? new Error('Failed to write workspace draft.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Workspace draft transaction failed.'));
      tx.onabort = () => reject(tx.error ?? new Error('Workspace draft write aborted.'));
    });
    return { ok: true, data: undefined };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not save workspace to IndexedDB.',
    };
  } finally {
    db?.close();
  }
}

export async function clearWorkspaceDraft(): Promise<StorageResult<void>> {
  let db: IDBDatabase | null = null;
  try {
    db = await openWorkspaceDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(WORKSPACE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(WORKSPACE_STORE_NAME);
      const req = store.delete(ACTIVE_DRAFT_KEY);
      req.onerror = () => reject(req.error ?? new Error('Failed to clear workspace draft.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Workspace draft clear failed.'));
      tx.onabort = () => reject(tx.error ?? new Error('Workspace draft clear aborted.'));
    });
    return { ok: true, data: undefined };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not clear workspace in IndexedDB.',
    };
  } finally {
    db?.close();
  }
}
