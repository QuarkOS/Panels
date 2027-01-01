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
export function pointInPolygon(pt: Point2D, poly: Point2D[]): boolean {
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

/**
 * Chaikin corner-cutting curve smoothing for closed polylines.
 * Pins any vertex sitting on the panel perimeter so outer borders and seams stay straight.
 */
export function smoothClosedPolygon(
  pts: Point2D[],
  iterations: number,
  widthMm: number,
  heightMm: number
): Point2D[] {
  if (iterations <= 0 || pts.length < 3) return pts;
  const eps = 1e-3;
  const isPinned = (p: Point2D) =>
    p.x <= eps || p.x >= widthMm - eps || p.y <= eps || p.y >= heightMm - eps;

  let current = pts;
  for (let it = 0; it < iterations; it++) {
    const next: Point2D[] = [];
    const n = current.length;
    for (let i = 0; i < n; i++) {
      const a = current[i];
      const b = current[(i + 1) % n];
      const aPin = isPinned(a);
      const bPin = isPinned(b);
      if (aPin && bPin) {
        next.push(a);
      } else if (aPin) {
        next.push(a);
        next.push({ x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y });
      } else if (bPin) {
        next.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y });
      } else {
        next.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y });
        next.push({ x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y });
      }
    }
    current = next;
  }
  return current;
}

function perpDistance(pt: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(pt.x - a.x, pt.y - a.y);
  const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
  return Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
}

function rdpOpen(pts: Point2D[], tol: number): Point2D[] {
  if (pts.length <= 2) return pts;
  let maxDist = 0;
  let splitIdx = 0;
  const a = pts[0];
  const b = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = perpDistance(pts[i], a, b);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }
  if (maxDist > tol) {
    const left = rdpOpen(pts.slice(0, splitIdx + 1), tol);
    const right = rdpOpen(pts.slice(splitIdx), tol);
    return [...left.slice(0, -1), ...right];
  }
  return [a, b];
}

