import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const OUT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(OUT_DIR, '..', '..');
const TMP_DIR = '/tmp/panels_keystone_v2_tmp';
const MESH_DIR = path.join(TMP_DIR, 'meshes');
const RAW_RGBA_PATH = path.join(TMP_DIR, 'artwork_0.4mm.rgba');
const PLAN_PATH = path.join(OUT_DIR, 'layout_plan.json');

const WALL_W_MM = 880;
const WALL_H_MM = 1080;
const COLS = 4;
const ROWS = 6;
const RES_MM = 0.4;
const GRID_COLS = Math.round(WALL_W_MM / RES_MM) + 1;
const GRID_ROWS = Math.round(WALL_H_MM / RES_MM) + 1;

function writeMeshBin(filePath, mesh) {
  const v = mesh.vertices;
  const t = mesh.triangles;
  const nV = v.length / 3;
  const nT = t.length / 3;
  const header = Buffer.alloc(8);
  header.writeUInt32LE(nV, 0);
  header.writeUInt32LE(nT, 4);
  const vBuf = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  const tBuf = Buffer.from(t.buffer, t.byteOffset, t.byteLength);
  fs.writeFileSync(filePath, Buffer.concat([header, vBuf, tBuf]));
}

function auditMesh(mesh) {
  const v = mesh.vertices;
  const t = mesh.triangles;
  const edgeCounts = new Map();
  let nanOrInf = 0;
  let degenerate = 0;
  let signedVol = 0;
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  for (let i = 0; i < v.length; i += 3) {
    const x = v[i], y = v[i + 1], z = v[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      nanOrInf++;
      continue;
    }
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  for (let i = 0; i < t.length; i += 3) {
    const a = t[i], b = t[i + 1], c = t[i + 2];
    const ax = v[a * 3], ay = v[a * 3 + 1], az = v[a * 3 + 2];
    const bx = v[b * 3], by = v[b * 3 + 1], bz = v[b * 3 + 2];
    const cx = v[c * 3], cy = v[c * 3 + 1], cz = v[c * 3 + 2];
    const crx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const cry = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const crz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.hypot(crx, cry, crz) <= 1e-10) degenerate++;
    signedVol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
    for (const [u, w] of [[a, b], [b, c], [c, a]]) {
      const k = `${u}>${w}`;
      edgeCounts.set(k, (edgeCounts.get(k) || 0) + 1);
    }
  }

  let nonManifold = 0;
  let boundary = 0;
  for (const [k, cnt] of edgeCounts.entries()) {
    if (cnt !== 1) nonManifold++;
    const [u, w] = k.split('>');
    if (!edgeCounts.has(`${w}>${u}`)) boundary++;
  }

  return {
    vertices: v.length / 3,
    triangles: t.length / 3,
    nan_or_inf: nanOrInf,
    degenerate,
    non_manifold: nonManifold,
    boundary,
    volume_mm3: Number(signedVol.toFixed(4)),
    bounds_mm: {
      min_x: Number(minX.toFixed(4)),
      max_x: Number(maxX.toFixed(4)),
      min_y: Number(minY.toFixed(4)),
      max_y: Number(maxY.toFixed(4)),
      min_z: Number(minZ.toFixed(4)),
      max_z: Number(maxZ.toFixed(4)),
      span_x: Number((maxX - minX).toFixed(4)),
      span_y: Number((maxY - minY).toFixed(4)),
    },
  };
}

