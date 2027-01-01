# Keystone-Only 4×6 Re-Render on `main` After PRs #15–#19

Re-run of the `880 × 1080 mm` (`4 × 6`, 24-plate) Keystone-only render pipeline against `origin/main` (`b001fe3`, after Stitch PRs #15–#19) using the app's own geometry and export code (`src/lib/imageProcessor.ts` with PR #16 Blood WASM and `src/lib/mesh3mf.ts` with PR #18 connector/seamline upgrades and PR #19 perf changes), compared against the PR #4 baseline in `render/keystone-4x6/`.

---

## Side-by-Side Comparison: Baseline (PR #4) vs `main` After #15–#19

| Metric | Baseline (`render/keystone-4x6/`, PR #4) | New (`render/keystone-4x6-v2/`, `main` `b001fe3`) | Delta / Notes |
|---|---|---|---|
| Geometry source | Custom Python reconstruction of `59f1262` (`connectors-v2`) | App's own `src/lib/mesh3mf.ts` + `src/lib/imageProcessor.ts` (Blood WASM ready: `true`) | Directly exercises PR #18 geometry and `.3mf` export (`8,971,200` B verified on 4-plate corner) |
| Grid & plate count | `4 × 6` = `24` plates (`880.0 × 1080.0 mm`) | `4 × 6` = `24` plates (`880.0 × 1080.0 mm`) | Unchanged |
| Nominal plate size | `220.0 × 180.0 mm` | `220.0 × 180.0 mm` | Unchanged |
| Plate width range | `215.50–243.00 mm` (`R4C4`–`R4C3`) | `208.80–230.00 mm` (`C2`–`C1`) | Tighter spread (`±10 mm` straight cuts vs `±15 mm` DP) |
| Plate height range | `176.00–210.00 mm` (`R6C1`–`R5C1`) | `172.00–191.20 mm` (`R1`–`R2`) | Tighter spread |
| Largest printed footprint (incl. shiplap & V-lugs) | `243.40 × 210.40 mm` envelope (`R4C3`: `243.40 × 201.86`; `R5C1`: `217.40 × 210.40`) | `230.80 × 192.00 mm` (`R2C1`, incl. `0.60 mm` shiplap + `0.20 mm` V-lug peak = `0.80 mm`) | `12.60 mm` smaller X, `18.40 mm` smaller Y |
| Clearance on `256 × 256 mm` bed | `12.60 mm` X, `45.60 mm` Y (24/24 fit) | `25.20 mm` X, `64.00 mm` Y (24/24 fit) | `+12.60 mm` X / `+18.40 mm` Y extra bed margin |
| Interior seam segments | `38` (`18` V + `20` H) | `38` (`18` V + `20` H) | Unchanged |
| Keystone tabs / wedges | `114` tabs + `114` wedges (`54` V + `60` H; `228` bosses) | `108` tabs + `108` wedges (`48` V + `60` H; `216` bosses) | `-6` V Keystones: `getPocketPositionsAlongSeam` places `round(L/70) = 2` on `R1` (`172.0 mm`) & `R6` (`173.6 mm`, `< 175 mm`), `3` on all other segments |
| Slide / dovetail / BBD joints | `0` | `0` | Keystone-only on every seam |
| Normal slab thickness | `1.94 mm` (`0.74` detail + `0.60` floor + `0.60` back) | `1.94 mm` (`0.74` detail + `0.60` floor + `0.60` back) | Identical Z-schedule (`0.08/0.06/0.20 mm`, `6` base + `10` white) |
| Max thickness at Keystone bosses | `4.34 mm` (`+2.40 mm` boss, `3.00 mm` slot depth) | `4.34 mm` (`+2.40 mm` boss, `3.00 mm` slot depth) | Identical |
| Modeled front seam gap | `0.10 mm` (`0.05 mm/side` seating clearance) | `0.00 mm` nominal flush butt (`connectorElephantFootMm = 0`) | **Eliminated** by PR #18 |
| Front seam V-groove | `0.40 mm` total (`0.10 mm` gap + `0.15 mm/side` chamfer) | `0.00 mm` (`DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM = 0`) | **Eliminated** by PR #18 |
| Backing shiplap & V-registration | `0.40 mm` male / `0.65 mm` female shiplap; no V-lugs | `0.60 mm` male / `0.80 mm` female shiplap + `±0.20 mm` bidirectional V-reg lugs (`0.80` peak / `1.00` socket, `0.20 mm` axial & `0.18 mm/side` lateral clearance) | Upgraded in PR #18 (measured verbatim on `R4C3`) |
| Keystone slot-mouth lead-in | `0.00 mm` (straight vertical mouth) | `0.30 mm` 45° funnel (`z = 4.04..4.34 mm`, throat half-width `3.175 → 3.475 mm`, slot end `18.50 → 18.80 mm`) | Added in PR #18 (measured verbatim on `R4C3`) |
| Seam routing method & max deviation | Curved DP polylines, `±15.00 mm` max (`9.00–15.00 mm`) | Straight content-aware shifted cuts (`computeContentAwareSeamCuts`, default `10 mm` window), `±10.00 mm` max (`0.80–10.00 mm`) | Straight app cuts vs custom curved DP |
| Seam darkness gain (1 mm sRGB luminance, apples-to-apples) | `+3.44%` to `+17.23%` across 8 seams (mean `+10.68%`) | `+0.21%` to `+5.93%` across 8 seams (mean `+3.29%`); app TD-field metric: `+6.70%` (`0.2143 → 0.2000`) | Straight cuts shift whole lines and cannot bend locally around sky/roof transitions |
| Selective dark-edge mask (`lum ≤ 0.35`) | `32,397` core px (`~0.33 mm/side` + `1 px` halo) | `26,343` core px (exact `0.45 mm/side` matching `mesh3mf.ts`) | Same `0.35` threshold; bright areas untouched |
| Rendered close-up black trench (`720×720` center crop) | `1.06%` pixels `< 0.04` lum (`2.29%` `< 0.06` across bright shoji, min `0.0000`) | `0.00%` pixels `< 0.04` lum (`0.00%` `< 0.06` across bright shoji, min `0.1602`) | Physical black trench completely removed |
| Interpenetration (plate-vs-plate, wedge-vs-plate, tab-vs-wedge) | `0.000000 mm³` (38 pairs), `0.000000 mm³` (wedges), `0.000001 mm³` (tab-wedge) | `0.000000 mm³` (all `38` adjacent pairs + `2` diagonal + `8` `-Z` drop steps), `0.000000 mm³` (`216` wedge checks), `0.000001 mm³` (`108` tab-wedge) | **Zero** unintended interpenetration; see preload note below |
| Tab-vs-plate axial draw-step preload | `0.000000 mm³` (custom script shifted `TAB_THROAT_U = 12.42` and added `0.10 mm` gap) | `0.055342–0.055356 mm³` per plate at `0.00 mm` flush butt; `0.000000 mm³` at `-0.06 mm/side` preload relief | Pre-existing intentional `TAB_HOOK_DRAW_STEP_MM = 0.08` (`retStepY = 12.44` vs `uThroat = 12.50`) from `59f1262`, not introduced by PR #18 |
| Manifold status (backing slabs + connector parts) | `24/24` plates + `3/3` templates strictly 2-manifold (`0` non-manifold) | `24/24` `emitBackedSlabWithTabSlots` backing slabs + `24/24` flush front bodies + `HookTab` (`396` tris) + `LockWedge` (`60` tris) strictly 2-manifold (`0` non-manifold, `0` boundary, `0` degenerate) | All PR #18 geometry is 100% watertight; see pre-existing 2-color contour note below |

---

## What PR #18 (`712f84d`) Actually Changed Geometrically

Reading `git show 712f84d` (merged via PR #18 *"Upgrade connector and seamline geometry for flush, aligned, light-tight joints"*) shows six concrete geometry/algorithm changes in `src/lib/mesh3mf.ts` (plus UI default updates in `src/App.tsx`, `src/components/Inspector.tsx`, and `src/lib/projectConfig.ts`):

1. **Flush front-face seam (`DEFAULT_CONNECTOR_ELEPHANT_FOOT_MM`: `0.15 → 0`).** Removes the default `0.15 mm/side` (`0.30 mm` total) front-face V-groove chamfer over `z = 0..0.20 mm` so adjacent face-down plates butt flush at `z = 0` (`0.00 mm` nominal gap, `0.00 mm` V-groove).
2. **Symmetric 45° bidirectional V-registration lugs and sockets on shiplap (`lapLugUAtZ`).** Replaces the earlier one-sided monotonic ramp (`vLugExtra = 0.32` rising continuously to `slabTopZ`) with a symmetric triangular V-ridge (`vLugHalf = min(0.20, (slabTopZ - zMaleEnd) * 0.5) = 0.20 mm`), peaking at `zLugPeak = 1.74 mm` (`0.80 mm` male overhang vs `1.00 mm` female socket recess = `0.20 mm` axial clearance) and tapering back to the `0.60 mm / 0.80 mm` shiplap shoulders at `slabTopZ = 1.94 mm`. Socket lateral clearance was widened from `0.10 mm/side` to `0.18 mm/side` (`wBase: 2.60/2.78`, `wTip: 2.15/2.33`). Verified via Blender `EXACT` boolean drop-path checks (`+8.00, +1.50, +0.25, +0.10 mm` on both horizontal and vertical male-onto-female seams): the `0.80 mm` male lug peak passes the `0.80 mm` female socket mouth cleanly during straight `-Z` drop-in with `0.000000 mm³` collision.
3. **45° Keystone slot-mouth lead-in funnel (`TAB_SLOT_LEAD_IN_MM = 0.30 mm`).** Inside `emitBackedSlabWithTabSlots`, flares the upper `0.30 mm` (`z = 4.04..4.34 mm`) of the half-slot throat (`±0.30 mm` outward: half-width `3.175 → 3.475 mm`) and slot end (`+0.30 mm`: `18.50 → 18.80 mm`) for easier tab/wedge drop-in while keeping the flat 90° retention ledges and bridged ceilings intact.
4. **Non-shiplap rear micro-relief (`SEAM_REAR_RELIEF_MM = 0.10 mm`).** Adds a `0.10 mm/side` rear backing-edge relief (`z = slabTopZ - 0.10 .. slabTopZ`) when `seamShiplap` is disabled (inactive here because `seamShiplap: true` is the default).
5. **Upgraded `computeContentAwareSeamCuts` in `src/lib/mesh3mf.ts`.** Separates along-seam detail energy (penalized) from cross-seam edge gradient (rewarded so cuts snap onto color boundaries): `score = 0.68 * meanLum + 0.22 * alongDetail + 0.18 * (1 - min(1, crossEdge))`, and adds per-axis `maxPlateSpanX`/`maxPlateSpanY` with lookahead `minCut = totalCells - (segCount - i) * maxSegCells` so shifts never push downstream plates past the `256 mm` print bed.
6. **Tighter collinearity tolerance in `clipSingleShellAtMaxX` (`1e-3 → 1e-5`)** and per-segment `segWidthMm`/`segHeightMm` propagation in `PlatesPreview.tsx`.

*(Companion PRs on `main`: #15 code health & decomposition, #16 Blood WASM hot-path acceleration — active during this export, #17 product bundle, #19 export/greedy-mesher performance.)*

### Non-Blocking Findings on `main` (Not Modified Per Rules)

- **Pre-existing 2-color contour border pinch edges (not a PR #15–#19 regression):** While all `24/24` PR #18 backing slabs (`emitBackedSlabWithTabSlots`, `z = 0.74..4.34 mm`) are strictly 2-manifold (`0` non-manifold, `0` boundary, `0` degenerate), auditing the full 2-color `.3mf` detail layers (`z < 0.74 mm` from `extractContoursAtThreshold` + `emitPolyWithHoles`) shows `2–12` vertical non-manifold pinch edges on `20/24` `Black` detail meshes (and `2` on `R1C3` `White`) where contour loops touch the outer plate border. Checking pre-#15 commit `3629108` confirmed the exact same `20` pinch edges on `R1C1` Black — this is pre-existing in the 2-color contour path, not caused by PRs #15–#19.
- **Stale pre-#18 copies outside `src/lib/mesh3mf.ts`:** `src/lib/panelPlanning.ts` still carries a pre-#18 copy of `computeContentAwareSeamCuts` (used by UI previews, without `crossEdge` or lookahead `minCut`), and `src/lib/workspaceStorage.ts` still falls back to `connectorElephantFootMm ?? 0.15` when loading legacy stored configs. Actual `.3mf` export via `src/lib/mesh3mf.ts` uses PR #18's upgraded code and `0.00 mm` default.
- **Intentional Keystone draw-step preload:** `buildTabHookConnectorMesh()` (`retStepY = 12.44 mm`) engages `emitBackedSlabWithTabSlots` (`uThroat = 12.50 mm`) with `0.06 mm` axial draw preload (`0.05535 mm³` per plate across every one of the 108 Keystones at `0.00 mm` flush CAD contact) to pull seams tight in PLA (`TAB_HOOK_DRAW_STEP_MM = 0.08`, pre-existing since `59f1262`). Relieving the `0.06 mm` preload yields `0.000000 mm³` across all `216` half-slots, confirming zero unintended shaft, crush-rib, hook-bay, or bridged-lip interference.

---

## Are Seams Visibly Tighter? (Before / After Close-Up Crop)

![Before/after 4-plate corner close-up crop](seam_comparison_crop.png)

**Verdict: Yes — dramatically tighter physically across bright and mid-tone regions, with an honest trade-off from straight vs curved seams.**

- **Elimination of the physical V-groove trench (major win from PR #18):** In the baseline crop (left), the `0.40 mm` physical trench (`0.10 mm` gap + `0.15 mm/side` elephant-foot chamfer) draws a solid pitch-black crosshair straight through the bright shoji screen mullions, bright wooden handrail, and sunlit roof-tile highlights (`1.06%` of the `720×720` crop is `< 0.04` luminance; `2.29%` of the bright upper shoji strip drops below `0.06`, down to `0.0000`). On current `main` (right), removing the V-groove (`0.00 mm` nominal gap, `0.00 mm` chamfer) completely eliminates the black trench across bright artwork (`0.00%` `< 0.04` pixels across the entire crop; `0.00%` `< 0.06` across the shoji strip, min `0.1602`). In `front.png`, the sunset sky, clouds, and ocean water read cleanly with no grid-line cuts.
- **Selective dark-edge masking in dark shadow regions:** Where artwork luminance is `≤ 0.35`, `src/lib/mesh3mf.ts`'s `0.45 mm/side` (`0.90 mm` total) selective dark-edge mask prints black PLA along the seam border so no light leaks through the joint. At macro close-up distance (`front-closeup.png`), those masked dark dashes are visible along the dark railing underside and dark blue roof tiles (though in real viewing at gallery distance in `front.png`, they blend into the dark shadows).
- **Straight content-aware shifts (`main`) vs curved DP routing (baseline):** Because `src/lib/mesh3mf.ts` shifts full straight cut lines within `±10 mm` rather than curving polylines locally (`±15 mm` DP), the vertical cut `V3` (`+0.80 mm`) sits near the middle of the wooden railing/tiles rather than bending onto the left shoji timber post as baseline's curved polyline did, giving a smaller sRGB seam-luminance drop (`+3.29%` mean sRGB / `+6.70%` app TD metric vs `+10.68%` curved DP). Conversely, in open twilight sky (`R1–R2`), straight cuts avoid the wavy jogs that made baseline's curved seams slightly noticeable across smooth sky gradients.

---

## Content-Aware Seam Cuts (`src/lib/mesh3mf.ts`, `resolutionMm = 0.4`, `window = 10 mm`)

| Seam | Nominal (mm) | Chosen (mm) | Shift (mm) | App TD Lum (`nom → chosen`) | App Gain | 1 mm sRGB Lum (`nom → chosen`) | sRGB Gain |
|---|---:|---:|---:|---:|---:|---:|---:|
| Vertical #1 (`C1\|C2`, back X) | `220.00` | `230.00` | `+10.00` | `0.3157 → 0.2845` | `+9.89%` | `0.5114 → 0.4811` | `+5.93%` |
| Vertical #2 (`C2\|C3`, back X) | `440.00` | `438.80` | `-1.20` | `0.2037 → 0.1931` | `+5.23%` | `0.4099 → 0.3942` | `+3.84%` |
| Vertical #3 (`C3\|C4`, back X) | `660.00` | `660.80` | `+0.80` | `0.1663 → 0.1648` | `+0.93%` | `0.3569 → 0.3561` | `+0.21%` |
| Horizontal #1 (`R6\|R5`, world Y) | `180.00` | `173.60` | `-6.40` | `0.2216 → 0.1960` | `+11.54%` | `0.4268 → 0.4050` | `+5.11%` |
| Horizontal #2 (`R5\|R4`, world Y) | `360.00` | `351.60` | `-8.40` | `0.1750 → 0.1580` | `+9.71%` | `0.3644 → 0.3518` | `+3.45%` |
| Horizontal #3 (`R4\|R3`, world Y) | `540.00` | `538.00` | `-2.00` | `0.1423 → 0.1314` | `+7.66%` | `0.3277 → 0.3167` | `+3.36%` |
| Horizontal #4 (`R3\|R2`, world Y) | `720.00` | `716.80` | `-3.20` | `0.1826 → 0.1784` | `+2.29%` | `0.3735 → 0.3630` | `+2.82%` |
| Horizontal #5 (`R2\|R1`, world Y) | `900.00` | `908.00` | `+8.00` | `0.3072 → 0.2934` | `+4.49%` | `0.5288 → 0.5203` | `+1.61%` |

---

## Per-Plate Dimensions & Manifold Verification (All 24 Plates)

All `24` backing slabs exported verbatim from `src/lib/mesh3mf.ts` (`emitBackedSlabWithTabSlots`), all `24` flush front bodies, and both standalone Keystone connector parts (`HookTab`: `396` tris, `289.720 mm³`; `LockWedge`: `60` tris, `232.875 mm³`) are strictly 2-manifold (`0` non-manifold, `0` boundary, `0` degenerate). The rightmost column records the pre-existing 2-color contour detail-layer border pinch count (`Black / White`) for full transparency.

| Order | Plate | Nominal W × H (mm) | Printed Bed W × H (mm) | Half-Slots | Slab Tris | Backing Slab Manifold (`nm/bnd/deg`) | Full 2-Color Contour Detail (`Blk/Wht nm`, pre-existing) |
|---:|---|---:|---:|---:|---:|---|---|
| 1 | `R6C4` | `219.20 × 173.60` | `219.20 × 173.60` | `5` | `1484` | PASS (`0 / 0 / 0`) | `2 / 0` |
| 2 | `R6C3` | `222.00 × 173.60` | `222.80 × 173.60` | `7` | `2068` | PASS (`0 / 0 / 0`) | `4 / 0` |
| 3 | `R6C2` | `208.80 × 173.60` | `209.60 × 173.60` | `7` | `2068` | PASS (`0 / 0 / 0`) | `6 / 0` |
| 4 | `R6C1` | `230.00 × 173.60` | `230.80 × 173.60` | `5` | `1484` | PASS (`0 / 0 / 0`) | `4 / 0` |
| 5 | `R5C4` | `219.20 × 178.00` | `219.20 × 178.80` | `9` | `2596` | PASS (`0 / 0 / 0`) | `4 / 0` |
| 6 | `R5C3` | `222.00 × 178.00` | `222.80 × 178.80` | `12` | `3444` | PASS (`0 / 0 / 0`) | `12 / 0` |
| 7 | `R5C2` | `208.80 × 178.00` | `209.60 × 178.80` | `12` | `3444` | PASS (`0 / 0 / 0`) | `6 / 0` |
| 8 | `R5C1` | `230.00 × 178.00` | `230.80 × 178.80` | `9` | `2596` | PASS (`0 / 0 / 0`) | `0 / 0` |
| 9 | `R4C4` | `219.20 × 186.40` | `219.20 × 187.20` | `9` | `2596` | PASS (`0 / 0 / 0`) | `8 / 0` |
| 10 | `R4C3` | `222.00 × 186.40` | `222.80 × 187.20` | `12` | `3444` | PASS (`0 / 0 / 0`) | `4 / 0` |
| 11 | `R4C2` | `208.80 × 186.40` | `209.60 × 187.20` | `12` | `3444` | PASS (`0 / 0 / 0`) | `4 / 0` |
| 12 | `R4C1` | `230.00 × 186.40` | `230.80 × 187.20` | `9` | `2596` | PASS (`0 / 0 / 0`) | `2 / 0` |
| 13 | `R3C4` | `219.20 × 178.80` | `219.20 × 179.60` | `9` | `2596` | PASS (`0 / 0 / 0`) | `6 / 0` |
| 14 | `R3C3` | `222.00 × 178.80` | `222.80 × 179.60` | `12` | `3444` | PASS (`0 / 0 / 0`) | `6 / 0` |
| 15 | `R3C2` | `208.80 × 178.80` | `209.60 × 179.60` | `12` | `3444` | PASS (`0 / 0 / 0`) | `0 / 0` |
| 16 | `R3C1` | `230.00 × 178.80` | `230.80 × 179.60` | `9` | `2596` | PASS (`0 / 0 / 0`) | `10 / 0` |
| 17 | `R2C4` | `219.20 × 191.20` | `219.20 × 192.00` | `9` | `2596` | PASS (`0 / 0 / 0`) | `0 / 0` |
| 18 | `R2C3` | `222.00 × 191.20` | `222.80 × 192.00` | `12` | `3444` | PASS (`0 / 0 / 0`) | `6 / 0` |
| 19 | `R2C2` | `208.80 × 191.20` | `209.60 × 192.00` | `12` | `3444` | PASS (`0 / 0 / 0`) | `4 / 0` |
| 20 | `R2C1` | `230.00 × 191.20` | `230.80 × 192.00` | `9` | `2596` | PASS (`0 / 0 / 0`) | `2 / 0` |
| 21 | `R1C4` | `219.20 × 172.00` | `219.20 × 172.80` | `5` | `1484` | PASS (`0 / 0 / 0`) | `0 / 0` |
| 22 | `R1C3` | `222.00 × 172.00` | `222.80 × 172.80` | `7` | `2068` | PASS (`0 / 0 / 0`) | `2 / 2` |
| 23 | `R1C2` | `208.80 × 172.00` | `209.60 × 172.80` | `7` | `2068` | PASS (`0 / 0 / 0`) | `8 / 0` |
| 24 | `R1C1` | `230.00 × 172.00` | `230.80 × 172.80` | `5` | `1484` | PASS (`0 / 0 / 0`) | `6 / 0` |

### Mechanical Lock Verification (`KS_H_2_2_0`, `R4C3|R5C3`)

- `+1.0 mm` normal pull across seam: `3.6955 mm³` interference (locked by hooked retention ledges).
- `+1.0 mm` Z-lift of seated tab: `5.0553 mm³` interference (captured beneath bridged half-slot ceilings).
- `0.5 mm` tangential inward prong flex: `23.2380 mm³` interference against seated locking wedge.

---

## Artifacts in `render/keystone-4x6-v2/`

- `front.png` — `1920 × 1080` straight-on gallery wall view (Cycles CPU, 32 spp).
- `front-closeup.png` — `1920 × 1080` macro close-up on the same 4-plate corner (`R5C3 #6`, `R5C4 #5`, `R4C3 #10`, `R4C4 #9` at `x_back = 660.80 mm, y = 351.60 mm`; Cycles CPU, 48 spp).
- `seam_comparison_crop.png` — Side-by-side exact center `720 × 720` crop comparing `render/keystone-4x6/front-closeup.png` vs `render/keystone-4x6-v2/front-closeup.png`.
- `back.png` — `2400 × 1800` mirrored back view with all `108` amber Keystones, plate assembly badges `1–24`, and legend card (Cycles CPU, 24 spp).
- `assembly.mp4` — `1280 × 720`, H.264 (`yuv420p`), `10.50 s` (`105` frames @ `10 fps`), silent, back-view `-Z` drop-in assembly (sidebar `x ∈ [18, 378]`, animated panel envelope `x ≥ 549.8`, `171.8 px` clear margin).
- `seam_map.png` — Front-view seam overlay comparing nominal grid vs PR #18 content-aware cuts, all `108` Keystones, and close-up corner ring.
- `layout_plan.json`, `verification.json`, and pipeline scripts (`prepare_artwork.py`, `export_from_main.mjs`, `build_and_verify.py`, `render_stills.py`, `render_video.py`, `compose_outputs.py`).
