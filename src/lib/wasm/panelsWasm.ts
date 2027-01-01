import wasmUrl from './panels_wasm.wasm?url';

interface PanelsWasmExports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  blood_alloc: (len: number, align: number) => number;
  blood_free: (ptr: number, len: number) => void;
  process_panel_pixels: (
    srcPtr: number,
    srcLen: number,
    cols: number,
    rows: number,
    invert: number,
    brightness: number,
    contrast: number,
    gamma: number,
    blackCrush: number,
    whiteClip: number,
    ditherStrength: number,
    useMultiPalette: number,
    curvePtr: number,
    curveLen: number,
    palLayersPtr: number,
    palLayersLen: number,
    palFgPtr: number,
    palFgLen: number,
    palBgPtr: number,
    palBgLen: number,
    mapLutPtr: number,
    mapLutLen: number,
    outLayerPtr: number,
    outLayerLen: number,
    outFloatPtr: number,
    outFloatLen: number,
    outSimPtr: number,
    outSimLen: number,
    outMapPtr: number,
    outMapLen: number,
    outBackingPtr: number,
    outBackingLen: number,
    outFgPtr: number,
    outFgLen: number,
    outBgPtr: number,
    outBgLen: number
  ) => number;
  extract_contours_at_threshold: (
    fieldPtr: number,
    fieldLen: number,
    cols: number,
    rows: number,
    widthMm: number,
    heightMm: number,
    threshold: number,
    smoothIterations: number,
    simplifyTol: number,
    customXPtr: number,
    customXLen: number,
    customYPtr: number,
    customYLen: number
  ) => bigint;
  contour_result_counts: (handle: bigint, outCountsPtr: number, outCountsLen: number) => number;
  contour_result_copy: (
    handle: bigint,
    outPtsPtr: number,
    outPtsLen: number,
    outOffPtr: number,
    outOffLen: number,
    outParentPtr: number,
    outParentLen: number,
    outDepthPtr: number,
    outDepthLen: number
  ) => number;
  contour_result_free: (handle: bigint) => number;
  build_voxel_column_mesh: (
    widthMm: number,
    heightMm: number,
    cols: number,
    rows: number,
    layerHeightMm: number,
    loPtr: number,
    loLen: number,
    hiPtr: number,
    hiLen: number,
    zPtr: number,
    zLen: number,
    efMm: number,
    efZ: number,
    seamMask: number,
    xEdgesPtr: number,
    xEdgesLen: number,
    yEdgesPtr: number,
    yEdgesLen: number
  ) => bigint;
  mesh_result_counts: (handle: bigint, outCountsPtr: number, outCountsLen: number) => number;
  mesh_result_copy: (
    handle: bigint,
    outVertsPtr: number,
    outVertsLen: number,
    outTrisPtr: number,
    outTrisLen: number
  ) => number;
  mesh_result_free: (handle: bigint) => number;
}

let wasmExports: PanelsWasmExports | null = null;
let initPromise: Promise<boolean> | null = null;
let loadFailed = false;
let disabledForTest = false;

function finalizeInstance(instance: WebAssembly.Instance): PanelsWasmExports {
  const exports = instance.exports as unknown as PanelsWasmExports;
  if (typeof exports.__wasm_call_ctors === 'function') {
    exports.__wasm_call_ctors();
  }
  wasmExports = exports;
  return exports;
}

function tryInitSyncInNode(): PanelsWasmExports | null {
  if (wasmExports) return wasmExports;
  if (loadFailed) return null;
  try {
    const proc = (globalThis as unknown as {
      process?: {
        versions?: { node?: string };
        getBuiltinModule?: (id: string) => { readFileSync: (path: URL) => Uint8Array } | undefined;
      };
    }).process;
    if (!proc?.versions?.node || typeof proc.getBuiltinModule !== 'function') {
      return null;
    }
    const fs = proc.getBuiltinModule('node:fs');
    if (!fs) return null;
    const bytes = fs.readFileSync(new URL('./panels_wasm.wasm', import.meta.url));
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod, {});
    return finalizeInstance(inst);
  } catch {
    loadFailed = true;
    return null;
  }
}

