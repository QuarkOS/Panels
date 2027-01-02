import { afterEach, describe, expect, it } from 'vitest';
import type { FilamentConfig, LayoutConfig, PanelConfig, ToneConfig } from '../../types';
import {
  clearWorkspaceDraft,
  loadWorkspaceDraft,
  normalizePersistedDraft,
  saveWorkspaceDraft,
  type PersistedWorkspaceDraft,
} from '../workspaceStorage';

const SAMPLE_LAYOUT: LayoutConfig = {
  panelCount: 2,
  panelWidthMm: 80,
  panelHeightMm: 240,
  gapMm: 10,
  plateWidthMm: 256,
  plateHeightMm: 256,
  sectionsPerPanel: 0,
  connectorStyle: 'tab-hook',
  connectorClearanceMm: 0.1,
  mappingMode: 'boxes',
  imageScale: 1.2,
  imagePanX: 0.1,
  imagePanY: -0.05,
};

const SAMPLE_PANELS: PanelConfig[] = [
  { id: 1, yOffsetMm: 15, heightMmOverride: null, cropBox: { x: 0.1, y: 0.2, w: 0.3, h: 0.5 } },
  { id: 2, yOffsetMm: -20, heightMmOverride: null, cropBox: { x: 0.5, y: 0.2, w: 0.3, h: 0.5 } },
];

const SAMPLE_FILAMENT: FilamentConfig = {
  orientation: 'face-down',
  layerHeightMm: 0.08,
  initialLayerHeightMm: 0.08,
  variableLayerHeights: true,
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
  resolutionMm: 0.4,
  curveSmoothing: 2,
  dithering: 'none',
  profileName: 'Standard White PLA',
};

const SAMPLE_TONE: ToneConfig = {
  brightness: 12,
  contrast: 18,
  gamma: 1.0,
  blackCrush: 5,
  whiteClip: 2,
  smoothing: 0.5,
  invert: false,
};

function installMockIndexedDB(options?: { failPut?: Error; failOpen?: Error }) {
  const storeData = new Map<string, unknown>();

  const mockIDB = {
    open: () => {
      const req: Record<string, unknown> = {};
      queueMicrotask(() => {
        if (options?.failOpen) {
          req.error = options.failOpen;
          (req.onerror as (() => void) | undefined)?.();
          return;
        }
        const db = {
          objectStoreNames: {
            contains: () => true,
          },
          createObjectStore: () => ({}),
          close: () => {},
          transaction: (_name: string, _mode: string) => {
            const tx: Record<string, unknown> = {
              objectStore: () => ({
                get: (key: string) => {
                  const getReq: Record<string, unknown> = {};
                  queueMicrotask(() => {
                    getReq.result = storeData.get(key);
                    (getReq.onsuccess as (() => void) | undefined)?.();
                  });
                  return getReq;
                },
                put: (value: unknown, key: string) => {
                  const putReq: Record<string, unknown> = {};
                  queueMicrotask(() => {
                    if (options?.failPut) {
                      putReq.error = options.failPut;
                      (putReq.onerror as (() => void) | undefined)?.();
                      return;
                    }
                    storeData.set(key, value);
                    (tx.oncomplete as (() => void) | undefined)?.();
                  });
                  return putReq;
                },
                delete: (key: string) => {
                  const delReq: Record<string, unknown> = {};
                  queueMicrotask(() => {
                    storeData.delete(key);
                    (tx.oncomplete as (() => void) | undefined)?.();
                  });
                  return delReq;
                },
              }),
            };
            return tx;
          },
        };
        req.result = db;
        (req.onsuccess as (() => void) | undefined)?.();
      });
      return req;
    },
  };

  Object.defineProperty(globalThis, 'indexedDB', {
    value: mockIDB,
    configurable: true,
    writable: true,
  });

  return storeData;
}

