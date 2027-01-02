import earcut from 'earcut';
import type { FilamentConfig, ProcessedPanel } from '../types';
import { getActiveCurve, getTotalDetailLayers } from './calibration';
import { runExtractContoursWasm } from './wasm/panelsWasm';

export interface Point2D {
  x: number;
  y: number;
}

export interface PolyWithHoles {
  outer: Point2D[];
  holes: Point2D[][];
}

export interface VectorLayerContours {
  whitePolys: PolyWithHoles[];
  blackPolys: PolyWithHoles[];
  loops: Point2D[][];
}

/** Signed polygon area (positive = CCW, negative = CW). */
export function signedPolygonArea(pts: Point2D[]): number {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

/** Ensure polygon winding matches desired orientation (ccw = true -> positive area). */
export function ensureWinding(pts: Point2D[], ccw: boolean): Point2D[] {
  const area = signedPolygonArea(pts);
  if ((ccw && area < 0) || (!ccw && area > 0)) {
    return [...pts].reverse();
  }
  return pts;
}

/** Standard ray-casting point-in-polygon check. */
function pointInPolygon(pt: Point2D, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  dx: number,
  dy: number,
  lenSq: number
): number {
  if (lenSq < 1e-12) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const ex = px - (ax + t * dx);
  const ey = py - (ay + t * dy);
  return ex * ex + ey * ey;
}

function assembleContourPolygons(
  loops: Point2D[][],
  children: number[][],
  depth: Int32Array | number[],
  widthMm: number,
  heightMm: number
): { whitePolys: PolyWithHoles[]; blackPolys: PolyWithHoles[]; loops: Point2D[][] } {
  const numLoops = loops.length;
  const whitePolys: PolyWithHoles[] = [];
  const blackPolys: PolyWithHoles[] = [];

  for (let i = 0; i < numLoops; i++) {
    const poly: PolyWithHoles = {
      outer: loops[i],
      holes: children[i].map((ci) => [...loops[ci]].reverse()),
    };
    if (depth[i] % 2 === 0) {
      whitePolys.push(poly);
    } else {
      blackPolys.push(poly);
    }
  }

  const panelRect: Point2D[] = [
    { x: 0, y: 0 },
    { x: widthMm, y: 0 },
    { x: widthMm, y: heightMm },
    { x: 0, y: heightMm },
  ];
  const topLevelHoles: Point2D[][] = [];
  for (let i = 0; i < numLoops; i++) {
    if (depth[i] === 0) {
      topLevelHoles.push([...loops[i]].reverse());
    }
  }
  blackPolys.unshift({ outer: panelRect, holes: topLevelHoles });

  return { whitePolys, blackPolys, loops };
}

const KEY_OFFSET = 1_000_000;
const KEY_MULT = 67_108_864; // 2^26 (safe exact integer keys up to 2^53)

function encodePtKey(x: number, y: number): number {
  return (Math.round(x * 10000) + KEY_OFFSET) * KEY_MULT + (Math.round(y * 10000) + KEY_OFFSET);
}

/**
 * Extract closed, Chaikin-smoothed, RDP-simplified iso-contours at `threshold`
 * from a continuous 2D field (`cols x rows`, row 0 = top edge y=heightMm).
 *
 * Returns exact nested White and complementary Black polygons with holes.
 */
export function extractContoursAtThreshold(
  field: Float32Array,
  cols: number,
  rows: number,
  widthMm: number,
  heightMm: number,
  threshold: number,
  options: {
    smoothIterations?: number;
    simplifyToleranceMm?: number;
    xCoords?: number[];
    yCoords?: number[];
  } = {}
): VectorLayerContours {
  const smoothIterations = options.smoothIterations ?? 2;
  const simplifyTol = options.simplifyToleranceMm ?? 0.08;
  const customX = options.xCoords && options.xCoords.length === cols ? options.xCoords : null;
  const customY = options.yCoords && options.yCoords.length === rows ? options.yCoords : null;

  const wasmOut = runExtractContoursWasm(
    field,
    cols,
    rows,
    widthMm,
    heightMm,
    threshold,
    smoothIterations,
    simplifyTol,
    customX,
    customY
  );
  if (wasmOut) {
    const { points, loopOffsets, parentIdx, depth } = wasmOut;
    const numLoops = parentIdx.length;
    const loops: Point2D[][] = new Array(numLoops);
    for (let i = 0; i < numLoops; i++) {
      const start = loopOffsets[i];
      const end = loopOffsets[i + 1];
      const loop: Point2D[] = new Array(end - start);
      for (let p = start; p < end; p++) {
        loop[p - start] = { x: points[p * 2], y: points[p * 2 + 1] };
      }
      loops[i] = loop;
    }

    const children: number[][] = Array.from({ length: numLoops }, () => []);
    for (let i = 0; i < numLoops; i++) {
      if (parentIdx[i] !== -1) children[parentIdx[i]].push(i);
    }

    return assembleContourPolygons(loops, children, depth, widthMm, heightMm);
  }

  const cellW = widthMm / Math.max(1, cols - 1);
  const cellH = heightMm / Math.max(1, rows - 1);

  const pCols = cols + 2;
  const pRows = rows + 2;
  const padded = new Float32Array(pCols * pRows);
  for (let r = 0; r < rows; r++) {
    padded.set(field.subarray(r * cols, (r + 1) * cols), (r + 1) * pCols + 1);
  }

  const pxTable = new Float64Array(pCols);
  for (let pc = 0; pc < pCols; pc++) {
    pxTable[pc] = customX
      ? customX[Math.max(0, Math.min(cols - 1, pc - 1))]
      : Math.max(0, Math.min(widthMm, (pc - 1) * cellW));
  }
  const pyTable = new Float64Array(pRows);
  for (let pr = 0; pr < pRows; pr++) {
    pyTable[pr] = customY
      ? customY[Math.max(0, Math.min(rows - 1, pr - 1))]
      : Math.max(0, Math.min(heightMm, (rows - pr) * cellH));
  }

  // Flat typed-array segment storage (growable)
  let segCap = 1024;
  let segCount = 0;
  let segAx = new Float64Array(segCap);
  let segAy = new Float64Array(segCap);
  let segBx = new Float64Array(segCap);
  let segBy = new Float64Array(segCap);

  const pushSeg = (ax: number, ay: number, bx: number, by: number) => {
    if (segCount === segCap) {
      segCap *= 2;
      const nAx = new Float64Array(segCap);
      const nAy = new Float64Array(segCap);
      const nBx = new Float64Array(segCap);
      const nBy = new Float64Array(segCap);
      nAx.set(segAx);
      nAy.set(segAy);
      nBx.set(segBx);
      nBy.set(segBy);
      segAx = nAx;
      segAy = nAy;
      segBx = nBx;
      segBy = nBy;
    }
    segAx[segCount] = ax;
    segAy[segCount] = ay;
    segBx[segCount] = bx;
    segBy[segCount] = by;
    segCount++;
  };

  const interpT = (v1: number, v2: number): number => {
    const dv = v2 - v1;
    if (dv > -1e-7 && dv < 1e-7) return 0.5;
    const t = (threshold - v1) / dv;
    return t < 0 ? 0 : t > 1 ? 1 : t;
  };

  for (let pr = 0; pr < pRows - 1; pr++) {
    const yTop = pyTable[pr];
    const yBot = pyTable[pr + 1];
    const dy = yTop - yBot;
    const row0 = pr * pCols;
    const row1 = row0 + pCols;
    for (let pc = 0; pc < pCols - 1; pc++) {
      const vTL = padded[row0 + pc];
      const vTR = padded[row0 + pc + 1];
      const vBR = padded[row1 + pc + 1];
      const vBL = padded[row1 + pc];

      const mask =
        (vBL >= threshold ? 1 : 0) |
        (vBR >= threshold ? 2 : 0) |
        (vTR >= threshold ? 4 : 0) |
        (vTL >= threshold ? 8 : 0);

      if (mask === 0 || mask === 15) continue;

      const xL = pxTable[pc];
      const xR = pxTable[pc + 1];
      const dx = xR - xL;

      switch (mask) {
        case 1:
          pushSeg(xL, yBot + dy * interpT(vBL, vTL), xL + dx * interpT(vBL, vBR), yBot);
          break;
        case 2:
          pushSeg(xL + dx * interpT(vBL, vBR), yBot, xR, yBot + dy * interpT(vBR, vTR));
          break;
        case 3:
          pushSeg(xL, yBot + dy * interpT(vBL, vTL), xR, yBot + dy * interpT(vBR, vTR));
          break;
        case 4:
          pushSeg(xR, yBot + dy * interpT(vBR, vTR), xL + dx * interpT(vTL, vTR), yTop);
          break;
        case 5: {
          const eLy = yBot + dy * interpT(vBL, vTL);
          const eBx = xL + dx * interpT(vBL, vBR);
          const eRy = yBot + dy * interpT(vBR, vTR);
          const eTx = xL + dx * interpT(vTL, vTR);
          if (0.25 * (vTL + vTR + vBR + vBL) >= threshold) {
            pushSeg(xL, eLy, eTx, yTop);
            pushSeg(xR, eRy, eBx, yBot);
          } else {
            pushSeg(xL, eLy, eBx, yBot);
            pushSeg(xR, eRy, eTx, yTop);
          }
          break;
        }
        case 6:
          pushSeg(xL + dx * interpT(vBL, vBR), yBot, xL + dx * interpT(vTL, vTR), yTop);
          break;
        case 7:
          pushSeg(xL, yBot + dy * interpT(vBL, vTL), xL + dx * interpT(vTL, vTR), yTop);
          break;
        case 8:
          pushSeg(xL + dx * interpT(vTL, vTR), yTop, xL, yBot + dy * interpT(vBL, vTL));
          break;
        case 9:
          pushSeg(xL + dx * interpT(vTL, vTR), yTop, xL + dx * interpT(vBL, vBR), yBot);
          break;
        case 10: {
          const eLy = yBot + dy * interpT(vBL, vTL);
          const eBx = xL + dx * interpT(vBL, vBR);
          const eRy = yBot + dy * interpT(vBR, vTR);
          const eTx = xL + dx * interpT(vTL, vTR);
          if (0.25 * (vTL + vTR + vBR + vBL) >= threshold) {
            pushSeg(eBx, yBot, xL, eLy);
            pushSeg(eTx, yTop, xR, eRy);
          } else {
            pushSeg(eBx, yBot, xR, eRy);
            pushSeg(eTx, yTop, xL, eLy);
          }
          break;
        }
        case 11:
          pushSeg(xL + dx * interpT(vTL, vTR), yTop, xR, yBot + dy * interpT(vBR, vTR));
          break;
        case 12:
          pushSeg(xR, yBot + dy * interpT(vBR, vTR), xL, yBot + dy * interpT(vBL, vTL));
          break;
        case 13:
          pushSeg(xR, yBot + dy * interpT(vBR, vTR), xL + dx * interpT(vBL, vBR), yBot);
          break;
        case 14:
          pushSeg(xL + dx * interpT(vBL, vBR), yBot, xL, yBot + dy * interpT(vBL, vTL));
          break;
      }
    }
  }

  // Chain segments into closed loops using numeric keys + Int32Array linked-list adjacency
  const adjHead = new Map<number, number>();
  const adjNext = new Int32Array(segCount).fill(-1);
  for (let i = 0; i < segCount; i++) {
    const k = encodePtKey(segAx[i], segAy[i]);
    const prev = adjHead.get(k);
    if (prev !== undefined) adjNext[i] = prev;
    adjHead.set(k, i);
  }

  const used = new Uint8Array(segCount);

  // Reusable flat-array Chaikin + RDP pipeline: zero intermediate Point2D allocations!
  const minArea = Math.max(0.02, 0.25 * cellW * cellH);
  const eps = 1e-3;
  const pinMaxX = widthMm - eps;
  const pinMaxY = heightMm - eps;
  const tolSq = simplifyTol * simplifyTol;

  interface LoopInfo {
    pts: Point2D[];
    absArea: number;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }
  const loopInfos: LoopInfo[] = [];

  let scratchCap = 256;
  let curX = new Float64Array(scratchCap);
  let curY = new Float64Array(scratchCap);
  let nxtX = new Float64Array(scratchCap * 2);
  let nxtY = new Float64Array(scratchCap * 2);
  let keepMask = new Uint8Array(scratchCap * 4);
  const rdpStack: number[] = [];

  const ensureCur = (n: number) => {
    if (n <= curX.length) return;
    let c = curX.length;
    while (c < n) c *= 2;
    const tx = new Float64Array(c);
    const ty = new Float64Array(c);
    tx.set(curX);
    ty.set(curY);
    curX = tx;
    curY = ty;
  };
  const ensureNxt = (n: number) => {
    if (n <= nxtX.length) return;
    let c = nxtX.length;
    while (c < n) c *= 2;
    nxtX = new Float64Array(c);
    nxtY = new Float64Array(c);
  };

  for (let i = 0; i < segCount; i++) {
    if (used[i]) continue;
    let n = 0;
    let curIdx = i;
    let safety = 0;
    while (curIdx !== -1 && !used[curIdx] && safety++ < segCount + 2) {
      used[curIdx] = 1;
      ensureCur(n + 1);
      curX[n] = segAx[curIdx];
      curY[n] = segAy[curIdx];
      n++;
      let cand = adjHead.get(encodePtKey(segBx[curIdx], segBy[curIdx]));
      curIdx = -1;
      while (cand !== undefined && cand !== -1) {
        if (!used[cand]) {
          curIdx = cand;
          break;
        }
        cand = adjNext[cand];
      }
    }
    if (n < 3) continue;

    // Flat-array Chaikin smoothing
    for (let it = 0; it < smoothIterations; it++) {
      ensureNxt(n * 2);
      let outLen = 0;
      for (let k = 0; k < n; k++) {
        const ax = curX[k];
        const ay = curY[k];
        const nk = k + 1 < n ? k + 1 : 0;
        const bx = curX[nk];
        const by = curY[nk];
        const aPin = ax <= eps || ax >= pinMaxX || ay <= eps || ay >= pinMaxY;
        const bPin = bx <= eps || bx >= pinMaxX || by <= eps || by >= pinMaxY;
        if (aPin && bPin) {
          nxtX[outLen] = ax;
          nxtY[outLen++] = ay;
        } else if (aPin) {
          nxtX[outLen] = ax;
          nxtY[outLen++] = ay;
          nxtX[outLen] = 0.25 * ax + 0.75 * bx;
          nxtY[outLen++] = 0.25 * ay + 0.75 * by;
        } else if (bPin) {
          nxtX[outLen] = 0.75 * ax + 0.25 * bx;
          nxtY[outLen++] = 0.75 * ay + 0.25 * by;
        } else {
          nxtX[outLen] = 0.75 * ax + 0.25 * bx;
          nxtY[outLen++] = 0.75 * ay + 0.25 * by;
          nxtX[outLen] = 0.25 * ax + 0.75 * bx;
          nxtY[outLen++] = 0.25 * ay + 0.75 * by;
        }
      }
      const swapX = curX; curX = nxtX; nxtX = swapX;
      const swapY = curY; curY = nxtY; nxtY = swapY;
      n = outLen;
    }

    // Flat-array RDP simplification
    if (simplifyTol > 0 && n > 6) {
      if (keepMask.length < n) keepMask = new Uint8Array(n * 2);
      keepMask.fill(0, 0, n);
      const x0 = curX[0];
      const y0 = curY[0];
      let idxB = 1;
      let maxDSq = 0;
      for (let k = 1; k < n; k++) {
        const dx = curX[k] - x0;
        const dy = curY[k] - y0;
        const dSq = dx * dx + dy * dy;
        if (dSq > maxDSq) {
          maxDSq = dSq;
          idxB = k;
        }
      }
      keepMask[0] = 1;
      keepMask[idxB] = 1;

      // Chain 1: [0..idxB]
      rdpStack.length = 0;
      rdpStack.push(0, idxB);
      while (rdpStack.length > 0) {
        const hi = rdpStack.pop()!;
        const lo = rdpStack.pop()!;
        if (hi - lo <= 1) continue;
        const ax = curX[lo], ay = curY[lo];
        const dx = curX[hi] - ax, dy = curY[hi] - ay;
        const lenSq = dx * dx + dy * dy;
        let maxDistSq = 0;
        let splitIdx = lo;
        for (let k = lo + 1; k < hi; k++) {
          const dSq = pointToSegmentDistSq(curX[k], curY[k], ax, ay, dx, dy, lenSq);
          if (dSq > maxDistSq) { maxDistSq = dSq; splitIdx = k; }
        }
        if (maxDistSq > tolSq) {
          keepMask[splitIdx] = 1;
          rdpStack.push(lo, splitIdx, splitIdx, hi);
        }
      }

      // Chain 2: [idxB..n-1, 0]
      const c2Len = n - idxB + 1;
      rdpStack.push(0, c2Len - 1);
      while (rdpStack.length > 0) {
        const hi = rdpStack.pop()!;
        const lo = rdpStack.pop()!;
        if (hi - lo <= 1) continue;
        const ax = lo === c2Len - 1 ? x0 : curX[idxB + lo];
        const ay = lo === c2Len - 1 ? y0 : curY[idxB + lo];
        const bx = hi === c2Len - 1 ? x0 : curX[idxB + hi];
        const by = hi === c2Len - 1 ? y0 : curY[idxB + hi];
        const dx = bx - ax, dy = by - ay;
        const lenSq = dx * dx + dy * dy;
        let maxDistSq = 0;
        let split = lo;
        for (let k = lo + 1; k < hi; k++) {
          const dSq = pointToSegmentDistSq(curX[idxB + k], curY[idxB + k], ax, ay, dx, dy, lenSq);
          if (dSq > maxDistSq) { maxDistSq = dSq; split = k; }
        }
        if (maxDistSq > tolSq) {
          keepMask[idxB + split] = 1;
          rdpStack.push(lo, split, split, hi);
        }
      }

      let kept = 0;
      for (let k = 0; k < n; k++) {
        if (keepMask[k]) {
          curX[kept] = curX[k];
          curY[kept] = curY[k];
          kept++;
        }
      }
      if (kept >= 3) n = kept;
    }

    if (n < 3) continue;

    // Compute signed area and bbox directly from flat arrays
    let areaSum = 0;
    let minX = curX[0], maxX = curX[0], minY = curY[0], maxY = curY[0];
    for (let k = 0; k < n; k++) {
      const ax = curX[k], ay = curY[k];
      const nk = k + 1 < n ? k + 1 : 0;
      areaSum += ax * curY[nk] - curX[nk] * ay;
      if (ax < minX) minX = ax; else if (ax > maxX) maxX = ax;
      if (ay < minY) minY = ay; else if (ay > maxY) maxY = ay;
    }
    const signedArea = areaSum * 0.5;
    const absArea = signedArea < 0 ? -signedArea : signedArea;
    if (absArea < minArea) continue;

    // Materialize Point2D[] ONCE in CCW order for the simplified loop
    const pts = new Array<Point2D>(n);
    if (signedArea >= 0) {
      for (let k = 0; k < n; k++) pts[k] = { x: curX[k], y: curY[k] };
    } else {
      for (let k = 0; k < n; k++) pts[k] = { x: curX[n - 1 - k], y: curY[n - 1 - k] };
    }
    loopInfos.push({ pts, absArea, minX, minY, maxX, maxY });
  }

  // Sort loops by descending area so parents always precede children
  loopInfos.sort((a, b) => b.absArea - a.absArea);

  const nLoops = loopInfos.length;
  const loops: Point2D[][] = new Array(nLoops);
  for (let i = 0; i < nLoops; i++) loops[i] = loopInfos[i].pts;

  const parentIdx = new Int32Array(nLoops).fill(-1);
  const depth = new Int32Array(nLoops).fill(0);

  if (nLoops <= 48) {
    // Small-N fast path: reverse scan j = i-1..0 with bbox pre-filter and immediate break
    for (let i = 0; i < nLoops; i++) {
      const samplePt = loopInfos[i].pts[0];
      const sx = samplePt.x;
      const sy = samplePt.y;
      for (let j = i - 1; j >= 0; j--) {
        const cand = loopInfos[j];
        if (sx < cand.minX || sx > cand.maxX || sy < cand.minY || sy > cand.maxY) continue;
        if (pointInPolygon(samplePt, cand.pts)) {
          parentIdx[i] = j;
          depth[i] = depth[j] + 1;
          break;
        }
      }
    }
  } else {
    // Spatial grid acceleration for high-loop-count layers:
    // Loops are inserted in descending area order, so scanning a grid cell's list
    // in reverse guarantees the first containing loop is the smallest enclosing parent.
    const gridDim = Math.max(8, Math.min(64, Math.ceil(Math.sqrt(nLoops))));
    const invCellW = widthMm > 1e-6 ? gridDim / widthMm : 1;
    const invCellH = heightMm > 1e-6 ? gridDim / heightMm : 1;
    const gridCells: number[][] = Array.from({ length: gridDim * gridDim }, () => []);

    for (let i = 0; i < nLoops; i++) {
      const info = loopInfos[i];
      const samplePt = info.pts[0];
      const sx = samplePt.x;
      const sy = samplePt.y;
      const gx = Math.max(0, Math.min(gridDim - 1, Math.floor(sx * invCellW)));
      const gy = Math.max(0, Math.min(gridDim - 1, Math.floor(sy * invCellH)));
      const bucket = gridCells[gy * gridDim + gx];

      for (let b = bucket.length - 1; b >= 0; b--) {
        const j = bucket[b];
        const cand = loopInfos[j];
        if (sx < cand.minX || sx > cand.maxX || sy < cand.minY || sy > cand.maxY) continue;
        if (pointInPolygon(samplePt, cand.pts)) {
          parentIdx[i] = j;
          depth[i] = depth[j] + 1;
          break;
        }
      }

      // Insert loop i into all grid cells overlapped by its bbox
      const gx0 = Math.max(0, Math.min(gridDim - 1, Math.floor(info.minX * invCellW)));
      const gx1 = Math.max(0, Math.min(gridDim - 1, Math.floor(info.maxX * invCellW)));
      const gy0 = Math.max(0, Math.min(gridDim - 1, Math.floor(info.minY * invCellH)));
      const gy1 = Math.max(0, Math.min(gridDim - 1, Math.floor(info.maxY * invCellH)));
      for (let cy = gy0; cy <= gy1; cy++) {
        const rowOff = cy * gridDim;
        for (let cx = gx0; cx <= gx1; cx++) {
          gridCells[rowOff + cx].push(i);
        }
      }
    }
  }

  const children: number[][] = Array.from({ length: nLoops }, () => []);
  for (let i = 0; i < nLoops; i++) {
    if (parentIdx[i] !== -1) children[parentIdx[i]].push(i);
  }

  return assembleContourPolygons(loops, children, depth, widthMm, heightMm);
}

const STRIP_HOLE_THRESHOLD = 32;
const TARGET_HOLES_PER_STRIP = 20;
const CUT_NUDGE_EPS = 1e-6;

function signedAreaIdx(ring: number[], coords: number[]): number {
  let sum = 0;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ai = ring[j] * 2;
    const bi = ring[i] * 2;
    sum += coords[ai] * coords[bi + 1] - coords[bi] * coords[ai + 1];
  }
  return sum * 0.5;
}