/**
 * Asynchronously initialize the freestanding Blood WASM module.
 * Safe to call multiple times; resolves to true when ready, false on fallback.
 */
export function initPanelsWasm(): Promise<boolean> {
  if (wasmExports) return Promise.resolve(true);
  if (loadFailed) return Promise.resolve(false);
  if (initPromise) return initPromise;

  const sync = tryInitSyncInNode();
  if (sync) return Promise.resolve(true);

  initPromise = (async () => {
    try {
      if (typeof fetch !== 'function') {
        loadFailed = true;
        return false;
      }
      const resp = await fetch(wasmUrl);
      if (!resp.ok) {
        loadFailed = true;
        return false;
      }
      let result: WebAssembly.WebAssemblyInstantiatedSource;
      if (typeof WebAssembly.instantiateStreaming === 'function') {
        try {
          result = await WebAssembly.instantiateStreaming(resp.clone(), {});
        } catch {
          const buf = await resp.arrayBuffer();
          result = await WebAssembly.instantiate(buf, {});
        }
      } else {
        const buf = await resp.arrayBuffer();
        result = await WebAssembly.instantiate(buf, {});
      }
      finalizeInstance(result.instance);
      return true;
    } catch {
      loadFailed = true;
      return false;
    }
  })();

  return initPromise;
}

export function isPanelsWasmReady(): boolean {
  if (disabledForTest) return false;
  return getExports() !== null;
}

export function setPanelsWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

function getExports(): PanelsWasmExports | null {
  if (disabledForTest || loadFailed) return null;
  if (wasmExports) return wasmExports;
  return tryInitSyncInNode();
}

function handleTrap(): void {
  // Blood latches the WASM instance after a trap; discard so callers fall back cleanly.
  wasmExports = null;
  loadFailed = true;
}

interface Allocation {
  ptr: number;
  byteLen: number;
}

class ScratchArena {
  private allocs: Allocation[] = [];
  private readonly ex: PanelsWasmExports;

  constructor(ex: PanelsWasmExports) {
    this.ex = ex;
  }

  alloc(byteLen: number, align: number): number {
    if (byteLen <= 0) return 0;
    const ptr = this.ex.blood_alloc(byteLen, align) >>> 0;
    if (ptr === 0) {
      throw new Error(`blood_alloc failed for ${byteLen} bytes`);
    }
    this.allocs.push({ ptr, byteLen });
    return ptr;
  }

  allocCopyU8(src: Uint8Array | Uint8ClampedArray): { ptr: number; len: number } {
    const len = src.length;
    if (len === 0) return { ptr: 0, len: 0 };
    const ptr = this.alloc(len, 16);
    new Uint8Array(this.ex.memory.buffer, ptr, len).set(src);
    return { ptr, len };
  }

  allocCopyF32(src: Float32Array): { ptr: number; len: number } {
    const len = src.length;
    if (len === 0) return { ptr: 0, len: 0 };
    const ptr = this.alloc(len * 4, 16);
    new Float32Array(this.ex.memory.buffer, ptr, len).set(src);
    return { ptr, len };
  }

  allocCopyF64(src: Float64Array | number[]): { ptr: number; len: number } {
    const len = src.length;
    if (len === 0) return { ptr: 0, len: 0 };
    const ptr = this.alloc(len * 8, 16);
    new Float64Array(this.ex.memory.buffer, ptr, len).set(src);
    return { ptr, len };
  }

  freeAll(): void {
    for (let i = this.allocs.length - 1; i >= 0; i--) {
      const a = this.allocs[i];
      try {
        this.ex.blood_free(a.ptr, a.byteLen);
      } catch {
        // Ignore cleanup errors after a trap
      }
    }
    this.allocs.length = 0;
  }
}

