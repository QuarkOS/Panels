import {
  DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM,
  type FilamentConfig,
  type LayoutConfig,
  type PanelConfig,
  type ToneConfig,
} from '../types';

const WORKSPACE_DB_NAME = 'panel_workspace_v1';
const LEGACY_WORKSPACE_DB_NAME = 'panelforge_workspace_v1';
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
  const isCanvas =
    typeof HTMLCanvasElement !== 'undefined' && source instanceof HTMLCanvasElement;
  const srcW = isCanvas
    ? source.width
    : (source as HTMLImageElement).naturalWidth || source.width;
  const srcH = isCanvas
    ? source.height
    : (source as HTMLImageElement).naturalHeight || source.height;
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

  const guardedPromise = promise.then((blob) => {
    if (blob === null && sourceBlobCache.get(source) === guardedPromise) {
      sourceBlobCache.delete(source);
    }
    return blob;
  });

  sourceBlobCache.set(source, guardedPromise);
  return guardedPromise;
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

function openWorkspaceDb(dbName: string = WORKSPACE_DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const idb = getIndexedDB();
    if (!idb) {
      reject(new Error('IndexedDB is not available in this browser context.'));
      return;
    }

    let req: IDBOpenDBRequest;
    try {
      req = idb.open(dbName, WORKSPACE_DB_VERSION);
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidPersistedPanel(value: unknown): value is PanelConfig {
  if (!isPlainObject(value)) return false;
  if (typeof value.id !== 'number' || !Number.isFinite(value.id)) return false;
  if (typeof value.yOffsetMm !== 'number' || !Number.isFinite(value.yOffsetMm)) return false;
  if (
    value.heightMmOverride !== null &&
    value.heightMmOverride !== undefined &&
    (typeof value.heightMmOverride !== 'number' || !Number.isFinite(value.heightMmOverride))
  ) {
    return false;
  }
  if (value.cropBox !== null && value.cropBox !== undefined) {
    if (!isPlainObject(value.cropBox)) return false;
    const { x, y, w, h } = value.cropBox;
    if (
      typeof x !== 'number' ||
      !Number.isFinite(x) ||
      typeof y !== 'number' ||
      !Number.isFinite(y) ||
      typeof w !== 'number' ||
      !Number.isFinite(w) ||
      typeof h !== 'number' ||
      !Number.isFinite(h)
    ) {
      return false;
    }
  }
  return true;
}

export function normalizePersistedDraft(raw: unknown): PersistedWorkspaceDraft | null {
  if (!isPlainObject(raw)) return null;
  const obj = raw as Partial<PersistedWorkspaceDraft>;
  if (
    !isPlainObject(obj.layout) ||
    !Array.isArray(obj.panels) ||
    obj.panels.length === 0 ||
    !obj.panels.every(isValidPersistedPanel) ||
    !isPlainObject(obj.filament) ||
    !isPlainObject(obj.tone)
  ) {
    return null;
  }

  const rawLayout = obj.layout as LayoutConfig;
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
    connectorElephantFootMm:
      rawLayout.connectorElephantFootMm ?? DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM,
    seamContentAware: rawLayout.seamContentAware ?? true,
    seamSearchWindowMm: rawLayout.seamSearchWindowMm ?? 10,
    seamShiplap: rawLayout.seamShiplap ?? true,
    seamDarkEdgeEnabled: rawLayout.seamDarkEdgeEnabled ?? true,
    seamDarkEdgeWidthMm: rawLayout.seamDarkEdgeWidthMm ?? 0.45,
    seamDarkEdgeThreshold: rawLayout.seamDarkEdgeThreshold ?? 0.35,
  };

  const rawFilament = obj.filament as FilamentConfig;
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

async function legacyWorkspaceDbMayExist(idb: IDBFactory): Promise<boolean> {
  if (typeof idb.databases !== 'function') return true;
  try {
    const dbs = await idb.databases();
    if (!Array.isArray(dbs)) return true;
    return dbs.some((info) => info.name === LEGACY_WORKSPACE_DB_NAME);
  } catch {
    return true;
  }
}

async function readDraftFromDb(dbName: string): Promise<PersistedWorkspaceDraft | null> {
  let db: IDBDatabase | null = null;
  try {
    db = await openWorkspaceDb(dbName);
    const record = await new Promise<unknown>((resolve, reject) => {
      const tx = db!.transaction(WORKSPACE_STORE_NAME, 'readonly');
      const store = tx.objectStore(WORKSPACE_STORE_NAME);
      const req = store.get(ACTIVE_DRAFT_KEY);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error ?? new Error('Failed to read workspace draft.'));
      tx.onabort = () => reject(tx.error ?? new Error('Workspace draft read aborted.'));
    });
    return normalizePersistedDraft(record);
  } finally {
    db?.close();
  }
}

async function writeDraftToDb(dbName: string, draft: PersistedWorkspaceDraft): Promise<void> {
  let db: IDBDatabase | null = null;
  try {
    db = await openWorkspaceDb(dbName);
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(WORKSPACE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(WORKSPACE_STORE_NAME);
      const req = store.put(draft, ACTIVE_DRAFT_KEY);
      req.onerror = () => reject(req.error ?? new Error('Failed to write workspace draft.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Workspace draft transaction failed.'));
      tx.onabort = () => reject(tx.error ?? new Error('Workspace draft write aborted.'));
    });
  } finally {
    db?.close();
  }
}