function pointInPolygonIdx(px: number, py: number, ring: number[], coords: number[]): boolean {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = coords[ring[i] * 2];
    const yi = coords[ring[i] * 2 + 1];
    const xj = coords[ring[j] * 2];
    const yj = coords[ring[j] * 2 + 1];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Find a strictly interior point of a CW hole ring (polygon interior is left, hole interior is right). */
function getHoleInteriorPoint(ring: number[], coords: number[]): { x: number; y: number } {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i] * 2;
    const b = ring[(i + 1) % n] * 2;
    const dx = coords[b] - coords[a];
    const dy = coords[b + 1] - coords[a + 1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    const mx = 0.5 * (coords[a] + coords[b]);
    const my = 0.5 * (coords[a + 1] + coords[b + 1]);
    // Right-hand normal points into a CW ring
    const inv = 1 / len;
    const nx = dy * inv;
    const ny = -dx * inv;
    for (const frac of [1e-4, 1e-5, 1e-3]) {
      const eps = Math.min(frac, len * 0.1);
      const tx = mx + nx * eps;
      const ty = my + ny * eps;
      if (pointInPolygonIdx(tx, ty, ring, coords)) {
        return { x: tx, y: ty };
      }
    }
  }
  // Fallback: centroid of ring vertices
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += coords[ring[i] * 2];
    sy += coords[ring[i] * 2 + 1];
  }
  return { x: sx / Math.max(1, n), y: sy / Math.max(1, n) };
}