describe('workspaceStorage', () => {
  const originalIDB = (globalThis as { indexedDB?: unknown }).indexedDB;

  afterEach(() => {
    Object.defineProperty(globalThis, 'indexedDB', {
      value: originalIDB,
      configurable: true,
      writable: true,
    });
  });

  it('returns unavailable cleanly when indexedDB is missing', async () => {
    Object.defineProperty(globalThis, 'indexedDB', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    const loadRes = await loadWorkspaceDraft();
    expect(loadRes.ok).toBe(false);

    const saveRes = await saveWorkspaceDraft({
      version: 1,
      savedAt: Date.now(),
      layout: SAMPLE_LAYOUT,
      panels: SAMPLE_PANELS,
      filament: SAMPLE_FILAMENT,
      tone: SAMPLE_TONE,
      usingSampleArt: true,
      artworkBlob: null,
    });
    expect(saveRes.ok).toBe(false);
  });

  it('round-trips a workspace draft with a binary artwork Blob through IndexedDB', async () => {
    installMockIndexedDB();

    const artworkBlob = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], {
      type: 'image/png',
    });

    const draft: PersistedWorkspaceDraft = {
      version: 1,
      savedAt: 1700000000000,
      layout: SAMPLE_LAYOUT,
      panels: SAMPLE_PANELS,
      filament: SAMPLE_FILAMENT,
      tone: SAMPLE_TONE,
      usingSampleArt: false,
      artworkBlob,
    };

    const saved = await saveWorkspaceDraft(draft);
    expect(saved.ok).toBe(true);

    const loaded = await loadWorkspaceDraft();
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.data).not.toBeNull();
      expect(loaded.data!.usingSampleArt).toBe(false);
      expect(loaded.data!.artworkBlob).toBeInstanceOf(Blob);
      expect(loaded.data!.artworkBlob!.size).toBe(8);
      expect(loaded.data!.panels[0].cropBox).toEqual(SAMPLE_PANELS[0].cropBox);
      expect(loaded.data!.tone.brightness).toBe(12);
    }

    const cleared = await clearWorkspaceDraft();
    expect(cleared.ok).toBe(true);

    const afterClear = await loadWorkspaceDraft();
    expect(afterClear.ok).toBe(true);
    if (afterClear.ok) {
      expect(afterClear.data).toBeNull();
    }
  });

  it('surfaces quota errors gracefully without throwing', async () => {
    installMockIndexedDB({ failPut: new Error('QuotaExceededError: Storage limit reached') });

    const res = await saveWorkspaceDraft({
      version: 1,
      savedAt: Date.now(),
      layout: SAMPLE_LAYOUT,
      panels: SAMPLE_PANELS,
      filament: SAMPLE_FILAMENT,
      tone: SAMPLE_TONE,
      usingSampleArt: true,
      artworkBlob: null,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('QuotaExceededError');
    }
  });

  it('normalizes partial legacy draft records safely', () => {
    expect(normalizePersistedDraft(null)).toBeNull();
    expect(normalizePersistedDraft({ panels: [] })).toBeNull();

    const normalized = normalizePersistedDraft({
      layout: { ...SAMPLE_LAYOUT, connectorStyle: 'unknown-style' },
      panels: SAMPLE_PANELS,
      filament: SAMPLE_FILAMENT,
      tone: SAMPLE_TONE,
      usingSampleArt: false,
      artworkBlob: null,
    });
    expect(normalized).not.toBeNull();
    expect(normalized!.layout.connectorStyle).toBe('tab-hook');
    // Missing artworkBlob falls back to usingSampleArt = true
    expect(normalized!.usingSampleArt).toBe(true);
  });

  it('migrates an existing draft from the legacy panelforge_workspace_v1 IndexedDB database', async () => {
    const dbs = new Map<string, Map<string, unknown>>();
    const getStore = (name: string) => {
      let s = dbs.get(name);
      if (!s) {
        s = new Map<string, unknown>();
        dbs.set(name, s);
      }
      return s;
    };

    const legacyDraft: PersistedWorkspaceDraft = {
      version: 1,
      savedAt: 1700000001000,
      layout: SAMPLE_LAYOUT,
      panels: SAMPLE_PANELS,
      filament: SAMPLE_FILAMENT,
      tone: SAMPLE_TONE,
      usingSampleArt: true,
      artworkBlob: null,
    };
    getStore('panelforge_workspace_v1').set('active', legacyDraft);

    const mockIDB = {
      databases: async () => Array.from(dbs.keys()).map((name) => ({ name, version: 1 })),
      open: (name: string) => {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          const storeData = getStore(name);
          const db = {
            objectStoreNames: { contains: () => true },
            createObjectStore: () => ({}),
            close: () => {},
            transaction: () => {
              const tx: Record<string, unknown> = {
                objectStore: () => ({
                  get: (key: string) => {
                    const getReq: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      getReq.result = storeData.get(key);
                      (getReq.onsuccess as (() => void) | undefined)?.();
                    });
                    return getReq;
                  },
                  put: (value: unknown, key: string) => {
                    const putReq: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      storeData.set(key, value);
                      (tx.oncomplete as (() => void) | undefined)?.();
                    });
                    return putReq;
                  },
                  delete: (key: string) => {
                    const delReq: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      storeData.delete(key);
                      (tx.oncomplete as (() => void) | undefined)?.();
                    });
                    return delReq;
                  },
                }),
              };
              return tx;
            },
          };
          req.result = db;
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      },
    };

    Object.defineProperty(globalThis, 'indexedDB', {
      value: mockIDB,
      configurable: true,
      writable: true,
    });

    const loaded = await loadWorkspaceDraft();
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.data).not.toBeNull();
      expect(loaded.data!.savedAt).toBe(1700000001000);
    }
    expect(dbs.get('panel_workspace_v1')?.has('active')).toBe(true);
    expect(dbs.get('panelforge_workspace_v1')?.has('active')).toBe(false);

    // Clearing removes drafts from both primary and legacy databases
    getStore('panelforge_workspace_v1').set('active', legacyDraft);
    const cleared = await clearWorkspaceDraft();
    expect(cleared.ok).toBe(true);
    expect(dbs.get('panel_workspace_v1')?.has('active')).toBe(false);
    expect(dbs.get('panelforge_workspace_v1')?.has('active')).toBe(false);
  });
});
