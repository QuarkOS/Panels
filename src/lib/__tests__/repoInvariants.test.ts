import { describe, expect, it } from 'vitest';
import {
  TAB_COUPON_CLEARANCE_STEPS_MM,
  TAB_PLATE_SHRINKAGE_PER_SIDE_MM,
  buildTabDovetailConnectorMesh,
  buildTabHookConnectorMesh,
  buildTabHookWedgeMesh,
} from '../mesh3mf';
import type { MeshData } from '../../types';

interface NodeFsModule {
  readFileSync(path: URL, encoding: 'utf8'): string;
  readFileSync(path: URL): Uint8Array;
  readdirSync(path: URL): string[];
  readdirSync(path: URL, options: { recursive: true }): string[];
  statSync(path: URL): { isFile(): boolean };
}

function getNodeFs(): NodeFsModule {
  const proc = (globalThis as unknown as {
    process?: {
      versions?: { node?: string };
      getBuiltinModule?: (id: string) => NodeFsModule | undefined;
    };
  }).process;
  const fs = proc?.getBuiltinModule?.('node:fs');
  if (!fs) {
    throw new Error(
      'Node builtin module "node:fs" is unavailable. Run repo invariant tests under Node.js 22+.',
    );
  }
  return fs;
}

const fs = getNodeFs();
const REPO_ROOT = new URL('../../../', import.meta.url);

function repoUrl(relativePath: string): URL {
  return new URL(relativePath, REPO_ROOT);
}

function readRepoText(relativePath: string): string {
  return fs.readFileSync(repoUrl(relativePath), 'utf8');
}

function readRepoBytes(relativePath: string): Uint8Array {
  return fs.readFileSync(repoUrl(relativePath));
}

function getMeshMinZ(mesh: MeshData): number {
  let minZ = Number.POSITIVE_INFINITY;
  for (let i = 2; i < mesh.vertices.length; i += 3) {
    const z = mesh.vertices[i];
    if (z < minZ) minZ = z;
  }
  return minZ;
}

function readPngDimensions(relativePath: string): { width: number; height: number } {
  const bytes = readRepoBytes(relativePath);
  if (bytes.byteLength < 24) {
    throw new Error(
      `${relativePath} is too small (${bytes.byteLength} bytes) to contain a valid PNG IHDR header.`,
    );
  }
  const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < pngSignature.length; i++) {
    if (bytes[i] !== pngSignature[i]) {
      throw new Error(
        `${relativePath} does not start with a valid PNG signature. Re-render the PNG output.`,
      );
    }
  }
  const ihdrTag = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (ihdrTag !== 'IHDR') {
    throw new Error(
      `${relativePath} is missing the PNG IHDR chunk (found "${ihdrTag}"). Re-render the PNG output.`,
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
  };
}

interface LayoutPlanSummary {
  grid: [number, number];
  counts: {
    plates: number;
    vertical_seam_segments: number;
    horizontal_seam_segments: number;
    keystones_vertical: number;
    keystones_horizontal: number;
    keystones_total: number;
  };
  max_printed_bed_mm: [number, number];
  bed_margin_256_mm: [number, number];
  overall_max_dev_mm: number;
  min_corner_keepout_mm: number;
  min_boss_gap_mm: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireNumber(obj: Record<string, unknown>, key: string, context: string): number {
  const val = obj[key];
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new Error(
      `Expected finite number at ${context}.${key} in render/keystone-4x6/layout_plan.json; regenerate layout_plan.json.`,
    );
  }
  return val;
}

function requireNumberPair(
  obj: Record<string, unknown>,
  key: string,
  context: string,
): [number, number] {
  const val = obj[key];
  if (
    !Array.isArray(val) ||
    val.length !== 2 ||
    typeof val[0] !== 'number' ||
    typeof val[1] !== 'number' ||
    !Number.isFinite(val[0]) ||
    !Number.isFinite(val[1])
  ) {
    throw new Error(
      `Expected [number, number] at ${context}.${key} in render/keystone-4x6/layout_plan.json; regenerate layout_plan.json.`,
    );
  }
  return [val[0], val[1]];
}