function nudgeCutAwayFromVertices(yCut: number, sortedYs: Float64Array, minY: number, maxY: number): number {
  const n = sortedYs.length;
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedYs[mid] < yCut) lo = mid + 1;
    else hi = mid;
  }
  const nearBelow = lo > 0 ? Math.abs(yCut - sortedYs[lo - 1]) : Infinity;
  const nearAbove = lo < n ? Math.abs(sortedYs[lo] - yCut) : Infinity;
  if (nearBelow >= CUT_NUDGE_EPS && nearAbove >= CUT_NUDGE_EPS) {
    return yCut;
  }
  // Search outward for the closest gap >= 2 * CUT_NUDGE_EPS
  for (let offset = 0; offset < n; offset++) {
    const upIdx = lo + offset;
    if (upIdx > 0 && upIdx < n) {
      const gap = sortedYs[upIdx] - sortedYs[upIdx - 1];
      if (gap >= CUT_NUDGE_EPS * 2.5) {
        const cand = 0.5 * (sortedYs[upIdx - 1] + sortedYs[upIdx]);
        if (cand > minY + CUT_NUDGE_EPS && cand < maxY - CUT_NUDGE_EPS) return cand;
      }
    }
    const dnIdx = lo - 1 - offset;
    if (dnIdx > 0 && dnIdx < n) {
      const gap = sortedYs[dnIdx] - sortedYs[dnIdx - 1];
      if (gap >= CUT_NUDGE_EPS * 2.5) {
        const cand = 0.5 * (sortedYs[dnIdx - 1] + sortedYs[dnIdx]);
        if (cand > minY + CUT_NUDGE_EPS && cand < maxY - CUT_NUDGE_EPS) return cand;
      }
    }
  }
  return yCut;
}