export interface ProcessPanelWasmParams {
  srcRgba: Uint8ClampedArray;
  cols: number;
  rows: number;
  invert: boolean;
  brightness: number;
  contrast: number;
  gamma: number;
  blackCrush: number;
  whiteClip: number;
  ditherStrength: number;
  useMultiPalette: boolean;
  curveOrPalBrightness: number[];
  palLayers: Uint8Array;
  palFg: Uint8Array;
  palBg: Uint8Array;
  mapRgbLut: Uint8Array;
  outLayerGrid: Uint8Array;
  outFloatLayerGrid: Float32Array;
  outSimRgba: Uint8ClampedArray;
  outMapRgba: Uint8ClampedArray;
  outBackingGrid?: Uint8Array;
  outFgGrid?: Uint8Array;
  outBgGrid?: Uint8Array;
}

export function runProcessPanelWasm(params: ProcessPanelWasmParams): boolean {
  const ex = getExports();
  if (!ex) return false;

  const pixelCount = params.cols * params.rows;
  if (
    pixelCount <= 0 ||
    params.srcRgba.length < pixelCount * 4 ||
    params.outLayerGrid.length < pixelCount ||
    params.outFloatLayerGrid.length < pixelCount ||
    params.outSimRgba.length < pixelCount * 4 ||
    params.outMapRgba.length < pixelCount * 4 ||
    params.curveOrPalBrightness.length === 0
  ) {
    return false;
  }

  const arena = new ScratchArena(ex);
  try {
    const src = arena.allocCopyU8(params.srcRgba);
    const curve = arena.allocCopyF64(params.curveOrPalBrightness);
    const palLayers = params.useMultiPalette ? arena.allocCopyU8(params.palLayers) : { ptr: 0, len: 0 };
    const palFg = params.useMultiPalette ? arena.allocCopyU8(params.palFg) : { ptr: 0, len: 0 };
    const palBg = params.useMultiPalette ? arena.allocCopyU8(params.palBg) : { ptr: 0, len: 0 };
    const mapLut = arena.allocCopyU8(params.mapRgbLut);

    const outLayerPtr = arena.alloc(pixelCount, 16);
    const outFloatPtr = arena.alloc(pixelCount * 4, 16);
    const outSimPtr = arena.alloc(pixelCount * 4, 16);
    const outMapPtr = arena.alloc(pixelCount * 4, 16);
    const outBackPtr = params.useMultiPalette ? arena.alloc(pixelCount, 16) : 0;
    const outFgPtr = params.useMultiPalette ? arena.alloc(pixelCount, 16) : 0;
    const outBgPtr = params.useMultiPalette ? arena.alloc(pixelCount, 16) : 0;

    const rc = ex.process_panel_pixels(
      src.ptr,
      src.len,
      params.cols >>> 0,
      params.rows >>> 0,
      params.invert ? 1 : 0,
      params.brightness,
      params.contrast,
      params.gamma,
      params.blackCrush,
      params.whiteClip,
      params.ditherStrength,
      params.useMultiPalette ? 1 : 0,
      curve.ptr,
      curve.len,
      palLayers.ptr,
      palLayers.len,
      palFg.ptr,
      palFg.len,
      palBg.ptr,
      palBg.len,
      mapLut.ptr,
      mapLut.len,
      outLayerPtr,
      pixelCount,
      outFloatPtr,
      pixelCount,
      outSimPtr,
      pixelCount,
      outMapPtr,
      pixelCount,
      outBackPtr,
      params.useMultiPalette ? pixelCount : 0,
      outFgPtr,
      params.useMultiPalette ? pixelCount : 0,
      outBgPtr,
      params.useMultiPalette ? pixelCount : 0
    );

    if (rc !== 0) return false;

    // Refresh views after WASM call (memory may have grown)
    const buf = ex.memory.buffer;
    params.outLayerGrid.set(new Uint8Array(buf, outLayerPtr, pixelCount));
    params.outFloatLayerGrid.set(new Float32Array(buf, outFloatPtr, pixelCount));
    params.outSimRgba.set(new Uint8Array(buf, outSimPtr, pixelCount * 4));
    params.outMapRgba.set(new Uint8Array(buf, outMapPtr, pixelCount * 4));
    if (params.useMultiPalette && params.outBackingGrid && params.outFgGrid && params.outBgGrid) {
      params.outBackingGrid.set(new Uint8Array(buf, outBackPtr, pixelCount));
      params.outFgGrid.set(new Uint8Array(buf, outFgPtr, pixelCount));
      params.outBgGrid.set(new Uint8Array(buf, outBgPtr, pixelCount));
    }
    return true;
  } catch {
    handleTrap();
    return false;
  } finally {
    arena.freeAll();
  }
}