function extractBackingSlab(mesh, detailZ) {
  const v = mesh.vertices;
  const t = mesh.triangles;
  const outV = [];
  const outT = [];
  const vmap = new Map();
  const mapV = (idx) => {
    const existing = vmap.get(idx);
    if (existing !== undefined) return existing;
    const ni = outV.length / 3;
    vmap.set(idx, ni);
    outV.push(v[idx * 3], v[idx * 3 + 1], v[idx * 3 + 2]);
    return ni;
  };
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i], b = t[i + 1], c = t[i + 2];
    const az = v[a * 3 + 2], bz = v[b * 3 + 2], cz = v[c * 3 + 2];
    if (az >= detailZ - 1e-4 && bz >= detailZ - 1e-4 && cz >= detailZ - 1e-4) {
      if (az <= detailZ + 1e-4 && bz <= detailZ + 1e-4 && cz <= detailZ + 1e-4) {
        const ax = v[a * 3], ay = v[a * 3 + 1];
        const bx = v[b * 3], by = v[b * 3 + 1];
        const cx = v[c * 3], cy = v[c * 3 + 1];
        const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        if (nz > 0) continue;
      }
      outT.push(mapV(a), mapV(b), mapV(c));
    }
  }
  return { vertices: new Float32Array(outV), triangles: new Uint32Array(outT) };
}

function computeSlotPositions(seamLen, spanPerp, hasOppSeam, hasPerpSeamPair, minSpan, adjStart, adjEnd, clr, mesh3mf) {
  const baseLen = mesh3mf.TAB_HOOK_SLOT_LEN_MM;
  const limitLen = hasOppSeam
    ? spanPerp < 46 ? spanPerp * 0.38 : baseLen
    : spanPerp < 32 ? spanPerp * 0.65 : baseLen;
  const perpCap = hasPerpSeamPair && minSpan < 70 ? Math.max(6.0, minSpan * 0.25) : baseLen;
  const lenScale = Math.min(1, Math.max(0.25, Math.min(limitLen, perpCap) / baseLen));
  const wScale = seamLen < 28 ? seamLen / 28 : 1;
  const wRecess = (mesh3mf.TAB_HOOK_OUTER_HALF_W_MM + clr + 0.1) * wScale;
  const uEnd = mesh3mf.TAB_HOOK_SLOT_LEN_MM * lenScale;
  const bossHalfW = wRecess + 2.0;
  const bossDepthU = Math.min(spanPerp * (hasOppSeam ? 0.44 : 0.72), uEnd + 2.0);
  const halfKeep = bossHalfW;
  const cornerMargin = bossDepthU + bossHalfW + 1.2;
  const minPos = adjStart ? cornerMargin : halfKeep + 0.5;
  const maxPos = adjEnd ? seamLen - cornerMargin : seamLen - halfKeep - 0.5;
  const rawList = mesh3mf.getPocketPositionsAlongSeam(seamLen);
  const placed = [];
  for (const rawPos of rawList) {
    if (maxPos < minPos) break;
    const pos = Math.max(minPos, Math.min(maxPos, rawPos));
    if (placed.every((p) => Math.abs(pos - p) >= halfKeep * 2 + 1.5)) {
      placed.push(pos);
    }
  }
  return placed;
}