interface CutCrossing {
  x: number;
  vIdx: number;
  /** 0 = DOWN (above -> below), 1 = UP (below -> above) */
  dir: 0 | 1;
}

function triangulateLeafRings(
  rings: number[][],
  coords: number[],
  outIndices: number[]
): void {
  const outers: Array<{ ring: number[]; area: number; minX: number; maxX: number; minY: number; maxY: number }> = [];
  const holes: number[][] = [];

  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    if (ring.length < 3) continue;
    const area = signedAreaIdx(ring, coords);
    if (area > 1e-12) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < ring.length; i++) {
        const x = coords[ring[i] * 2];
        const y = coords[ring[i] * 2 + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      outers.push({ ring, area, minX, maxX, minY, maxY });
    } else if (area < -1e-12) {
      holes.push(ring);
    }
  }

  if (outers.length === 0) return;

  const emitSingle = (outerRing: number[], assignedHoles: number[][]) => {
    const localCoords: number[] = [];
    const globalMap: number[] = [];
    const holeIndices: number[] = [];
    for (let i = 0; i < outerRing.length; i++) {
      const gi = outerRing[i];
      globalMap.push(gi);
      localCoords.push(coords[gi * 2], coords[gi * 2 + 1]);
    }
    for (let h = 0; h < assignedHoles.length; h++) {
      const hr = assignedHoles[h];
      if (hr.length < 3) continue;
      holeIndices.push(globalMap.length);
      for (let i = 0; i < hr.length; i++) {
        const gi = hr[i];
        globalMap.push(gi);
        localCoords.push(coords[gi * 2], coords[gi * 2 + 1]);
      }
    }
    const tris = earcut(localCoords, holeIndices.length > 0 ? holeIndices : undefined, 2);
    for (let i = 0; i < tris.length; i++) {
      outIndices.push(globalMap[tris[i]]);
    }
  };

  if (outers.length === 1) {
    emitSingle(outers[0].ring, holes);
    return;
  }

  // Sort smallest area first so nested islands match their immediate containing outer ring
  outers.sort((a, b) => a.area - b.area);
  const holesByOuter: number[][][] = outers.map(() => []);

  for (let h = 0; h < holes.length; h++) {
    const hr = holes[h];
    const pt = getHoleInteriorPoint(hr, coords);
    for (let o = 0; o < outers.length; o++) {
      const cand = outers[o];
      if (pt.x < cand.minX - 1e-9 || pt.x > cand.maxX + 1e-9 || pt.y < cand.minY - 1e-9 || pt.y > cand.maxY + 1e-9) {
        continue;
      }
      if (pointInPolygonIdx(pt.x, pt.y, cand.ring, coords)) {
        holesByOuter[o].push(hr);
        break;
      }
    }
  }

  for (let o = 0; o < outers.length; o++) {
    emitSingle(outers[o].ring, holesByOuter[o]);
  }
}