function parseLayoutPlan(raw: unknown): LayoutPlanSummary {
  if (!isRecord(raw)) {
    throw new Error('render/keystone-4x6/layout_plan.json must be a JSON object.');
  }
  const countsRaw = raw['counts'];
  if (!isRecord(countsRaw)) {
    throw new Error('render/keystone-4x6/layout_plan.json is missing a "counts" object.');
  }
  return {
    grid: requireNumberPair(raw, 'grid', 'layout_plan'),
    counts: {
      plates: requireNumber(countsRaw, 'plates', 'layout_plan.counts'),
      vertical_seam_segments: requireNumber(
        countsRaw,
        'vertical_seam_segments',
        'layout_plan.counts',
      ),
      horizontal_seam_segments: requireNumber(
        countsRaw,
        'horizontal_seam_segments',
        'layout_plan.counts',
      ),
      keystones_vertical: requireNumber(countsRaw, 'keystones_vertical', 'layout_plan.counts'),
      keystones_horizontal: requireNumber(countsRaw, 'keystones_horizontal', 'layout_plan.counts'),
      keystones_total: requireNumber(countsRaw, 'keystones_total', 'layout_plan.counts'),
    },
    max_printed_bed_mm: requireNumberPair(raw, 'max_printed_bed_mm', 'layout_plan'),
    bed_margin_256_mm: requireNumberPair(raw, 'bed_margin_256_mm', 'layout_plan'),
    overall_max_dev_mm: requireNumber(raw, 'overall_max_dev_mm', 'layout_plan'),
    min_corner_keepout_mm: requireNumber(raw, 'min_corner_keepout_mm', 'layout_plan'),
    min_boss_gap_mm: requireNumber(raw, 'min_boss_gap_mm', 'layout_plan'),
  };
}

describe('Connector flat-print & sweep invariants', () => {
  it('places all connector meshes flat on the print bed (minZ === 0 within 1e-4)', () => {
    const builders: ReadonlyArray<{ name: string; build: () => MeshData }> = [
      { name: 'buildTabHookConnectorMesh', build: buildTabHookConnectorMesh },
      { name: 'buildTabHookWedgeMesh', build: buildTabHookWedgeMesh },
      { name: 'buildTabDovetailConnectorMesh', build: buildTabDovetailConnectorMesh },
    ];

    for (const { name, build } of builders) {
      const mesh = build();
      expect(
        mesh.vertices.length,
        `${name}() returned an empty mesh; emit valid connector geometry resting at z = 0.`,
      ).toBeGreaterThanOrEqual(3);

      const minZ = getMeshMinZ(mesh);
      expect(
        Math.abs(minZ),
        `${name}() has minZ = ${minZ} mm; translate the connector geometry in src/lib/mesh3mf.ts so its bottom face rests flat on the print bed at z = 0 (within 1e-4 mm).`,
      ).toBeLessThanOrEqual(1e-4);
    }
  });

  it('keeps TAB_COUPON_CLEARANCE_STEPS_MM strictly ascending & positive and TAB_PLATE_SHRINKAGE_PER_SIDE_MM > 0', () => {
    expect(
      TAB_COUPON_CLEARANCE_STEPS_MM.length,
      'TAB_COUPON_CLEARANCE_STEPS_MM in src/lib/mesh3mf.ts must contain at least one clearance step.',
    ).toBeGreaterThan(0);

    for (let i = 0; i < TAB_COUPON_CLEARANCE_STEPS_MM.length; i++) {
      const step = TAB_COUPON_CLEARANCE_STEPS_MM[i];
      expect(
        step,
        `TAB_COUPON_CLEARANCE_STEPS_MM[${i}] = ${step} must be > 0; update TAB_COUPON_CLEARANCE_STEPS_MM in src/lib/mesh3mf.ts to positive clearance values.`,
      ).toBeGreaterThan(0);

      if (i > 0) {
        const prev = TAB_COUPON_CLEARANCE_STEPS_MM[i - 1];
        expect(
          step,
          `TAB_COUPON_CLEARANCE_STEPS_MM must be strictly ascending, but index ${i} (${step}) <= index ${i - 1} (${prev}); sort TAB_COUPON_CLEARANCE_STEPS_MM in src/lib/mesh3mf.ts in strictly increasing order.`,
        ).toBeGreaterThan(prev);
      }
    }

    expect(
      TAB_PLATE_SHRINKAGE_PER_SIDE_MM,
      `TAB_PLATE_SHRINKAGE_PER_SIDE_MM = ${TAB_PLATE_SHRINKAGE_PER_SIDE_MM} must be > 0; restore a positive shrinkage allowance in src/lib/mesh3mf.ts.`,
    ).toBeGreaterThan(0);
  });
});