function measurePr18Features(slabMesh, w, h, hasBot, hasTop, hasLeft, hasRight, slabTopZ, bossTopZ, slotPosBot, regPosBot, mesh3mf) {
  const v = slabMesh.vertices;
  let maleShiplapMaxOverhang = 0;
  let femaleShiplapMaxRecess = 0;
  let maleLugPeakOverhang = 0;
  let maleLugTopOverhang = 0;
  let femaleSocketPeakRecess = 0;
  let femaleSocketTopRecess = 0;
  let midThroatHalfW = Infinity;
  let topThroatHalfW = Infinity;
  let midSlotEndU = 0;
  let topSlotEndU = 0;

  const regX = hasBot && regPosBot.length > 0 ? regPosBot[0] : null;
  const slotX = hasBot && slotPosBot.length > 0 ? slotPosBot[0] : null;
  const zLeadStart = bossTopZ - mesh3mf.TAB_SLOT_LEAD_IN_MM;

  for (let i = 0; i < v.length; i += 3) {
    const x = v[i], y = v[i + 1], z = v[i + 2];
    if (hasBot) {
      const prot = -y;
      if (Math.abs(z - slabTopZ) < 1e-3 && prot > maleShiplapMaxOverhang) {
        maleShiplapMaxOverhang = prot;
      }
      if (regX !== null && Math.abs(x - regX) <= 2.2 && z > 0.8) {
        if (prot > maleLugPeakOverhang) maleLugPeakOverhang = prot;
        if (Math.abs(z - slabTopZ) < 1e-3 && prot > maleLugTopOverhang) maleLugTopOverhang = prot;
      }
      if (slotX !== null && Math.abs(x - slotX) <= 4.5 && y > 1.0 && y < 12.0) {
        const dx = Math.abs(x - slotX);
        if (Math.abs(z - zLeadStart) < 0.02 && dx > 1.5 && dx < midThroatHalfW) midThroatHalfW = dx;
        if (Math.abs(z - bossTopZ) < 0.02 && dx > 1.5 && dx < topThroatHalfW) topThroatHalfW = dx;
      }
      if (slotX !== null && Math.abs(x - slotX) <= 3.6 && y > 15.0 && y < 20.0) {
        if (Math.abs(z - zLeadStart) < 0.02 && y > midSlotEndU) midSlotEndU = y;
        if (Math.abs(z - bossTopZ) < 0.02 && y > topSlotEndU) topSlotEndU = y;
      }
    }
    if (hasTop) {
      const rec = h - y;
      if (Math.abs(z - slabTopZ) < 1e-3 && rec > 0 && rec < 5.0 && rec > femaleShiplapMaxRecess) {
        femaleShiplapMaxRecess = rec;
      }
      if (regX !== null && Math.abs(x - regX) <= 2.35 && z > 0.8 && rec < 5.0) {
        if (rec > femaleSocketPeakRecess) femaleSocketPeakRecess = rec;
        if (Math.abs(z - slabTopZ) < 1e-3 && rec > femaleSocketTopRecess) femaleSocketTopRecess = rec;
      }
    }
  }

  return {
    male_shiplap_overhang_mm: Number(maleShiplapMaxOverhang.toFixed(4)),
    female_shiplap_recess_mm: Number(femaleShiplapMaxRecess.toFixed(4)),
    male_lug_peak_mm: Number(maleLugPeakOverhang.toFixed(4)),
    male_lug_shoulder_mm: Number(maleLugTopOverhang.toFixed(4)),
    female_socket_peak_mm: Number(femaleSocketPeakRecess.toFixed(4)),
    female_socket_shoulder_mm: Number(femaleSocketTopRecess.toFixed(4)),
    slot_throat_half_w_mm: Number.isFinite(midThroatHalfW) ? Number(midThroatHalfW.toFixed(4)) : null,
    slot_mouth_half_w_mm: Number.isFinite(topThroatHalfW) ? Number(topThroatHalfW.toFixed(4)) : null,
    slot_lead_in_w_mm: Number.isFinite(midThroatHalfW) && Number.isFinite(topThroatHalfW)
      ? Number((topThroatHalfW - midThroatHalfW).toFixed(4))
      : null,
    slot_end_u_mm: midSlotEndU > 0 ? Number(midSlotEndU.toFixed(4)) : null,
    slot_mouth_end_u_mm: topSlotEndU > 0 ? Number(topSlotEndU.toFixed(4)) : null,
    slot_lead_in_u_mm: midSlotEndU > 0 && topSlotEndU > 0
      ? Number((topSlotEndU - midSlotEndU).toFixed(4))
      : null,
  };
}

function plateOrderAndLabel(sc, srTop) {
  const order = (ROWS - 1 - srTop) * COLS + (COLS - sc);
  const label = `R${srTop + 1}C${sc + 1}`;
  return { order, label };
}