function splitAndTriangulateStrips(
  rings: number[][],
  cuts: number[],
  cLo: number,
  cHi: number,
  coords: number[],
  steinerSources: Array<[number, number, number]>,
  outIndices: number[]
): boolean {
  if (rings.length === 0) return true;
  if (cLo >= cHi) {
    triangulateLeafRings(rings, coords, outIndices);
    return true;
  }

  const mid = (cLo + cHi) >>> 1;
  const yCut = cuts[mid];

  const belowRings: number[][] = [];
  const aboveRings: number[][] = [];
  const crossings: CutCrossing[] = [];
  // Below chains start at a DOWN crossing (vIdx) and end at an UP crossing (vIdx)
  const belowChainByStart = new Map<number, number[]>();
  // Above chains start at an UP crossing (vIdx) and end at a DOWN crossing (vIdx)
  const aboveChainByStart = new Map<number, number[]>();

  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    const n = ring.length;
    if (n < 3) continue;

    let hasBelow = false;
    let hasAbove = false;
    for (let i = 0; i < n; i++) {
      const y = coords[ring[i] * 2 + 1];
      if (y < yCut) hasBelow = true;
      else hasAbove = true;
    }

    if (!hasBelow) {
      aboveRings.push(ring);
      continue;
    }
    if (!hasAbove) {
      belowRings.push(ring);
      continue;
    }

    // Ring crosses yCut: split into alternating below/above open chains between crossings
    // Find first crossing edge so we start cleanly at a crossing
    let firstCrossIdx = -1;
    for (let i = 0; i < n; i++) {
      const u = ring[i];
      const v = ring[(i + 1) % n];
      if ((coords[u * 2 + 1] < yCut) !== (coords[v * 2 + 1] < yCut)) {
        firstCrossIdx = i;
        break;
      }
    }
    if (firstCrossIdx === -1) continue;

    let curChain: number[] = [];
    let curSideBelow = false;
    let firstStartVIdx = -1;

    for (let step = 0; step < n; step++) {
      const i = (firstCrossIdx + step) % n;
      const u = ring[i];
      const v = ring[(i + 1) % n];
      const yu = coords[u * 2 + 1];
      const yv = coords[v * 2 + 1];
      const uBelow = yu < yCut;
      const vBelow = yv < yCut;

      if (step > 0) {
        curChain.push(u);
      }

      if (uBelow !== vBelow) {
        const t = (yCut - yu) / (yv - yu);
        const ix = coords[u * 2] + t * (coords[v * 2] - coords[u * 2]);
        const sIdx = coords.length / 2;
        coords.push(ix, yCut);
        steinerSources.push([u, v, t]);
        const dir: 0 | 1 = uBelow ? 1 : 0; // below->above is UP (1), above->below is DOWN (0)
        crossings.push({ x: ix, vIdx: sIdx, dir });

        if (step === 0) {
          firstStartVIdx = sIdx;
          curSideBelow = vBelow;
          curChain = [sIdx];
        } else {
          curChain.push(sIdx);
          if (curSideBelow) {
            belowChainByStart.set(curChain[0], curChain);
          } else {
            aboveChainByStart.set(curChain[0], curChain);
          }
          curSideBelow = vBelow;
          curChain = [sIdx];
        }
      }
    }

    // Close the final chain through ring[firstCrossIdx] back to firstStartVIdx
    if (firstStartVIdx !== -1) {
      curChain.push(ring[firstCrossIdx]);
      curChain.push(firstStartVIdx);
      if (curSideBelow) {
        belowChainByStart.set(curChain[0], curChain);
      } else {
        aboveChainByStart.set(curChain[0], curChain);
      }
    }
  }

  if (crossings.length > 0) {
    if ((crossings.length & 1) !== 0) return false;

    crossings.sort((a, b) => a.x - b.x);

    // Resolve equal-x ties (e.g. holes touching x=0 or x=widthMm) by alternating DOWN (even) / UP (odd)
    const tieEps = 1e-10;
    let i = 0;
    while (i < crossings.length) {
      let j = i + 1;
      while (j < crossings.length && crossings[j].x - crossings[i].x <= tieEps) j++;
      if (j - i > 1) {
        for (let k = i; k < j; k++) {
          const wantDir: 0 | 1 = (k & 1) === 0 ? 0 : 1;
          if (crossings[k].dir !== wantDir) {
            let swapIdx = -1;
            for (let m = k + 1; m < j; m++) {
              if (crossings[m].dir === wantDir) {
                swapIdx = m;
                break;
              }
            }
            if (swapIdx === -1) return false;
            const tmp = crossings[k];
            crossings[k] = crossings[swapIdx];
            crossings[swapIdx] = tmp;
          }
        }
      }
      i = j;
    }

    // Verify strict DOWN/UP alternation along yCut
    const belowJump = new Map<number, number>(); // UP vIdx -> paired DOWN vIdx
    const aboveJump = new Map<number, number>(); // DOWN vIdx -> paired UP vIdx
    for (let k = 0; k < crossings.length; k += 2) {
      const cDown = crossings[k];
      const cUp = crossings[k + 1];
      if (cDown.dir !== 0 || cUp.dir !== 1) return false;
      belowJump.set(cUp.vIdx, cDown.vIdx);
      aboveJump.set(cDown.vIdx, cUp.vIdx);
    }

    // Stitch closed below rings
    const visitedBelow = new Set<number>();
    for (const startDown of belowChainByStart.keys()) {
      if (visitedBelow.has(startDown)) continue;
      const loop: number[] = [];
      let cur = startDown;
      let guard = 0;
      const maxSteps = belowChainByStart.size + 1;
      while (!visitedBelow.has(cur)) {
        if (++guard > maxSteps) return false;
        visitedBelow.add(cur);
        const chain = belowChainByStart.get(cur);
        if (!chain) return false;
        for (let p = 0; p < chain.length; p++) {
          loop.push(chain[p]);
        }
        const endUp = chain[chain.length - 1];
        const nextDown = belowJump.get(endUp);
        if (nextDown === undefined) return false;
        cur = nextDown;
      }
      if (cur !== startDown) return false;
      if (loop.length >= 3) belowRings.push(loop);
    }

    // Stitch closed above rings
    const visitedAbove = new Set<number>();
    for (const startUp of aboveChainByStart.keys()) {
      if (visitedAbove.has(startUp)) continue;
      const loop: number[] = [];
      let cur = startUp;
      let guard = 0;
      const maxSteps = aboveChainByStart.size + 1;
      while (!visitedAbove.has(cur)) {
        if (++guard > maxSteps) return false;
        visitedAbove.add(cur);
        const chain = aboveChainByStart.get(cur);
        if (!chain) return false;
        for (let p = 0; p < chain.length; p++) {
          loop.push(chain[p]);
        }
        const endDown = chain[chain.length - 1];
        const nextUp = aboveJump.get(endDown);
        if (nextUp === undefined) return false;
        cur = nextUp;
      }
      if (cur !== startUp) return false;
      if (loop.length >= 3) aboveRings.push(loop);
    }
  }

  return (
    splitAndTriangulateStrips(belowRings, cuts, cLo, mid, coords, steinerSources, outIndices) &&
    splitAndTriangulateStrips(aboveRings, cuts, mid + 1, cHi, coords, steinerSources, outIndices)
  );
}