describe('Keystone 4x6 render script & layout invariants', () => {
  it('forbids non-shebang # comment lines in render/keystone-4x6/*.py', () => {
    const dirRel = 'render/keystone-4x6/';
    const pyFiles = fs
      .readdirSync(repoUrl(dirRel))
      .filter((name) => name.endsWith('.py'))
      .sort();

    expect(
      pyFiles.length,
      `Expected Python render scripts in ${dirRel}, found none.`,
    ).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const fileName of pyFiles) {
      const relPath = `${dirRel}${fileName}`;
      const lines = readRepoText(relPath).split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (trimmed.startsWith('#') && !(i === 0 && trimmed.startsWith('#!'))) {
          violations.push(`${relPath}:${i + 1}: ${trimmed}`);
        }
      }
    }

    expect(
      violations,
      `Found forbidden non-shebang # comment line(s) in render/keystone-4x6/*.py:\n${violations.join('\n')}\nRemove these # comment lines from the Python render script(s).`,
    ).toEqual([]);
  });

  it('validates render/keystone-4x6/layout_plan.json grid, counts, bed margins, and keepouts', () => {
    const planPath = 'render/keystone-4x6/layout_plan.json';
    const plan = parseLayoutPlan(JSON.parse(readRepoText(planPath)));

    expect(
      plan.grid,
      `${planPath}: expected grid to be [4, 6]; re-run the 4x6 layout generator.`,
    ).toEqual([4, 6]);
    expect(
      plan.counts.plates,
      `${planPath}: expected counts.plates === 24; re-run the 4x6 layout generator.`,
    ).toBe(24);
    expect(
      plan.counts.vertical_seam_segments,
      `${planPath}: expected counts.vertical_seam_segments === 18; re-run the 4x6 layout generator.`,
    ).toBe(18);
    expect(
      plan.counts.horizontal_seam_segments,
      `${planPath}: expected counts.horizontal_seam_segments === 20; re-run the 4x6 layout generator.`,
    ).toBe(20);
    expect(
      plan.counts.keystones_vertical,
      `${planPath}: expected counts.keystones_vertical === 54; re-run the 4x6 layout generator.`,
    ).toBe(54);
    expect(
      plan.counts.keystones_horizontal,
      `${planPath}: expected counts.keystones_horizontal === 60; re-run the 4x6 layout generator.`,
    ).toBe(60);
    expect(
      plan.counts.keystones_total,
      `${planPath}: expected counts.keystones_total === 114; re-run the 4x6 layout generator.`,
    ).toBe(114);

    expect(
      plan.max_printed_bed_mm[0],
      `${planPath}: max_printed_bed_mm[0] (${plan.max_printed_bed_mm[0]} mm) exceeds 256 mm print bed limit; constrain seam deviation so every plate fits on a 256x256 mm bed.`,
    ).toBeLessThanOrEqual(256);
    expect(
      plan.max_printed_bed_mm[1],
      `${planPath}: max_printed_bed_mm[1] (${plan.max_printed_bed_mm[1]} mm) exceeds 256 mm print bed limit; constrain seam deviation so every plate fits on a 256x256 mm bed.`,
    ).toBeLessThanOrEqual(256);

    expect(
      plan.bed_margin_256_mm[0],
      `${planPath}: bed_margin_256_mm[0] (${plan.bed_margin_256_mm[0]} mm) must be > 0; reduce plate X footprint below 256 mm.`,
    ).toBeGreaterThan(0);
    expect(
      plan.bed_margin_256_mm[1],
      `${planPath}: bed_margin_256_mm[1] (${plan.bed_margin_256_mm[1]} mm) must be > 0; reduce plate Y footprint below 256 mm.`,
    ).toBeGreaterThan(0);

    expect(
      plan.overall_max_dev_mm,
      `${planPath}: overall_max_dev_mm (${plan.overall_max_dev_mm} mm) exceeds 15 mm cap; tighten seam routing max_dev_mm <= 15.`,
    ).toBeLessThanOrEqual(15);
    expect(
      plan.min_corner_keepout_mm,
      `${planPath}: min_corner_keepout_mm (${plan.min_corner_keepout_mm} mm) is below 12 mm minimum; move keystone slots farther from plate corners.`,
    ).toBeGreaterThanOrEqual(12);
    expect(
      plan.min_boss_gap_mm,
      `${planPath}: min_boss_gap_mm (${plan.min_boss_gap_mm} mm) is below 2 mm minimum; increase spacing between adjacent keystone bosses.`,
    ).toBeGreaterThanOrEqual(2);
  });

  it('verifies PNG IHDR dimensions for rendered 4x6 keystone outputs', () => {
    const expectedPngs: ReadonlyArray<{ path: string; width: number; height: number }> = [
      { path: 'render/keystone-4x6/front.png', width: 1920, height: 1080 },
      { path: 'render/keystone-4x6/front-closeup.png', width: 1920, height: 1080 },
      { path: 'render/keystone-4x6/back.png', width: 2400, height: 1800 },
    ];

    for (const expected of expectedPngs) {
      const actual = readPngDimensions(expected.path);
      expect(
        actual,
        `${expected.path} has dimensions ${actual.width}x${actual.height}, expected ${expected.width}x${expected.height}; re-render ${expected.path} at ${expected.width}x${expected.height}.`,
      ).toEqual({ width: expected.width, height: expected.height });
    }
  });
});