export interface ContourWasmOutput {
  points: Float64Array;
  loopOffsets: Uint32Array;
  parentIdx: Int32Array;
  depth: Int32Array;
}

export function runExtractContoursWasm(
  field: Float32Array,
  cols: number,
  rows: number,
  widthMm: number,
  heightMm: number,
  threshold: number,
  smoothIterations: number,
  simplifyTol: number,
  customX: number[] | null,
  customY: number[] | null
): ContourWasmOutput | null {
  const ex = getExports();
  if (!ex) return null;
  if (cols < 1 || rows < 1 || field.length < cols * rows) return null;

  const arena = new ScratchArena(ex);
  let handle = 0n;
  try {
    const fieldBuf = arena.allocCopyF32(field);
    const cxBuf = customX && customX.length === cols ? arena.allocCopyF64(customX) : { ptr: 0, len: 0 };
    const cyBuf = customY && customY.length === rows ? arena.allocCopyF64(customY) : { ptr: 0, len: 0 };

    handle = ex.extract_contours_at_threshold(
      fieldBuf.ptr,
      fieldBuf.len,
      cols >>> 0,
      rows >>> 0,
      widthMm,
      heightMm,
      threshold,
      Math.max(0, smoothIterations) >>> 0,
      simplifyTol,
      cxBuf.ptr,
      cxBuf.len,
      cyBuf.ptr,
      cyBuf.len
    );
    if (handle === 0n) return null;

    const countsPtr = arena.alloc(8, 8);
    if (ex.contour_result_counts(handle, countsPtr, 2) !== 0) return null;
    const countsView = new Uint32Array(ex.memory.buffer, countsPtr, 2);
    const numPoints = countsView[0];
    const numLoops = countsView[1];

    if (numLoops === 0) {
      return {
        points: new Float64Array(0),
        loopOffsets: new Uint32Array([0]),
        parentIdx: new Int32Array(0),
        depth: new Int32Array(0),
      };
    }

    const ptsLen = numPoints * 2;
    const offLen = numLoops + 1;
    const ptsPtr = arena.alloc(ptsLen * 8, 16);
    const offPtr = arena.alloc(offLen * 4, 16);
    const parentPtr = arena.alloc(numLoops * 4, 16);
    const depthPtr = arena.alloc(numLoops * 4, 16);

    if (
      ex.contour_result_copy(
        handle,
        ptsPtr,
        ptsLen,
        offPtr,
        offLen,
        parentPtr,
        numLoops,
        depthPtr,
        numLoops
      ) !== 0
    ) {
      return null;
    }

    const buf = ex.memory.buffer;
    const points = new Float64Array(ptsLen);
    points.set(new Float64Array(buf, ptsPtr, ptsLen));
    const loopOffsets = new Uint32Array(offLen);
    loopOffsets.set(new Uint32Array(buf, offPtr, offLen));
    const parentIdx = new Int32Array(numLoops);
    parentIdx.set(new Int32Array(buf, parentPtr, numLoops));
    const depth = new Int32Array(numLoops);
    depth.set(new Int32Array(buf, depthPtr, numLoops));

    return { points, loopOffsets, parentIdx, depth };
  } catch {
    handleTrap();
    return null;
  } finally {
    if (handle !== 0n && wasmExports) {
      try {
        wasmExports.contour_result_free(handle);
      } catch {
        // Ignore cleanup errors
      }
    }
    arena.freeAll();
  }
}