/**
 * Triangulate a 2D polygon with optional holes using `earcut`.
 * For polygons with >= 32 holes, partitions into horizontal strips before calling `earcut`
 * to eliminate quadratic O(H * V) hole-bridging while sharing exact cut-line Steiner vertices
 * across adjacent strips (zero T-junctions).
 * Returns flat vertex list `[x0, y0, ...]` and triangle index triples `[a, b, c, ...]`.
 */
export function triangulatePolyWithHoles(
  outer: Point2D[],
  holes: Point2D[][]
): { coords: number[]; indices: number[]; steinerSources?: Array<[number, number, number]> } {
  const coords: number[] = [];
  const holeIndices: number[] = [];

  for (const p of outer) {
    coords.push(p.x, p.y);
  }

  let validHoleCount = 0;
  for (const hole of holes) {
    if (hole.length < 3) continue;
    holeIndices.push(coords.length / 2);
    for (const p of hole) {
      coords.push(p.x, p.y);
    }
    validHoleCount++;
  }

  if (validHoleCount < STRIP_HOLE_THRESHOLD || outer.length < 3) {
    const indices = earcut(coords, holeIndices.length > 0 ? holeIndices : undefined, 2);
    return { coords, indices };
  }

  // Build index rings (outer CCW, holes CW) and collect hole Y-centroids
  const baseCoordLen = coords.length;
  const outerRing: number[] = new Array(outer.length);
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < outer.length; i++) {
    outerRing[i] = i;
    const y = outer[i].y;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (signedAreaIdx(outerRing, coords) < 0) outerRing.reverse();

  const rings: number[][] = [outerRing];
  const holeCentroidYs = new Float64Array(validHoleCount);
  let hIdx = 0;
  let vCursor = outer.length;
  for (const hole of holes) {
    if (hole.length < 3) continue;
    const hr: number[] = new Array(hole.length);
    let sy = 0;
    for (let i = 0; i < hole.length; i++) {
      hr[i] = vCursor++;
      const y = hole[i].y;
      sy += y;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (signedAreaIdx(hr, coords) > 0) hr.reverse();
    rings.push(hr);
    holeCentroidYs[hIdx++] = sy / hole.length;
  }

  holeCentroidYs.sort();

  const numStrips = Math.max(2, Math.round(validHoleCount / TARGET_HOLES_PER_STRIP));
  const totalVerts = coords.length / 2;
  const sortedYs = new Float64Array(totalVerts);
  for (let i = 0; i < totalVerts; i++) {
    sortedYs[i] = coords[i * 2 + 1];
  }
  sortedYs.sort();

  const cuts: number[] = [];
  for (let s = 1; s < numStrips; s++) {
    const qIdx = Math.min(validHoleCount - 1, Math.floor((s * validHoleCount) / numStrips));
    const rawCut = holeCentroidYs[qIdx];
    const nudged = nudgeCutAwayFromVertices(rawCut, sortedYs, minY, maxY);
    if (
      nudged > minY + CUT_NUDGE_EPS &&
      nudged < maxY - CUT_NUDGE_EPS &&
      (cuts.length === 0 || nudged - cuts[cuts.length - 1] > CUT_NUDGE_EPS * 4)
    ) {
      cuts.push(nudged);
    }
  }

  if (cuts.length === 0) {
    const indices = earcut(coords, holeIndices, 2);
    return { coords, indices };
  }

  const steinerSources: Array<[number, number, number]> = [];
  const outIndices: number[] = [];
  const ok = splitAndTriangulateStrips(rings, cuts, 0, cuts.length, coords, steinerSources, outIndices);
  if (ok) {
    return {
      coords,
      indices: outIndices,
      steinerSources: steinerSources.length > 0 ? steinerSources : undefined,
    };
  }

  // Safe fallback to single-call earcut on degenerate inputs
  coords.length = baseCoordLen;
  const indices = earcut(coords, holeIndices, 2);
  return { coords, indices };
}

function loopsToSvgPath(poly: PolyWithHoles, heightMm: number): string {
  const fmt = (n: number) => Number(n.toFixed(2)).toString();
  const parts: string[] = [];

  const appendLoop = (pts: Point2D[]) => {
    if (pts.length < 3) return;
    parts.push(`M${fmt(pts[0].x)},${fmt(heightMm - pts[0].y)}`);
    for (let i = 1; i < pts.length; i++) {
      parts.push(`L${fmt(pts[i].x)},${fmt(heightMm - pts[i].y)}`);
    }
    parts.push('Z');
  };

  appendLoop(poly.outer);
  for (const hole of poly.holes) appendLoop(hole);
  return parts.join('');
}

/**
 * Build a clean standalone layered SVG string for a panel using the exact same
 * smoothed vector contours that drive the `.3MF` extrusion.
 */
export function buildLayeredSvgString(
  processed: ProcessedPanel,
  filament: FilamentConfig,
  options: { smoothIterations?: number; simplifyToleranceMm?: number } = {}
): string {
  const curve = getActiveCurve(filament);
  const totalDetail = getTotalDetailLayers(filament);
  const field =
    processed.floatLayerGrid && processed.floatLayerGrid.length === processed.cols * processed.rows
      ? processed.floatLayerGrid
      : Float32Array.from(processed.layerGrid);

  const w = processed.widthMm;
  const h = processed.heightMm;
  const layersXml: string[] = [];

  for (let k = 1; k <= totalDetail; k++) {
    const contours = extractContoursAtThreshold(
      field,
      processed.cols,
      processed.rows,
      w,
      h,
      k - 0.5,
      {
        smoothIterations: options.smoothIterations ?? filament.curveSmoothing,
        simplifyToleranceMm: options.simplifyToleranceMm ?? 0.08,
      }
    );
    if (contours.whitePolys.length === 0) continue;

    const shade = Math.round((curve[k] ?? k / totalDetail) * 255);
    const hex = shade.toString(16).padStart(2, '0');
    const color = `#${hex}${hex}${hex}`;

    const d = contours.whitePolys.map((p) => loopsToSvgPath(p, h)).join(' ');
    layersXml.push(
      `  <g id="layer_${k}" data-z-mm="${(k * filament.layerHeightMm).toFixed(2)}">
    <path d="${d}" fill="${color}" fill-rule="evenodd"/>
  </g>`
    );
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w.toFixed(2)} ${h.toFixed(2)}" width="${w.toFixed(2)}mm" height="${h.toFixed(2)}mm">
  <title>PanelForge Panel ${processed.id}</title>
  <rect x="0" y="0" width="${w.toFixed(2)}" height="${h.toFixed(2)}" fill="#08090c"/>
${layersXml.join('\n')}
</svg>`;
}