describe('Blood WASM package & build script invariants', () => {
  it('runs blood check and blood test before blood build in scripts/build-wasm.sh', () => {
    const scriptPath = 'scripts/build-wasm.sh';
    const lines = readRepoText(scriptPath).split(/\r?\n/);

    let checkLine = -1;
    let testLine = -1;
    let buildLine = -1;

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (/\bcheck\b/.test(trimmed) && checkLine === -1) checkLine = i + 1;
      if (/\btest\b/.test(trimmed) && testLine === -1) testLine = i + 1;
      if (/\bbuild\b/.test(trimmed) && buildLine === -1) buildLine = i + 1;
    }

    expect(
      checkLine,
      `${scriptPath} must invoke "blood check" before building; add \`"$BLOOD_BIN" check\` before \`"$BLOOD_BIN" build\`.`,
    ).toBeGreaterThan(0);
    expect(
      testLine,
      `${scriptPath} must invoke "blood test" before building; add \`"$BLOOD_BIN" test\` before \`"$BLOOD_BIN" build\`.`,
    ).toBeGreaterThan(0);
    expect(
      buildLine,
      `${scriptPath} must invoke "blood build" to compile the WASM artifact.`,
    ).toBeGreaterThan(0);

    expect(
      checkLine,
      `${scriptPath}: "check" (line ${checkLine}) must run before "build" (line ${buildLine}); move \`"$BLOOD_BIN" check\` above \`"$BLOOD_BIN" build\`.`,
    ).toBeLessThan(buildLine);
    expect(
      testLine,
      `${scriptPath}: "test" (line ${testLine}) must run before "build" (line ${buildLine}); move \`"$BLOOD_BIN" test\` above \`"$BLOOD_BIN" build\`.`,
    ).toBeLessThan(buildLine);
  });

  it('keeps every FFI symbol in wasm/panels-blood/package.blood exported in wasm/panels-blood/lib.blood', () => {
    const pkgPath = 'wasm/panels-blood/package.blood';
    const libPath = 'wasm/panels-blood/lib.blood';
    const pkgText = readRepoText(pkgPath);
    const libText = readRepoText(libPath);

    const symbolsBlockMatch = pkgText.match(/symbols\s*:\s*\[([\s\S]*?)\]/);
    expect(
      symbolsBlockMatch,
      `Could not find \`symbols: [...]\` block in ${pkgPath}; declare the exported FFI symbols in ${pkgPath}.`,
    ).not.toBeNull();

    const declaredSymbols = Array.from(
      symbolsBlockMatch![1].matchAll(/"([^"]+)"/g),
      (m) => m[1],
    );
    expect(
      declaredSymbols.length,
      `No FFI symbols found inside \`symbols: [...]\` in ${pkgPath}.`,
    ).toBeGreaterThan(0);

    const exportedSymbols = new Set(
      Array.from(libText.matchAll(/@export\(\s*"([^"]+)"\s*\)/g), (m) => m[1]),
    );

    const missing = declaredSymbols.filter((sym) => !exportedSymbols.has(sym));
    expect(
      missing,
      `FFI symbol(s) declared in ${pkgPath} are missing matching @export("<symbol>") declarations in ${libPath}: ${missing.join(', ')}. Keep ${pkgPath} and ${libPath} in sync.`,
    ).toEqual([]);
  });
});

