import { afterEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import type {
  ExportObjectGroup,
  FilamentConfig,
  LayoutConfig,
  PanelConfig,
  ProcessedPanel,
  ProjectConfigFile,
  ToneConfig,
} from '../../types';
import { getLayerHeightSchedule, parsePaletteJson } from '../calibration';
import { ExportWorkerClient } from '../exportClient';
import { assembleFastZipBlob, type PreparedFastZipEntry } from '../fastZip';
import {
  areSnapshotsEqual,
  createHistoryState,
  pushHistory,
  redoHistory,
  undoHistory,
  type WorkspaceSnapshot,
} from '../history';
import {
  computeDefaultCropBoxes,
  computePanelGridSize,
  processPanelFromImageData,
} from '../imageProcessor';
import {
  buildMultiPlateProject3mf,
  buildPanelMultiMaterialParts,
  DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM,
} from '../mesh3mf';
import { computeContentAwareSeamCuts } from '../panelPlanning';
import {
  loadImageFromDataUrl,
  parseProjectConfig,
  validateProjectConfig,
} from '../projectConfig';
import { normalizePersistedDraft, sourceToBlob } from '../workspaceStorage';
import { runExportJob } from '../../workers/exportWorker';

function makeLayout(overrides: Partial<LayoutConfig> = {}): LayoutConfig {
  return {
    panelCount: 2,
    panelWidthMm: 80,
    panelHeightMm: 120,
    gapMm: 10,
    plateWidthMm: 256,
    plateHeightMm: 256,
    sectionsPerPanel: 0,
    connectorStyle: 'tab-hook',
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
    ...overrides,
  };
}

function makePanels(): PanelConfig[] {
  return [
    { id: 1, yOffsetMm: 0, heightMmOverride: null, cropBox: null },
    { id: 2, yOffsetMm: 10, heightMmOverride: null, cropBox: { x: 0.1, y: 0.1, w: 0.4, h: 0.6 } },
  ];
}

function makeFilament(overrides: Partial<FilamentConfig> = {}): FilamentConfig {
  return {
    orientation: 'face-down',
    layerHeightMm: 0.08,
    initialLayerHeightMm: 0.08,
    variableLayerHeights: false,
    earlyLayerHeightMm: 0.06,
    backingLayerHeightMm: 0.2,
    baseLayers: 6,
    whiteLayers: 8,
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
    ...overrides,
  };
}

function makeTone(overrides: Partial<ToneConfig> = {}): ToneConfig {
  return {
    brightness: 0,
    contrast: 0,
    gamma: 1,
    blackCrush: 0,
    whiteClip: 0,
    smoothing: 0,
    invert: false,
    ...overrides,
  };
}

function makeConfig(overrides: Partial<ProjectConfigFile> = {}): ProjectConfigFile {
  return {
    version: 1,
    savedAt: '2027-01-01T00:00:00.000Z',
    imageDataUrl: null,
    layout: makeLayout(),
    panels: makePanels(),
    filament: makeFilament(),
    tone: makeTone(),
    ...overrides,
  };
}

describe('production audit hardening regressions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('projectConfig security & DoS/OOM bounds', () => {
    it('rejects SSRF, javascript:, SVG, and oversized imageDataUrl values', async () => {
      const dangerousUrls = [
        'http://169.254.169.254/latest/meta-data/',
        'https://evil.example/tracker.png',
        'javascript:alert(1)',
        'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+',
        'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
        'data:image/png;base64,not!valid@base64',
      ];

      for (const badUrl of dangerousUrls) {
        const cfg = makeConfig({ imageDataUrl: badUrl });
        expect(() => validateProjectConfig(cfg)).toThrow(/image data/i);
        await expect(loadImageFromDataUrl(badUrl)).rejects.toThrow(/image data/i);
      }

      const validPng =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      const parsed = parseProjectConfig(JSON.stringify(makeConfig({ imageDataUrl: validPng })));
      expect(parsed.imageDataUrl).toBe(validPng);
    });

    it('rejects OOM/DoS numeric bounds and duplicate panel IDs', () => {
      const tooManyPanels = makeConfig({
        layout: makeLayout({ panelCount: 25 }),
      });
      expect(() => validateProjectConfig(tooManyPanels)).toThrow(/panel count.*at most 24/i);

      const dupIds = makeConfig({
        panels: [
          { id: 1, yOffsetMm: 0, heightMmOverride: null, cropBox: null },
          { id: 1, yOffsetMm: 10, heightMmOverride: null, cropBox: null },
        ],
      });
      expect(() => validateProjectConfig(dupIds)).toThrow(/duplicate panel ID/i);

      const hugePanel = makeConfig({
        layout: makeLayout({ panelWidthMm: 50000 }),
      });
      expect(() => validateProjectConfig(hugePanel)).toThrow(/panel width.*at most 5000/i);

      const tinyRes = makeConfig({
        filament: makeFilament({ resolutionMm: 0.001 }),
      });
      expect(() => validateProjectConfig(tinyRes)).toThrow(/resolution.*at least 0.05/i);

      const hugeLayers = makeConfig({
        filament: makeFilament({ whiteLayers: 1000 }),
      });
      expect(() => validateProjectConfig(hugeLayers)).toThrow(/white layers.*at most 200/i);

      const badContrast = makeConfig({
        tone: makeTone({ contrast: -150 }),
      });
      expect(() => validateProjectConfig(badContrast)).toThrow(/contrast.*at least -100/i);

      const hugeSections = makeConfig({
        layout: makeLayout({ sectionsPerPanel: 1000 }),
      });
      expect(() => validateProjectConfig(hugeSections)).toThrow(/sections per panel.*at most 100/i);
    });
  });

  describe('workspaceStorage defaults, validation & cache resilience', () => {
    it('defaults connectorElephantFootMm to DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM (0)', () => {
      const layoutWithoutEf = { ...makeLayout() };
      delete layoutWithoutEf.connectorElephantFootMm;

      const normalized = normalizePersistedDraft({
        layout: layoutWithoutEf,
        panels: makePanels(),
        filament: makeFilament(),
        tone: makeTone(),
        usingSampleArt: true,
        artworkBlob: null,
      });

      expect(normalized).not.toBeNull();
      expect(DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM).toBe(0);
      expect(normalized!.layout.connectorElephantFootMm).toBe(0);
    });

    it('rejects corrupted draft shapes instead of spreading primitives or arrays', () => {
      expect(
        normalizePersistedDraft({
          layout: 'corrupt',
          panels: makePanels(),
          filament: makeFilament(),
          tone: makeTone(),
        })
      ).toBeNull();

      expect(
        normalizePersistedDraft({
          layout: [],
          panels: makePanels(),
          filament: makeFilament(),
          tone: makeTone(),
        })
      ).toBeNull();

      expect(
        normalizePersistedDraft({
          layout: makeLayout(),
          panels: ['not-a-panel'],
          filament: makeFilament(),
          tone: makeTone(),
        })
      ).toBeNull();

      expect(
        normalizePersistedDraft({
          layout: makeLayout(),
          panels: [{ id: Number.NaN, yOffsetMm: 0, heightMmOverride: null, cropBox: null }],
          filament: makeFilament(),
          tone: makeTone(),
        })
      ).toBeNull();

      expect(
        normalizePersistedDraft({
          layout: makeLayout(),
          panels: makePanels(),
          filament: 42,
          tone: makeTone(),
        })
      ).toBeNull();

      expect(
        normalizePersistedDraft({
          layout: makeLayout(),
          panels: makePanels(),
          filament: makeFilament(),
          tone: ['bad'],
        })
      ).toBeNull();
    });

    it('evicts null results from sourceBlobCache so transient toBlob failures can recover', async () => {
      let attempt = 0;
      const fakeBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });
      const fakeCanvas = {
        width: 10,
        height: 10,
        getContext: () => ({ drawImage: () => {} }),
        toBlob: (cb: (b: Blob | null) => void) => {
          attempt += 1;
          // First two calls (webp + png fallback) fail transiently
          if (attempt <= 2) cb(null);
          else cb(fakeBlob);
        },
      };
      const origDocument = (globalThis as { document?: unknown }).document;
      Object.defineProperty(globalThis, 'document', {
        value: { createElement: () => fakeCanvas },
        configurable: true,
        writable: true,
      });
      try {
        const fakeSource = { naturalWidth: 10, naturalHeight: 10 } as HTMLImageElement;
        const first = await sourceToBlob(fakeSource);
        expect(first).toBeNull();

        const second = await sourceToBlob(fakeSource);
        expect(second).toBe(fakeBlob);
      } finally {
        Object.defineProperty(globalThis, 'document', {
          value: origDocument,
          configurable: true,
          writable: true,
        });
      }
    });
  });

  describe('3MF XML safety & tiny-panel connector bounds', () => {
    it('emits finite "0" instead of NUL bytes for non-finite coordinates in 3MF XML', async () => {
      const group: ExportObjectGroup = {
        name: 'panel_01',
        plateName: 'panel_01',
        widthMm: 20,
        heightMm: 20,
        parts: [
          {
            name: 'Black',
            extruder: 1,
            colorHex: '#111111',
            mesh: {
              vertices: new Float32Array([
                Number.NaN,
                Number.POSITIVE_INFINITY,
                Number.NEGATIVE_INFINITY,
                10,
                0,
                0,
                0,
                10,
                0,
              ]),
              triangles: new Uint32Array([0, 1, 2]),
            },
          },
        ],
      };

      const { blob } = await buildMultiPlateProject3mf([group], makeLayout(), makeFilament(), 0);
      const zip = await JSZip.loadAsync(await blob.arrayBuffer());
      const objFile = zip.file('3D/Objects/object_1.model');
      expect(objFile).toBeTruthy();

      const rawBytes = await objFile!.async('uint8array');
      expect(rawBytes.includes(0)).toBe(false);

      const xmlText = new TextDecoder().decode(rawBytes);
      expect(xmlText).not.toContain('NaN');
      expect(xmlText).not.toContain('Infinity');
      expect(xmlText).toContain('<vertex x="0" y="0" z="0"/>');
    });

    it('keeps connector pockets and tab slots strictly within tiny/narrow section bounds', () => {
      const styles: Array<'tab-hook' | 'tab-dovetail' | 'back-keys'> = [
        'tab-hook',
        'tab-dovetail',
        'back-keys',
      ];
      const filament = makeFilament({ baseLayers: 8, whiteLayers: 4, resolutionMm: 1.0 });

      for (const connectorStyle of styles) {
        const cols = 7;
        const rows = 7;
        const dummyImg = {
          width: cols,
          height: rows,
          data: new Uint8ClampedArray(cols * rows * 4),
          colorSpace: 'srgb',
        } as ImageData;
        const processed: ProcessedPanel = {
          id: 1,
          cols,
          rows,
          widthMm: 6,
          heightMm: 6,
          yOffsetMm: 0,
          layerGrid: new Uint8Array(cols * rows).fill(2),
          floatLayerGrid: new Float32Array(cols * rows).fill(2),
          simulatedData: dummyImg,
          sourceData: dummyImg,
          layerMapData: dummyImg,
          maxZMm: 1.0,
          baseZMm: 0.64,
          triangleCount: 0,
        };

        // Middle section with seams on opposite edges (top + bottom), shiplap disabled for strict [0, span] check
        const built = buildPanelMultiMaterialParts(processed, filament, {
          segCol: 0,
          segRow: 1,
          segCols: 1,
          segRows: 3,
          connectorStyle,
          connectorClearanceMm: 0.1,
          seamShiplap: false,
        });

        // Section is 6mm x 2mm — too tiny for pockets/slots; must skip cleanly without punching out
        expect(built.pocketCount).toBe(0);
        for (const part of built.parts) {
          const v = part.mesh.vertices;
          for (let i = 0; i < v.length; i += 3) {
            expect(Number.isFinite(v[i])).toBe(true);
            expect(Number.isFinite(v[i + 1])).toBe(true);
            expect(Number.isFinite(v[i + 2])).toBe(true);
            expect(v[i]).toBeGreaterThanOrEqual(-0.01);
            expect(v[i]).toBeLessThanOrEqual(built.sectionWidthMm + 0.01);
            expect(v[i + 1]).toBeGreaterThanOrEqual(-0.01);
            expect(v[i + 1]).toBeLessThanOrEqual(built.sectionHeightMm + 0.01);
          }
        }
      }
    });
  });

  describe('fastZip bounds & resilience', () => {
    it('throws RangeError when entry count, filename length, or archive size exceeds ZIP32 limits', async () => {
      const dummyEntry: PreparedFastZipEntry = {
        nameBytes: new Uint8Array([97]),
        uncompressedSize: 0,
        compressedSize: 0,
        crc: 0,
        method: 0,
        chunks: [],
      };

      const tooMany = new Array<PreparedFastZipEntry>(0x10000).fill(dummyEntry);
      await expect(assembleFastZipBlob(tooMany)).rejects.toThrow(RangeError);

      const longNameEntry: PreparedFastZipEntry = {
        ...dummyEntry,
        nameBytes: new Uint8Array(0x10000).fill(97),
      };
      await expect(assembleFastZipBlob([longNameEntry])).rejects.toThrow(RangeError);

      const hugeSizeEntry: PreparedFastZipEntry = {
        ...dummyEntry,
        uncompressedSize: 0x1_0000_0000,
      };
      await expect(assembleFastZipBlob([hugeSizeEntry])).rejects.toThrow(RangeError);
    });
  });

  describe('calibration validation & schedule guards', () => {
    it('rejects invalid numeric bounds and unknown ramp keys in parsePaletteJson', () => {
      expect(() =>
        parsePaletteJson(
          JSON.stringify({ name: 'Bad LH', layerHeightMm: -0.08, measuredSteps: [0.1, 0.9] })
        )
      ).toThrow(/layerHeightMm/i);

      expect(() =>
        parsePaletteJson(
          JSON.stringify({ name: 'Bad WL', whiteLayers: -5, measuredSteps: [0.1, 0.9] })
        )
      ).toThrow(/whiteLayers/i);

      expect(() =>
        parsePaletteJson(
          JSON.stringify({
            name: 'Bad Ramp',
            measuredSteps: [0.1, 0.9],
            activeRamps: ['magenta-on-cyan'],
          })
        )
      ).toThrow(/activeRamps/i);

      const valid = parsePaletteJson(
        JSON.stringify({
          name: 'Valid Palette',
          layerHeightMm: 0.08,
          whiteLayers: 10,
          measuredSteps: [0.05, 0.5, 0.95],
          activeRamps: ['white-on-black'],
        })
      );
      expect(valid.name).toBe('Valid Palette');
      expect(valid.layerHeightMm).toBe(0.08);
    });

    it('guards non-finite layerHeightMm in getLayerHeightSchedule', () => {
      const schedule = getLayerHeightSchedule({
        layerHeightMm: Number.NaN,
        initialLayerHeightMm: Number.POSITIVE_INFINITY,
        whiteLayers: 6,
        useGrayFilament: false,
        grayLayers: 0,
        baseLayers: Number.NaN,
      });
      expect(Number.isFinite(schedule.totalZMm)).toBe(true);
      expect(schedule.totalZMm).toBeGreaterThan(0);
      expect(schedule.allZLevels.every((z) => Number.isFinite(z))).toBe(true);
    });
  });

  describe('imageProcessor edge cases', () => {
    it('handles 0x0 source dimensions in computeDefaultCropBoxes without NaN', () => {
      const zeroImg = { naturalWidth: 0, naturalHeight: 0, width: 0, height: 0 } as HTMLImageElement;
      const boxes = computeDefaultCropBoxes(zeroImg, makePanels(), makeLayout());
      expect(boxes).toHaveLength(2);
      for (const box of boxes) {
        expect(Number.isFinite(box.x)).toBe(true);
        expect(Number.isFinite(box.y)).toBe(true);
        expect(Number.isFinite(box.w)).toBe(true);
        expect(Number.isFinite(box.h)).toBe(true);
      }
    });

    it('clamps contrast < -100 cleanly in applyTone without producing NaN', () => {
      const panels = makePanels();
      const layout = makeLayout({ panelWidthMm: 20, panelHeightMm: 20 });
      const filament = makeFilament({ resolutionMm: 5 });
      const tone = makeTone({ contrast: -150 });
      const imgData = {
        width: 5,
        height: 5,
        data: new Uint8ClampedArray(5 * 5 * 4).fill(128),
        colorSpace: 'srgb',
      } as ImageData;

      const processed = processPanelFromImageData(imgData, panels[0], panels, layout, filament, tone);
      for (let i = 0; i < processed.floatLayerGrid.length; i++) {
        expect(Number.isFinite(processed.floatLayerGrid[i])).toBe(true);
      }
    });

    it('guards empty allPanels and non-finite panelWidthMm in computePanelGridSize', () => {
      const panel: PanelConfig = { id: 1, yOffsetMm: 0, heightMmOverride: null, cropBox: null };
      const geom = computePanelGridSize(
        panel,
        [],
        makeLayout({ panelWidthMm: Number.NaN, panelHeightMm: Number.NaN }),
        makeFilament({ resolutionMm: Number.NaN })
      );
      expect(Number.isFinite(geom.widthMm)).toBe(true);
      expect(Number.isFinite(geom.heightMm)).toBe(true);
      expect(geom.cols).toBeGreaterThanOrEqual(2);
      expect(geom.rows).toBeGreaterThanOrEqual(2);
    });
  });

  describe('panelPlanning degenerate seam cuts', () => {
    it('handles 0x0 grids and rows < segRows without NaN or throwing', () => {
      const emptyResult = computeContentAwareSeamCuts(
        {
          cols: 0,
          rows: 0,
          widthMm: 100,
          heightMm: 100,
          layerGrid: new Uint8Array(0),
          floatLayerGrid: new Float32Array(0),
        },
        { segCols: 2, segRows: 2 }
      );
      expect(emptyResult.rowCuts).toEqual([0, 0, 0]);
      expect(emptyResult.colCuts).toEqual([0, 0, 0]);

      const tinyResult = computeContentAwareSeamCuts(
        {
          cols: 2,
          rows: 2,
          widthMm: 10,
          heightMm: 10,
          layerGrid: new Uint8Array([1, 2, 3, 4]),
          floatLayerGrid: new Float32Array([1, 2, 3, 4]),
        },
        { segCols: 4, segRows: 4 }
      );
      expect(tinyResult.rowCuts).toHaveLength(5);
      expect(tinyResult.colCuts).toHaveLength(5);
      expect(tinyResult.rowCuts.every((c) => Number.isFinite(c))).toBe(true);
      expect(tinyResult.colCuts.every((c) => Number.isFinite(c))).toBe(true);
    });
  });

  describe('exportWorker & exportClient resilience', () => {
    it('rejects empty panels cleanly in runExportJob', async () => {
      await expect(
        runExportJob(
          {
            jobId: 1,
            kind: 'multi-plate-3mf',
            panels: [],
            layout: makeLayout({ panelCount: 0 }),
            filament: makeFilament(),
            tone: makeTone(),
            source: { kind: 'none' },
          },
          () => {}
        )
      ).rejects.toThrow(/no panels/i);
    });

    it('reports error and terminates worker on worker.onmessageerror', async () => {
      let capturedWorker: {
        onmessageerror: ((ev: MessageEvent) => void) | null;
        terminate: ReturnType<typeof vi.fn>;
        postMessage: ReturnType<typeof vi.fn>;
      } | null = null;

      class MockWorker {
        onmessage: ((ev: MessageEvent) => void) | null = null;
        onmessageerror: ((ev: MessageEvent) => void) | null = null;
        onerror: ((ev: ErrorEvent) => void) | null = null;
        terminate = vi.fn();
        postMessage = vi.fn();
        constructor() {
          capturedWorker = this;
        }
      }

      vi.stubGlobal('Worker', MockWorker);
      const client = new ExportWorkerClient();
      const onError = vi.fn();

      await client.startExport({
        kind: 'connector-coupon',
        sourceCanvas: {} as HTMLCanvasElement,
        panels: makePanels(),
        layout: makeLayout(),
        filament: makeFilament(),
        tone: makeTone(),
        onProgress: () => {},
        onComplete: () => {},
        onError,
      });

      expect(capturedWorker).not.toBeNull();
      expect(typeof capturedWorker!.onmessageerror).toBe('function');
      capturedWorker!.onmessageerror!(new MessageEvent('messageerror'));

      expect(onError).toHaveBeenCalledWith(expect.stringMatching(/unreadable message/i));
      expect(capturedWorker!.terminate).toHaveBeenCalledTimes(1);
    });
  });

  describe('history edge cases', () => {
    it('handles maxSteps <= 0 cleanly and checks own keys in shallowEqualRecord', () => {
      const canvasRef = { tag: 'c' } as unknown as HTMLCanvasElement;
      const snapA: WorkspaceSnapshot = {
        layout: makeLayout(),
        panels: makePanels(),
        tone: makeTone(),
        sourceCanvas: canvasRef,
        usingSampleArt: true,
      };
      const snapB: WorkspaceSnapshot = {
        ...snapA,
        tone: makeTone({ brightness: 10 }),
      };

      const pushedZero = pushHistory(createHistoryState(), snapA, 0);
      expect(pushedZero.past).toEqual([]);

      const pushedNeg = pushHistory(createHistoryState(), snapA, -5);
      expect(pushedNeg.past).toEqual([]);

      const withOne = pushHistory(createHistoryState(), snapA, 5);
      const undoneZero = undoHistory(withOne, snapB, 0);
      expect(undoneZero.restored).not.toBeNull();
      expect(undoneZero.history.future).toEqual([]);

      const withFuture = undoHistory(withOne, snapB, 5).history;
      const redoneZero = redoHistory(withFuture, snapA, 0);
      expect(redoneZero.restored).not.toBeNull();
      expect(redoneZero.history.past).toEqual([]);

      // Distinguishes objects with same key count where different keys map to undefined
      const layoutA = { ...makeLayout(), extraA: undefined } as unknown as LayoutConfig;
      const layoutB = { ...makeLayout(), extraB: undefined } as unknown as LayoutConfig;
      expect(areSnapshotsEqual({ ...snapA, layout: layoutA }, { ...snapA, layout: layoutB })).toBe(
        false
      );
    });
  });
});