async function deleteDraftFromDb(dbName: string): Promise<void> {
  let db: IDBDatabase | null = null;
  try {
    db = await openWorkspaceDb(dbName);
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(WORKSPACE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(WORKSPACE_STORE_NAME);
      const req = store.delete(ACTIVE_DRAFT_KEY);
      req.onerror = () => reject(req.error ?? new Error('Failed to clear workspace draft.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Workspace draft clear failed.'));
      tx.onabort = () => reject(tx.error ?? new Error('Workspace draft clear aborted.'));
    });
  } finally {
    db?.close();
  }
}

export async function loadWorkspaceDraft(): Promise<StorageResult<PersistedWorkspaceDraft | null>> {
  try {
    const current = await readDraftFromDb(WORKSPACE_DB_NAME);
    if (current) {
      return { ok: true, data: current };
    }

    const idb = getIndexedDB();
    if (idb && (await legacyWorkspaceDbMayExist(idb))) {
      try {
        const legacy = await readDraftFromDb(LEGACY_WORKSPACE_DB_NAME);
        if (legacy) {
          try {
            await writeDraftToDb(WORKSPACE_DB_NAME, legacy);
            await deleteDraftFromDb(LEGACY_WORKSPACE_DB_NAME);
          } catch {
            // Keep legacy draft intact if migration write fails
          }
          return { ok: true, data: legacy };
        }
      } catch {
        // Ignore legacy DB read errors when primary DB succeeded cleanly
      }
    }

    return { ok: true, data: null };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'IndexedDB storage is unavailable.',
    };
  }
}

export async function saveWorkspaceDraft(
  draft: PersistedWorkspaceDraft
): Promise<StorageResult<void>> {
  try {
    await writeDraftToDb(WORKSPACE_DB_NAME, draft);
    return { ok: true, data: undefined };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not save workspace to IndexedDB.',
    };
  }
}

export async function clearWorkspaceDraft(): Promise<StorageResult<void>> {
  try {
    await deleteDraftFromDb(WORKSPACE_DB_NAME);
    const idb = getIndexedDB();
    if (idb && (await legacyWorkspaceDbMayExist(idb))) {
      try {
        await deleteDraftFromDb(LEGACY_WORKSPACE_DB_NAME);
      } catch {
        // Ignore legacy cleanup errors
      }
    }
    return { ok: true, data: undefined };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not clear workspace in IndexedDB.',
    };
  }
}