/** Ramer-Douglas-Peucker simplification for closed polylines. */
export function simplifyClosedPolygon(pts: Point2D[], tol: number): Point2D[] {
  if (tol <= 0 || pts.length <= 6) return pts;
  // Split at the two farthest-apart points to avoid seam artifacts
  let idxB = 1;
  let maxD = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[0].x, pts[i].y - pts[0].y);
    if (d > maxD) {
      maxD = d;
      idxB = i;
    }
  }
  const chain1 = pts.slice(0, idxB + 1);
  const chain2 = [...pts.slice(idxB), pts[0]];
  const s1 = rdpOpen(chain1, tol);
  const s2 = rdpOpen(chain2, tol);
  const out = [...s1.slice(0, -1), ...s2.slice(0, -1)];
  return out.length >= 3 ? out : pts;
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

    const whitePolys: PolyWithHoles[] = [];
    const blackPolys: PolyWithHoles[] = [];
    for (let i = 0; i < numLoops; i++) {
      if (depth[i] % 2 === 0) {
        whitePolys.push({
          outer: loops[i],
          holes: children[i].map((ci) => [...loops[ci]].reverse()),
        });
      } else {
        blackPolys.push({
          outer: loops[i],
          holes: children[i].map((ci) => [...loops[ci]].reverse()),
        });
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

  const cellW = widthMm / Math.max(1, cols - 1);
  const cellH = heightMm / Math.max(1, rows - 1);

  const pCols = cols + 2;
  const pRows = rows + 2;
  const padded = new Float32Array(pCols * pRows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      padded[(r + 1) * pCols + (c + 1)] = field[r * cols + c];
    }
  }
  const clampX = (pc: number) =>
    customX ? customX[Math.max(0, Math.min(cols - 1, pc - 1))] : Math.max(0, Math.min(widthMm, (pc - 1) * cellW));
  const clampY = (pr: number) =>
    customY ? customY[Math.max(0, Math.min(rows - 1, pr - 1))] : Math.max(0, Math.min(heightMm, (rows - pr) * cellH));

  // Marching squares directed edge segments (right-hand rule: inside >= threshold is on LEFT)
  interface Seg {
    a: Point2D;
    b: Point2D;
  }
  const segs: Seg[] = [];

  const interp = (p1: Point2D, v1: number, p2: Point2D, v2: number): Point2D => {
    const dv = v2 - v1;
    const t = Math.abs(dv) < 1e-7 ? 0.5 : Math.max(0, Math.min(1, (threshold - v1) / dv));
    return { x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t };
  };

  for (let pr = 0; pr < pRows - 1; pr++) {
    const yTop = clampY(pr);
    const yBot = clampY(pr + 1);
    for (let pc = 0; pc < pCols - 1; pc++) {
      const xL = clampX(pc);
      const xR = clampX(pc + 1);

      const vTL = padded[pr * pCols + pc];
      const vTR = padded[pr * pCols + pc + 1];
      const vBR = padded[(pr + 1) * pCols + pc + 1];
      const vBL = padded[(pr + 1) * pCols + pc];

      const mask =
        (vBL >= threshold ? 1 : 0) |
        (vBR >= threshold ? 2 : 0) |
        (vTR >= threshold ? 4 : 0) |
        (vTL >= threshold ? 8 : 0);

      if (mask === 0 || mask === 15) continue;

      const pBL = { x: xL, y: yBot };
      const pBR = { x: xR, y: yBot };
      const pTR = { x: xR, y: yTop };
      const pTL = { x: xL, y: yTop };

      // Edge midpoints interpolated at threshold
      const eB = interp(pBL, vBL, pBR, vBR); // bottom edge
      const eR = interp(pBR, vBR, pTR, vTR); // right edge
      const eT = interp(pTL, vTL, pTR, vTR); // top edge
      const eL = interp(pBL, vBL, pTL, vTL); // left edge

      // Emit directed segments with >= threshold on the LEFT (CCW around white regions)
      switch (mask) {
        case 1:  segs.push({ a: eL, b: eB }); break;
        case 2:  segs.push({ a: eB, b: eR }); break;
        case 3:  segs.push({ a: eL, b: eR }); break;
        case 4:  segs.push({ a: eR, b: eT }); break;
        case 5: {
          const avg = 0.25 * (vTL + vTR + vBR + vBL);
          if (avg >= threshold) {
            segs.push({ a: eL, b: eT }, { a: eR, b: eB });
          } else {
            segs.push({ a: eL, b: eB }, { a: eR, b: eT });
          }
          break;
        }
        case 6:  segs.push({ a: eB, b: eT }); break;
        case 7:  segs.push({ a: eL, b: eT }); break;
        case 8:  segs.push({ a: eT, b: eL }); break;
        case 9:  segs.push({ a: eT, b: eB }); break;
        case 10: {
          const avg = 0.25 * (vTL + vTR + vBR + vBL);
          if (avg >= threshold) {
            segs.push({ a: eB, b: eL }, { a: eT, b: eR });
          } else {
            segs.push({ a: eB, b: eR }, { a: eT, b: eL });
          }
          break;
        }
        case 11: segs.push({ a: eT, b: eR }); break;
        case 12: segs.push({ a: eR, b: eL }); break;
        case 13: segs.push({ a: eR, b: eB }); break;
        case 14: segs.push({ a: eB, b: eL }); break;
      }
    }
  }

  // Chain segments into closed loops by snapped endpoint key (1e-4 mm = 0.1 micron)
  const ptKey = (p: Point2D) => `${Math.round(p.x * 10000)},${Math.round(p.y * 10000)}`;
  const adj = new Map<string, number[]>();
  for (let i = 0; i < segs.length; i++) {
    const k = ptKey(segs[i].a);
    const list = adj.get(k);
    if (list) list.push(i);
    else adj.set(k, [i]);
  }

  const used = new Uint8Array(segs.length);
  const rawLoops: Point2D[][] = [];

  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    const loop: Point2D[] = [];
    let curIdx: number | undefined = i;
    let safety = 0;
    while (curIdx !== undefined && !used[curIdx] && safety++ < segs.length + 2) {
      used[curIdx] = 1;
      const seg = segs[curIdx];
      loop.push(seg.a);
      const nextList = adj.get(ptKey(seg.b));
      curIdx = undefined;
      if (nextList) {
        for (const ni of nextList) {
          if (!used[ni]) {
            curIdx = ni;
            break;
          }
        }
      }
    }
    if (loop.length >= 3) {
      rawLoops.push(loop);
    }
  }

  // Smooth (Chaikin), simplify (RDP), and discard tiny sub-pixel specks
  const minArea = Math.max(0.02, 0.25 * cellW * cellH);
  const loops: Point2D[][] = [];
  for (const raw of rawLoops) {
    const smoothed = smoothClosedPolygon(raw, smoothIterations, widthMm, heightMm);
    const simplified = simplifyClosedPolygon(smoothed, simplifyTol);
    const area = Math.abs(signedPolygonArea(simplified));
    if (simplified.length >= 3 && area >= minArea) {
      loops.push(ensureWinding(simplified, true));
    }
  }

  // Sort loops by descending area so parents always precede children
  loops.sort((a, b) => Math.abs(signedPolygonArea(b)) - Math.abs(signedPolygonArea(a)));

  const parentIdx = new Int32Array(loops.length).fill(-1);
  const depth = new Int32Array(loops.length).fill(0);

  for (let i = 0; i < loops.length; i++) {
    const samplePt = loops[i][0];
    let bestParent = -1;
    let bestArea = Infinity;
    for (let j = 0; j < i; j++) {
      const aJ = Math.abs(signedPolygonArea(loops[j]));
      if (aJ < bestArea && pointInPolygon(samplePt, loops[j])) {
        bestArea = aJ;
        bestParent = j;
      }
    }
    if (bestParent !== -1) {
      parentIdx[i] = bestParent;
      depth[i] = depth[bestParent] + 1;
    }
  }

  const children: number[][] = Array.from({ length: loops.length }, () => []);
  for (let i = 0; i < loops.length; i++) {
    if (parentIdx[i] !== -1) children[parentIdx[i]].push(i);
  }

  const whitePolys: PolyWithHoles[] = [];
  const blackPolys: PolyWithHoles[] = [];

  // Depth 0, 2, 4... are White outer loops with immediate odd-depth children as holes
  for (let i = 0; i < loops.length; i++) {
    if (depth[i] % 2 === 0) {
      whitePolys.push({
        outer: ensureWinding(loops[i], true),
        holes: children[i].map((ci) => ensureWinding(loops[ci], false)),
      });
    } else {
      // Odd-depth loops are Black islands inside White holes
      blackPolys.push({
        outer: ensureWinding(loops[i], true),
        holes: children[i].map((ci) => ensureWinding(loops[ci], false)),
      });
    }
  }

  // Full panel rectangle minus depth-0 White loops forms the outer Black surround
  const panelRect: Point2D[] = [
    { x: 0, y: 0 },
    { x: widthMm, y: 0 },
    { x: widthMm, y: heightMm },
    { x: 0, y: heightMm },
  ];
  const topLevelHoles: Point2D[][] = [];
  for (let i = 0; i < loops.length; i++) {
    if (depth[i] === 0) {
      topLevelHoles.push(ensureWinding(loops[i], false));
    }
  }
  blackPolys.unshift({ outer: panelRect, holes: topLevelHoles });

  return { whitePolys, blackPolys, loops };
}

/**
 * Triangulate a 2D polygon with optional holes using `earcut`.
 * Returns flat vertex list `[x0, y0, ...]` and triangle index triples `[a, b, c, ...]`.
 */
export function triangulatePolyWithHoles(
  outer: Point2D[],
  holes: Point2D[][]
): { coords: number[]; indices: number[] } {
  const coords: number[] = [];
  const holeIndices: number[] = [];

  for (const p of outer) {
    coords.push(p.x, p.y);
  }
  for (const hole of holes) {
    if (hole.length < 3) continue;
    holeIndices.push(coords.length / 2);
    for (const p of hole) {
      coords.push(p.x, p.y);
    }
  }

  const indices = earcut(coords, holeIndices.length > 0 ? holeIndices : undefined, 2);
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