describe('Product naming invariants', () => {
  it('uses "Panel" / "panel" across package metadata, index.html, and TopBar', () => {
    const pkg = JSON.parse(readRepoText('package.json')) as { name?: unknown };
    expect(pkg.name, 'package.json "name" must be "panel".').toBe('panel');

    const indexHtml = readRepoText('index.html');
    const titleMatch = indexHtml.match(/<title>([^<]+)<\/title>/i);
    expect(titleMatch, 'index.html must define a <title> tag.').not.toBeNull();
    expect(titleMatch![1]).toContain('Panel');
    expect(titleMatch![1]).not.toMatch(/panel[-_]?forge/i);

    const topBar = readRepoText('src/components/TopBar.tsx');
    expect(topBar).toContain('<span>Panel</span>');
    expect(topBar).not.toMatch(/panel[-_]?forge/i);
  });

  it('forbids legacy PanelForge references outside explicit backward-compatibility files', () => {
    const LEGACY_NAME_RE = /panel[-_]?forge/i;
    const COMPAT_ALLOWLIST = new Set<string>([
      'src/lib/calibration.ts',
      'src/lib/workspaceStorage.ts',
      'src/lib/__tests__/calibration.test.ts',
      'src/lib/__tests__/workspaceStorage.test.ts',
      'src/lib/__tests__/repoInvariants.test.ts',
    ]);

    const filesToCheck: string[] = ['index.html', 'package.json'];
    for (const entry of fs.readdirSync(repoUrl('src/'), { recursive: true })) {
      const rel = `src/${entry.replace(/\\/g, '/')}`;
      if (fs.statSync(repoUrl(rel)).isFile()) {
        filesToCheck.push(rel);
      }
    }

    const violations: string[] = [];
    for (const relPath of filesToCheck) {
      if (COMPAT_ALLOWLIST.has(relPath)) continue;
      const lines = readRepoText(relPath).split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (LEGACY_NAME_RE.test(lines[i])) {
          violations.push(`${relPath}:${i + 1}: ${lines[i].trim()}`);
        }
      }
    }

    expect(
      violations,
      `Found legacy PanelForge reference(s) outside backward-compatibility allowlist:\n${violations.join('\n')}`,
    ).toEqual([]);
  });
});