async function main() {
  fs.mkdirSync(MESH_DIR, { recursive: true });
  const server = await createServer({
    root: REPO_ROOT,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });

  try {
    const imgProc = await server.ssrLoadModule('/src/lib/imageProcessor.ts');
    const mesh3mf = await server.ssrLoadModule('/src/lib/mesh3mf.ts');
    const cal = await server.ssrLoadModule('/src/lib/calibration.ts');
    const wasmMod = await server.ssrLoadModule('/src/lib/wasm/panelsWasm.ts');

    const raw = fs.readFileSync(RAW_RGBA_PATH);
    const filament = {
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
      grayLayers: 0,
      grayTDMm: 2.5,
      calibrationMode: 'td',
      measuredSteps: [],
      measuredGraySteps: [],
      resolutionMm: RES_MM,
      curveSmoothing: 2,
      dithering: 'none',
      profileName: 'Standard White PLA',
    };
    const tone = {
      brightness: 0,
      contrast: 0,
      gamma: 1.0,
      blackCrush: 0,
      whiteClip: 0,
      smoothing: 0,
      invert: false,
    };

    const schedule = cal.getLayerHeightSchedule(filament);
    const processed = imgProc.processPanelRgba(
      new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.byteLength),
      GRID_COLS,
      GRID_ROWS,
      GRID_COLS,
      GRID_ROWS,
      1,
      WALL_W_MM,
      WALL_H_MM,
      0,
      filament,
      tone,
      { forExport: true }
    );

    const searchWindowMm = mesh3mf.DEFAULT_SEAM_SEARCH_WINDOW_MM;
    const cuts = mesh3mf.computeContentAwareSeamCuts(
      processed,
      { segCols: COLS, segRows: ROWS },
      {
        enabled: true,
        searchWindowMm,
        maxStep: cal.getTotalDetailLayers(filament),
        orientation: filament.orientation,
        plateWidthMm: 256,
        plateHeightMm: 256,
      }
    );

    const totalCellsX = GRID_COLS - 1;
    const totalCellsY = GRID_ROWS - 1;
    const colCutsMmBack = cuts.colCuts.map((c) => Number(((c / totalCellsX) * WALL_W_MM).toFixed(4)));
    const rowCutsMmTop = cuts.rowCuts.map((r) => Number(((r / totalCellsY) * WALL_H_MM).toFixed(4)));
    const rowCutsMmWorld = rowCutsMmTop.map((yTop) => Number((WALL_H_MM - yTop).toFixed(4)));

    const tabMesh = mesh3mf.buildTabHookConnectorMesh();
    const wedgeMesh = mesh3mf.buildTabHookWedgeMesh();
    const tabBinPath = path.join(MESH_DIR, 'connector_tab_hook.bin');
    const wedgeBinPath = path.join(MESH_DIR, 'connector_tab_wedge.bin');
    writeMeshBin(tabBinPath, tabMesh);
    writeMeshBin(wedgeBinPath, wedgeMesh);

    const tabAudit = auditMesh(tabMesh);
    const wedgeAudit = auditMesh(wedgeMesh);

    const clr = 0.1 + mesh3mf.TAB_PLATE_SHRINKAGE_PER_SIDE_MM;
    const plates = [];
    const plateMap = new Map();
    const projectSections = [];
    let minW = Infinity, maxW = 0, minH = Infinity, maxH = 0;
    let maxBedX = 0, maxBedY = 0;
    let pr18SampleFeatures = null;

    for (let sr = 0; sr < ROWS; sr++) {
      for (let sc = 0; sc < COLS; sc++) {
        const { order, label } = plateOrderAndLabel(sc, sr);
        const built = mesh3mf.buildPanelMultiMaterialParts(processed, filament, {
          segCol: sc,
          segRow: sr,
          segCols: COLS,
          segRows: ROWS,
          seamRowCuts: cuts.rowCuts,
          seamColCuts: cuts.colCuts,
          connectorStyle: 'tab-hook',
          connectorClearanceMm: 0.1,
          connectorElephantFootMm: mesh3mf.DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM,
          seamShiplap: true,
          seamDarkEdgeEnabled: true,
          seamDarkEdgeWidthMm: mesh3mf.DEFAULT_SEAM_DARK_EDGE_WIDTH_MM,
          seamDarkEdgeThreshold: mesh3mf.DEFAULT_SEAM_DARK_EDGE_THRESHOLD,
        });

        const blackPart = built.parts.find((p) => p.name === 'Black');
        const whitePart = built.parts.find((p) => p.name === 'White');
        const fullBlackAudit = auditMesh(blackPart.mesh);
        const fullWhiteAudit = whitePart ? auditMesh(whitePart.mesh) : null;

        const slabMesh = extractBackingSlab(blackPart.mesh, schedule.detailZMm);
        const slabAudit = auditMesh(slabMesh);
        const slabBinPath = path.join(MESH_DIR, `slab_${label}.bin`);
        writeMeshBin(slabBinPath, slabMesh);

        const ox = colCutsMmBack[sc];
        const oy = rowCutsMmWorld[sr + 1];
        const w = Number(built.sectionWidthMm.toFixed(4));
        const h = Number(built.sectionHeightMm.toFixed(4));

        const hasTop = sr > 0;
        const hasBot = sr < ROWS - 1;
        const hasLeft = sc > 0;
        const hasRight = sc < COLS - 1;
        const minSpan = Math.min(w, h);
        const hasPerp = (hasTop || hasBot) && (hasLeft || hasRight);

        const slotPosBot = hasBot ? computeSlotPositions(w, h, hasTop, hasPerp, minSpan, hasLeft, hasRight, clr, mesh3mf) : [];
        const slotPosTop = hasTop ? computeSlotPositions(w, h, hasBot, hasPerp, minSpan, hasLeft, hasRight, clr, mesh3mf) : [];
        const slotPosLeft = hasLeft ? computeSlotPositions(h, w, hasRight, hasPerp, minSpan, hasBot, hasTop, clr, mesh3mf) : [];
        const slotPosRight = hasRight ? computeSlotPositions(h, w, hasLeft, hasPerp, minSpan, hasBot, hasTop, clr, mesh3mf) : [];
        const expectedSlots = slotPosBot.length + slotPosTop.length + slotPosLeft.length + slotPosRight.length;
        if (expectedSlots !== built.pocketCount) {
          throw new Error(`Slot count mismatch on ${label}: expected ${expectedSlots}, got ${built.pocketCount}`);
        }

        if (label === 'R4C3') {
          const regBot = mesh3mf.getRegistrationPositionsAlongSeam(w);
          pr18SampleFeatures = measurePr18Features(
            slabMesh, w, h, hasBot, hasTop, hasLeft, hasRight,
            built.slabTopZMm, built.bossTopZMm, slotPosBot, regBot, mesh3mf
          );
        }

        const bedX = slabAudit.bounds_mm.span_x;
        const bedY = slabAudit.bounds_mm.span_y;
        if (bedX > 256 || bedY > 256) {
          throw new Error(`Plate ${label} exceeds 256 mm bed: ${bedX} x ${bedY}`);
        }
        minW = Math.min(minW, w);
        maxW = Math.max(maxW, w);
        minH = Math.min(minH, h);
        maxH = Math.max(maxH, h);
        maxBedX = Math.max(maxBedX, bedX);
        maxBedY = Math.max(maxBedY, bedY);

        let frontMinZ = Infinity;
        for (const part of built.parts) {
          const pv = part.mesh.vertices;
          for (let i = 0; i < pv.length; i += 3) {
            if (pv[i + 2] < frontMinZ) frontMinZ = pv[i + 2];
          }
        }

        const rec = {
          order,
          label,
          col: sc,
          row_top: sr,
          row_world: ROWS - 1 - sr,
          origin_mm: [ox, oy],
          width_mm: w,
          height_mm: h,
          bed_x_mm: bedX,
          bed_y_mm: bedY,
          label_center_mm: [Number((ox + w * 0.5).toFixed(3)), Number((oy + h * 0.5).toFixed(3))],
          has_top: hasTop,
          has_bot: hasBot,
          has_left: hasLeft,
          has_right: hasRight,
          pocket_count: built.pocketCount,
          pocket_depth_mm: built.pocketDepthMm,
          pocket_floor_z_mm: built.pocketFloorZMm,
          slab_top_z_mm: built.slabTopZMm,
          boss_top_z_mm: built.bossTopZMm,
          boss_extra_height_mm: built.bossExtraHeightMm,
          front_min_z_mm: Number(frontMinZ.toFixed(4)),
          slab_bin_path: slabBinPath,
          slab_audit: slabAudit,
          full_export_black_audit: fullBlackAudit,
          full_export_white_audit: fullWhiteAudit,
          slot_positions: {
            bot: slotPosBot,
            top: slotPosTop,
            left: slotPosLeft,
            right: slotPosRight,
          },
        };
        plates.push(rec);
        plateMap.set(`${sr}_${sc}`, rec);

        if ((sr === 3 || sr === 4) && (sc === 2 || sc === 3)) {
          projectSections.push({
            name: `panel_01_${label}`,
            parts: built.parts,
            widthMm: built.sectionWidthMm,
            heightMm: built.sectionHeightMm,
          });
        }
      }
    }

    const layout3mf = {
      panelCount: 1,
      panelWidthMm: WALL_W_MM,
      panelHeightMm: WALL_H_MM,
      gapMm: 0,
      plateWidthMm: 256,
      plateHeightMm: 256,
      sectionsPerPanel: 0,
      connectorStyle: 'tab-hook',
      connectorClearanceMm: 0.1,
      connectorDrawMm: mesh3mf.DEFAULT_CONNECTOR_DRAW_MM,
      connectorPocketDepthMm: mesh3mf.DEFAULT_CONNECTOR_POCKET_DEPTH_MM,
      connectorProudMm: mesh3mf.DEFAULT_CONNECTOR_PROUD_MM,
      connectorRibHeightMm: mesh3mf.DEFAULT_CONNECTOR_RIB_HEIGHT_MM,
      connectorElephantFootMm: mesh3mf.DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM,
      seamContentAware: true,
      seamSearchWindowMm: searchWindowMm,
      seamShiplap: true,
      seamDarkEdgeEnabled: true,
      seamDarkEdgeWidthMm: mesh3mf.DEFAULT_SEAM_DARK_EDGE_WIDTH_MM,
      seamDarkEdgeThreshold: mesh3mf.DEFAULT_SEAM_DARK_EDGE_THRESHOLD,
      mappingMode: 'wall',
      imageScale: 1,
      imagePanX: 0,
      imagePanY: 0,
    };
    const { blob } = await mesh3mf.buildMultiPlateProject3mf(projectSections, layout3mf, filament, 12);
    const sample3mfPath = path.join(TMP_DIR, 'corner_4plate_project.3mf');
    fs.writeFileSync(sample3mfPath, Buffer.from(await blob.arrayBuffer()));

    const keystones = [];
    for (let sr = 0; sr < ROWS; sr++) {
      for (let sc = 0; sc < COLS - 1; sc++) {
        const leftP = plateMap.get(`${sr}_${sc}`);
        const rightP = plateMap.get(`${sr}_${sc + 1}`);
        const posL = leftP.slot_positions.right;
        const posR = rightP.slot_positions.left;
        if (posL.length !== posR.length) {
          throw new Error(`Vertical seam slot mismatch ${leftP.label}|${rightP.label}: ${posL.length} vs ${posR.length}`);
        }
        const seamId = `V_${sc + 1}_${ROWS - 1 - sr}`;
        for (let i = 0; i < posL.length; i++) {
          if (Math.abs(posL[i] - posR[i]) > 1e-4) {
            throw new Error(`Vertical seam slot offset mismatch on ${seamId}[${i}]: ${posL[i]} vs ${posR[i]}`);
          }
          const mx = colCutsMmBack[sc + 1];
          const my = Number((leftP.origin_mm[1] + posL[i]).toFixed(4));
          keystones.push({
            id: `KS_${seamId}_${i}`,
            seam_id: seamId,
            seam_type: 'vertical',
            site_index: i,
            owner_pos: leftP.label,
            owner_neg: rightP.label,
            mid_mm: [mx, my],
            tangent: [0, 1],
            normal: [-1, 0],
            theta_rad: Number((Math.PI / 2).toFixed(6)),
          });
        }
      }
    }

    for (let sr = 0; sr < ROWS - 1; sr++) {
      for (let sc = 0; sc < COLS; sc++) {
        const topP = plateMap.get(`${sr}_${sc}`);
        const botP = plateMap.get(`${sr + 1}_${sc}`);
        const posT = topP.slot_positions.bot;
        const posB = botP.slot_positions.top;
        if (posT.length !== posB.length) {
          throw new Error(`Horizontal seam slot mismatch ${topP.label}|${botP.label}: ${posT.length} vs ${posB.length}`);
        }
        const seamId = `H_${ROWS - 1 - sr}_${sc}`;
        for (let i = 0; i < posT.length; i++) {
          if (Math.abs(posT[i] - posB[i]) > 1e-4) {
            throw new Error(`Horizontal seam slot offset mismatch on ${seamId}[${i}]: ${posT[i]} vs ${posB[i]}`);
          }
          const mx = Number((topP.origin_mm[0] + posT[i]).toFixed(4));
          const my = rowCutsMmWorld[sr + 1];
          keystones.push({
            id: `KS_${seamId}_${i}`,
            seam_id: seamId,
            seam_type: 'horizontal',
            site_index: i,
            owner_pos: topP.label,
            owner_neg: botP.label,
            mid_mm: [mx, my],
            tangent: [1, 0],
            normal: [0, 1],
            theta_rad: 0.0,
          });
        }
      }
    }

    plates.sort((a, b) => a.order - b.order);

    const vKsCount = keystones.filter((k) => k.seam_type === 'vertical').length;
    const hKsCount = keystones.filter((k) => k.seam_type === 'horizontal').length;
    const overallMaxDev = Math.max(...cuts.seams.map((s) => Math.abs(s.shiftMm)));

    const cuX = colCutsMmBack[3];
    const cuY = rowCutsMmWorld[4];
    const closeup = {
      col_seam_index: 3,
      row_seam_index: 2,
      x_mm_back: cuX,
      y_mm: cuY,
      plates: {
        back_bottom_left: { order: plateMap.get('4_2').order, label: 'R5C3', col: 2, row_world: 1 },
        back_bottom_right: { order: plateMap.get('4_3').order, label: 'R5C4', col: 3, row_world: 1 },
        back_top_left: { order: plateMap.get('3_2').order, label: 'R4C3', col: 2, row_world: 2 },
        back_top_right: { order: plateMap.get('3_3').order, label: 'R4C4', col: 3, row_world: 2 },
      },
    };

    const plan = {
      source: 'src/lib/mesh3mf.ts (main)',
      wasm_ready: wasmMod.isPanelsWasmReady(),
      wall_size_mm: [WALL_W_MM, WALL_H_MM],
      grid: [COLS, ROWS],
      nominal_plate_mm: [WALL_W_MM / COLS, WALL_H_MM / ROWS],
      resolution_mm: RES_MM,
      z_schedule_mm: {
        detail_z: schedule.detailZMm,
        pocket_floor_z: plates[0].pocket_floor_z_mm,
        slab_top_z: schedule.totalZMm,
        boss_top_z: plates[0].boss_top_z_mm,
        boss_extra_height: plates[0].boss_extra_height_mm,
      },
      app_defaults: {
        connector_style: mesh3mf.DEFAULT_CONNECTOR_STYLE,
        connector_clearance_mm: 0.1,
        tab_slot_wall_clearance_mm: Number(clr.toFixed(4)),
        connector_elephant_foot_mm: mesh3mf.DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM,
        seam_search_window_mm: searchWindowMm,
        seam_shiplap: true,
        seam_shiplap_depth_mm: mesh3mf.DEFAULT_SEAM_SHIPLAP_DEPTH_MM,
        seam_shiplap_clearance_mm: mesh3mf.SEAM_SHIPLAP_CLEARANCE_MM,
        seam_rear_relief_mm: mesh3mf.SEAM_REAR_RELIEF_MM,
        tab_slot_lead_in_mm: mesh3mf.TAB_SLOT_LEAD_IN_MM,
        seam_dark_edge_width_mm: mesh3mf.DEFAULT_SEAM_DARK_EDGE_WIDTH_MM,
        seam_dark_edge_threshold: mesh3mf.DEFAULT_SEAM_DARK_EDGE_THRESHOLD,
      },
      pr18_measured_features_R4C3: pr18SampleFeatures,
      col_cuts_cells: cuts.colCuts,
      row_cuts_cells: cuts.rowCuts,
      col_cuts_mm_back: colCutsMmBack,
      row_cuts_mm_top: rowCutsMmTop,
      row_cuts_mm_world: rowCutsMmWorld,
      plate_width_range_mm: [Number(minW.toFixed(3)), Number(maxW.toFixed(3))],
      plate_height_range_mm: [Number(minH.toFixed(3)), Number(maxH.toFixed(3))],
      max_printed_bed_mm: [Number(maxBedX.toFixed(3)), Number(maxBedY.toFixed(3))],
      bed_margin_256_mm: [Number((256 - maxBedX).toFixed(3)), Number((256 - maxBedY).toFixed(3))],
      overall_max_dev_mm: Number(overallMaxDev.toFixed(3)),
      counts: {
        plates: plates.length,
        vertical_seam_segments: ROWS * (COLS - 1),
        horizontal_seam_segments: (ROWS - 1) * COLS,
        keystones_vertical: vKsCount,
        keystones_horizontal: hKsCount,
        keystones_total: keystones.length,
      },
      app_seam_plan: {
        avg_nominal_luminance: Number(cuts.avgNominalLuminance.toFixed(4)),
        avg_chosen_luminance: Number(cuts.avgChosenLuminance.toFixed(4)),
        avg_darkness_improvement_pct: Number(cuts.avgDarknessImprovementPct.toFixed(2)),
        seams: cuts.seams.map((s) => ({
          axis: s.axis,
          seam_index: s.seamIndex,
          nominal_pos_mm: Number(s.nominalPosMm.toFixed(3)),
          chosen_pos_mm: Number(s.chosenPosMm.toFixed(3)),
          shift_mm: Number(s.shiftMm.toFixed(3)),
          nominal_mean_luminance: Number(s.nominalMeanLuminance.toFixed(4)),
          chosen_mean_luminance: Number(s.chosenMeanLuminance.toFixed(4)),
          nominal_score: Number(s.nominalScore.toFixed(4)),
          chosen_score: Number(s.chosenScore.toFixed(4)),
          darkness_improvement_pct: Number(s.darknessImprovementPct.toFixed(2)),
        })),
      },
      connector_meshes: {
        tab_bin_path: tabBinPath,
        wedge_bin_path: wedgeBinPath,
        tab_audit: tabAudit,
        wedge_audit: wedgeAudit,
      },
      sample_3mf_bytes: fs.statSync(sample3mfPath).size,
      closeup_corner: closeup,
      keystones,
      plates,
    };

    fs.writeFileSync(PLAN_PATH, JSON.stringify(plan, null, 2));
    console.log(`Exported ${plates.length} plates & ${keystones.length} Keystones (V=${vKsCount}, H=${hKsCount}) from main mesh3mf.ts`);
    console.log(`Max printed bed: ${maxBedX.toFixed(2)} x ${maxBedY.toFixed(2)} mm (margins ${(256 - maxBedX).toFixed(2)}, ${(256 - maxBedY).toFixed(2)} mm)`);
    console.log(`PR #18 R4C3 measured features:`, JSON.stringify(pr18SampleFeatures));
    console.log(`Sample 4-plate .3mf size: ${plan.sample_3mf_bytes} bytes`);
  } finally {
    await server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