export interface VoxelMeshWasmOutput {
  vertices: Float32Array;
  triangles: Uint32Array;
}

export function runBuildVoxelColumnMeshWasm(
  widthMm: number,
  heightMm: number,
  cols: number,
  rows: number,
  layerHeightMm: number,
  loLayers: Uint8Array,
  hiLayers: Uint8Array,
  zLevels: number[],
  efMm: number,
  efZ: number,
  seams: { top: boolean; bot: boolean; left: boolean; right: boolean },
  xEdges?: number[],
  yEdges?: number[]
): VoxelMeshWasmOutput | null {
  const ex = getExports();
  if (!ex) return null;
  const cellCount = cols * rows;
  if (cols < 1 || rows < 1 || loLayers.length !== cellCount || hiLayers.length !== cellCount) {
    return null;
  }

  const seamMask =
    (seams.top ? 1 : 0) |
    (seams.bot ? 2 : 0) |
    (seams.left ? 4 : 0) |
    (seams.right ? 8 : 0);

  const arena = new ScratchArena(ex);
  let handle = 0n;
  try {
    const loBuf = arena.allocCopyU8(loLayers);
    const hiBuf = arena.allocCopyU8(hiLayers);
    const zBuf = arena.allocCopyF64(zLevels);
    const xBuf = xEdges && xEdges.length === cols + 1 ? arena.allocCopyF64(xEdges) : { ptr: 0, len: 0 };
    const yBuf = yEdges && yEdges.length === rows + 1 ? arena.allocCopyF64(yEdges) : { ptr: 0, len: 0 };

    handle = ex.build_voxel_column_mesh(
      widthMm,
      heightMm,
      cols >>> 0,
      rows >>> 0,
      layerHeightMm,
      loBuf.ptr,
      loBuf.len,
      hiBuf.ptr,
      hiBuf.len,
      zBuf.ptr,
      zBuf.len,
      efMm,
      efZ,
      seamMask >>> 0,
      xBuf.ptr,
      xBuf.len,
      yBuf.ptr,
      yBuf.len
    );
    if (handle === 0n) return null;

    const countsPtr = arena.alloc(8, 8);
    if (ex.mesh_result_counts(handle, countsPtr, 2) !== 0) return null;
    const countsView = new Uint32Array(ex.memory.buffer, countsPtr, 2);
    const vLen = countsView[0];
    const tLen = countsView[1];

    if (vLen === 0 || tLen === 0) {
      return {
        vertices: new Float32Array(0),
        triangles: new Uint32Array(0),
      };
    }

    const vPtr = arena.alloc(vLen * 4, 16);
    const tPtr = arena.alloc(tLen * 4, 16);
    if (ex.mesh_result_copy(handle, vPtr, vLen, tPtr, tLen) !== 0) return null;

    const buf = ex.memory.buffer;
    const vertices = new Float32Array(vLen);
    vertices.set(new Float32Array(buf, vPtr, vLen));
    const triangles = new Uint32Array(tLen);
    triangles.set(new Uint32Array(buf, tPtr, tLen));

    return { vertices, triangles };
  } catch {
    handleTrap();
    return null;
  } finally {
    if (handle !== 0n && wasmExports) {
      try {
        wasmExports.mesh_result_free(handle);
      } catch {
        // Ignore cleanup errors
      }
    }
    arena.freeAll();
  }
}
