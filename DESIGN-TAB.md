# PanelForge Separate Double-Ended Tab Connectors (`connectors-v2`)

## Why a New Design

Physical prints of the snap-latch bowtie keys from `557d3c1` slipped out of their sockets under light load. Five geometric issues drove that failure:
1. Barbs were only `0.25–0.42 mm` deep.
2. Retention faces were `45°` ramps rather than flat blocking faces, so pull load generated a force component pushing the barbs inward.
3. Barbs sat on the same compliant arms that flex, so there was nothing blocking inward flex after seating.
4. Shallow `8°` dovetail flanks held tension mostly through friction.
5. Cross-sections showed visible clearance between the barb and pocket ledge.

Emilio's reference sketch (`/workspace/panels-connectors/tab-reference.png`) showed a rectangular tab sliding into a matching rectangular slot. Per Emilio's update, **connectors are printed separately and flat on the bed** rather than integrated into the plates, because the plates shrink as they cool and integrated tabs lose dimensional accuracy. Both variants below are therefore **separate double-ended tabs**: one end engages a slot in Plate A, and the other end engages a slot in Plate B. Plates remain printed **face-down** (art on the bed).

All seam-hiding features stay intact: content-aware seam cuts, `45°` backing shiplap, selective dark-edge mask, seam-only elephant-foot compensation, and V-registration lugs/sockets. The previous `back-keys` bowtie style remains selectable as a legacy option, while `tab-hook` is the new default.

---

## 1. Variant Overview & Dimensions

Default 2-color print profile: `layerHeightMm = 0.08 mm`, `variableLayerHeights = true`, `earlyLayerHeightMm = 0.06 mm`, `backingLayerHeightMm = 0.20 mm`, `baseLayers = 6` (`1.20 mm` slab backing), `whiteLayers = 10` (`0.74 mm` detail art).

### Primary Variant (Default): `tab-hook` — Hooked Split Tab + Locking Wedge

A symmetric double-ended split tab (`36.00 mm` total length, `18.00 mm` overlap per plate) with two outward-hooked prongs on each end and a central split bridge. Each prong carries a flat `90°` retention face and a thin outer axial draw step, clicks into a recessed bay beneath a bridged horizontal Z-lip in the plate backing, and is trapped between the `0.60 mm` solid black floor and the `1.00 mm`-thick bridged lip. A separate flat-printed **locking wedge** drops into the split after seating, sitting flush with the top of the raised boss and physically blocking inward prong flex so hooks cannot collapse under load.

| Parameter | Value | Source Constant / Note |
|---|---:|---|
| Total tab length | `36.00 mm` (`18.00 mm` / side) | `TAB_HOOK_TAB_HALF_LEN_MM = 18.0` |
| Slot depth | `3.00 mm` (`15 × 0.20 mm` layers) | `TAB_SLOT_DEPTH_MM = 3.0` |
| Slot throat length (`u_throat`) | `12.50 mm` | `TAB_HOOK_THROAT_LEN_MM = 12.5` |
| Slot total length (`u_end`) | `18.50 mm` (`0.50 mm` end clearance) | `TAB_HOOK_SLOT_LEN_MM = 18.5` |
| Bridged lip cavity height (`dz`) | `2.00 mm` (under `1.00 mm` thick lip) | `TAB_HOOK_CAVITY_H_MM = 2.0` |
| Shaft half-width | `3.00 mm` (`6.00 mm` wide shaft) | `TAB_HOOK_SHAFT_HALF_W_MM = 3.0` |
| Nominal slot throat half-width | `3.175 mm` (`3.00 + 0.175`) | Default `0.10` + `0.075` shrinkage assumption |
| Nominal slot recess half-width | `4.475 mm` (`4.20 + 0.175 + 0.10`) | Hook bay width |
| Hook outer half-width | `4.20 mm` (`8.40 mm` across hooks) | `TAB_HOOK_OUTER_HALF_W_MM = 4.2` |
| Hook engagement per prong | **`1.025 mm`** nominal (`0.95–1.10 mm` sweep) | `4.20 - 3.175` (vs `1.20 mm` past shaft) |
| Split half-width | `1.65 mm` (`3.30 mm` split channel) | `TAB_HOOK_SPLIT_HALF_W_MM = 1.65` |
| Prong thickness (`t`) | `1.35 mm` | `3.00 - 1.65` |
| Central bridge half-length | `1.80 mm` (`3.60 mm` solid bridge) | `TAB_HOOK_BRIDGE_HALF_LEN_MM = 1.8` |
| Hook crest Y (`L_eff = 12.70 mm`) | `14.50 mm` (`14.50 - 1.80 = 12.70 mm`) | `TAB_HOOK_CREST_Y_MM = 14.5` |
| Tip half-width (chamfered lead-in) | `2.55 mm` (`25.2°` lead-in) | `atan((4.20 - 2.55) / (18.00 - 14.50))` |
| Hook ear height | `1.80 mm` (`0.20 mm` below lip underside) | `TAB_HOOK_HEIGHT_MM = 1.8` |
| Prong / bridge height | `2.40 mm` | `TAB_HOOK_PRONG_HEIGHT_MM = 2.4` |
| Lateral crush ribs (2 per outer flank) | `0.15 mm` proud × `0.60 mm` wide | `y = 4.5..5.1`, `9.0..9.6 mm` |
| Retention face geometry | Flat `90°` at `y = ±12.52 mm` (`x = 3.00..3.85`) | Plus `0.08 mm` axial draw step at `y = ±12.44 mm` |
| Locking wedge strap | `0.60 mm` thick × `3.20 mm` wide × `30.0 mm` long | Sits flush at `3.00 mm` above floor |
| Locking wedge tines | `2 × 1.80 mm` straight + `0.40 mm` `45°` tip bevel | `y ∈ [2.20, 15.00]` & `[-15.00, -2.20]`, `2.80 mm` total height |

**How `tab-hook` pulls the seam closed:** when the tab drops into both slots and the prongs release, the `0.08 mm` outer step (`x = 3.85..4.20 mm`) sits `0.08 mm` closer to the central bridge than the main flat face (`x = 3.00..3.85 mm`), drawing both plates inward against the seam plane while the main flat `90°` face resists pull-apart directly in solid compression/shear. Inserting the locking wedge removes flex compliance so the hooks cannot walk out even under strong seam bending or tension.

### Alternative Variant: `tab-dovetail` — Rigid Dovetail Tab with End Z-Latches

A rigid double-ended dovetail (`32.00 mm` total length, `16.00 mm` overlap per plate, `2.80 mm` height in a `3.00 mm` slot) that drops straight in from behind (`-Z`). Load across the seam goes entirely through solid dovetail shoulders (`10.49°` self-locking flank angle, strictly below the assumed `11.31°` PLA friction angle at `μ = 0.20`, `2.50 mm` shoulder capture per side = `5.00 mm` total). Vertical lift-out retention is decoupled from the load-bearing flanks using a small cantilever flexure beam at each end with a flat `90°` horizontal retention step snapping beneath a bridged end ceiling.

| Parameter | Value | Source Constant / Note |
|---|---:|---|
| Total tab length | `32.00 mm` (`16.00 mm` / side) | `TAB_DOVETAIL_TAB_HALF_LEN_MM = 16.0` |
| Slot depth | `3.00 mm` (`15 × 0.20 mm` layers) | `TAB_SLOT_DEPTH_MM = 3.0` |
| Throat length (`u_neck`) | `2.50 mm` | `TAB_DOVETAIL_NECK_LEN_MM = 2.5` |
| Slot end wall (`u_end`) | `16.20 mm` (`0.20 mm` end clearance) | `TAB_DOVETAIL_END_LEN_MM = 16.2` |
| End latch bay length (`u_bay`) | `17.00 mm` | `TAB_DOVETAIL_LATCH_BAY_LEN_MM = 17.0` |
| End latch bay half-width | `2.80 mm` (`5.60 mm` straight bridge span) | `TAB_DOVETAIL_LATCH_BAY_HALF_W_MM = 2.8` |
| End latch cavity height (`dz`) | `1.40 mm` (under `1.60 mm` thick roof) | `TAB_DOVETAIL_LATCH_CAVITY_H_MM = 1.4` |
| Throat / head half-width | `3.00 mm` / `5.50 mm` | `TAB_DOVETAIL_THROAT/HEAD_HALF_W_MM` |
| Dovetail flank slope / angle | `0.1852` (**`10.49°`**, `< 11.31°`) | `(5.50 - 3.00) / (16.00 - 2.50)` |
| Connector height | `2.80 mm` (`0.20 mm` sub-flush in slot) | `TAB_DOVETAIL_HEIGHT_MM = 2.8` |
| Lateral crush ribs (2 per flank) | `0.15 mm` proud × `0.60 mm` wide | `y = 6.0..6.6`, `11.0..11.6 mm` |
| End flexure beam | `0.85 mm` thick, anchored at `x = +4.25 mm` | Free tip at `x = -3.60 mm`, `1.15 mm` relief cutout |
| End Z-latch nose | `x ∈ [-2.60, -1.20 mm]`, `0.45 mm` engagement | Center at `-1.90 mm` (`L_eff = 6.15 mm`), 180°-rotated on `-y` |
| Nose lead-in & retention step | `45°` bottom lead-in (`z = 0..0.55 mm`), flat `90°` step at `z = 1.20 mm` | `0.20 mm` clearance below `1.40 mm` ceiling |

---

## 2. Plate Shrinkage Assumption

> **ASSUMPTION (to be validated by printing `tab-coupon.3mf`):**
> Printed plates shrink more than the small flat-printed connectors. This design assumes **`0.075 mm` per side (`0.15 mm` total slot width shrinkage)**, modeled as roughly `0.3%` linear PLA cooling shrinkage plus `~0.055 mm`/side FDM inner-wall shrinkage.

- At the default app clearance setting (`connectorClearanceMm = 0.10 mm`), slot walls are modeled at `0.10 + 0.075 = 0.175 mm`/side larger than the tab shaft.
- Subtracting the assumed `0.075 mm`/side shrinkage leaves `0.10 mm`/side nominal effective clearance, so the `0.15 mm` narrow crush ribs compress by `0.05 mm` locally while the full body never binds or warps the panel.
- The test coupon sweeps slot wall clearance per side across **`0.10`, `0.18`, and `0.25 mm`/side** so physical prints bracket both zero-shrinkage and higher-shrinkage outcomes directly.

---

## 3. Mechanics Estimates (Beam Theory)

> **ESTIMATES ONLY — NOT MEASURED VALUES.**
> All strains and forces below are analytical cantilever-beam estimates assuming isotropic linear-elastic PLA (`E = 3200 MPa`, sliding friction `μ = 0.20`, friction angle `atan(0.20) = 11.31°`). Real FDM prints vary with layer bonding, print direction, infill, and actual filament modulus.

Formulas used in `computeTabHookMetrics` and `computeTabDovetailMetrics`:
- Peak bending strain: `ε_max = (3 · t · δ) / (2 · L_eff²)`
- Second moment of area: `I = (h · t³) / 12`
- Beam stiffness: `k = (3 · E · I) / L_eff³`
- Normal flex force per beam: `F_n = k · δ`
- Estimated insertion force:
  - `tab-hook` (4 prongs, `tanLead = (4.20 - 2.55) / (18.00 - 14.50) = 0.4714`): `F_ins = 4 · F_n · (tanLead + μ) / (1 - μ · tanLead)`
  - `tab-dovetail` (2 end latches, `45°` lead-in, `tanLead = 1.0`): `F_ins = 2 · F_n · (1 + μ) / (1 - μ)`
- Seated crush-rib interference: `max(0, 0.15 - (slotWallClearance - 0.075))`

### `tab-hook` Estimates (`t = 1.35 mm`, `L_eff = 12.70 mm`, `h = 2.40 mm`, `k = 2.306 N/mm`)

| Slot Wall Clearance / Side (mm) | Assumed Eff. Clearance (mm) | Crush-Rib Interf. (mm) | Hook Eng. / Prong (mm) | Peak Defl. `δ` (mm) | Peak Strain (%) | Seated Strain (%) | Est. `F_n` / Prong (N) | Est. `F_ins` Total (N) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `0.100` (tight coupon) | `0.025` | `0.125` | `1.100` | `1.100` | `1.38%` | `0.00%` | `2.54` | `7.52` |
| `0.175` (default nom.) | `0.100` | `0.050` | `1.025` | `1.025` | `1.29%` | `0.00%` | `2.36` | `7.01` |
| `0.180` (mid coupon) | `0.105` | `0.045` | `1.020` | `1.020` | `1.28%` | `0.00%` | `2.35` | `6.98` |
| `0.250` (loose coupon) | `0.175` | `0.000` | `0.950` | `0.950` | `1.19%` | `0.00%` | `2.19` | `6.50` |

### `tab-dovetail` Estimates (`t = 0.85 mm`, `L_eff = 6.15 mm`, `h = 2.80 mm`, `k = 5.914 N/mm`, dovetail angle `10.49°`)

| Slot Wall Clearance / Side (mm) | Assumed Eff. Clearance (mm) | Crush-Rib Interf. (mm) | Latch Eng. (mm) | Peak Defl. `δ` (mm) | Peak Strain (%) | Seated Strain (%) | Est. `F_n` / Latch (N) | Est. `F_ins` Total (N) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `0.100` (tight coupon) | `0.025` | `0.125` | `0.450` | `0.450` | `1.52%` | `0.00%` | `2.66` | `7.98` |
| `0.175` (default nom.) | `0.100` | `0.050` | `0.450` | `0.450` | `1.52%` | `0.00%` | `2.66` | `7.98` |
| `0.180` (mid coupon) | `0.105` | `0.045` | `0.450` | `0.450` | `1.52%` | `0.00%` | `2.66` | `7.98` |
| `0.250` (loose coupon) | `0.175` | `0.000` | `0.450` | `0.450` | `1.52%` | `0.00%` | `2.66` | `7.98` |

Key checks:
- Peak insertion strain stays comfortably below `2.0%` (`1.19–1.38%` for `tab-hook`, `1.52%` for `tab-dovetail`).
- Seated bending strain drops to **`0.00%`** once clicked home; load passes through solid plastic.
- Seated crush-rib interference stays **`0.00–0.125 mm`** locally on narrow `0.60 mm`-wide ribs, well below the `~0.33 mm` full-flank interference that warped panels in `553bf83`.

---

## 4. Solid Floor, Local Boss Thickness & Filament Impact

The joint lives strictly in the backing behind the art. `CONNECTOR_MIN_BLACK_FLOOR_MM = 0.60 mm` (`3 × 0.20 mm` backing layers) is strictly enforced above the art (and above the `0.40 mm` gray buffer in 3-color mode). Only local raised strips/bosses along the slot sites grow thicker — the rest of the panel stays at its normal `1.20 mm` backing.

| Mode (default `0.08/0.06/0.20 mm`, `6` base layers) | Detail Art Z | Art Top Z | Pocket Floor Z | Slab Top Z | Boss Extra Height | Boss Top Z | Slot Depth |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2-color (`Black + White`) | `0.74 mm` | `0.74 mm` | `1.34 mm` | `1.94 mm` | **`+2.40 mm`** (12L) | `4.34 mm` | `3.00 mm` (15L) |
| 3-color (`Black + White + Gray`) | `0.74 mm` | `1.14 mm` | `1.74 mm` | `1.94 mm` | **`+2.80 mm`** (14L) | `4.74 mm` | `3.00 mm` (15L) |

Estimated filament impact (`estimateConnectorFilamentImpact`, `PLA = 0.00124 g/mm³`, sample `180 × 360 mm` 2-section panel with `3` tabs):
- `tab-hook`: local bosses + tabs **`+3.35 g` (`+2.13%`)** vs thickening the whole panel **`+190.54 g` (`+121.05%`)** — saves `187.18 g`.
- `tab-dovetail`: local bosses + tabs **`+2.94 g` (`+1.87%`)** vs thickening the whole panel **`+190.02 g` (`+120.38%`)** — saves `187.07 g`.

---

## 5. Print Orientation & Support-Free Geometry

- **Panel plates (face-down, art at `z = 0`, backing upward in `+Z`):**
  - No supports needed.
  - The `tab-hook` Z-retention lip overhangs `1.30 mm` inward on each side across a straight, fully anchored **`6.00 mm` bridge span** (`u = 12.50..18.50 mm`, `1.00 mm` thick roof at `dz = 2.00..3.00 mm`).
  - The `tab-dovetail` end latch bay has a straight, fully anchored **`5.60 mm` bridge span** (`x ∈ [-2.80, +2.80]`, `1.60 mm` thick roof at `dz = 1.40..3.00 mm`).
  - Continuous backing shiplap remains `45°` with `0.20 mm` clearance.
- **Connectors (flat on the bed, `z = 0`):**
  - `tab-hook`: printed flat with zero overhangs (hooks are `z = 0..1.80 mm`, prongs step inward at `z = 1.80 mm` up to `2.40 mm`).
  - `tab-hook-wedge`: printed flat strap-down (`z = 0..0.60 mm`), two tines rise vertically to `2.40 mm` with `45°` inward bevel tips to `2.80 mm` (zero overhangs).
  - `tab-dovetail`: printed flat right-side up (`z = 0..2.80 mm`). The end latch nose starts with a **`45°` bottom lead-in flare** (`z = 0.00..0.55 mm`, zero supports) and steps inward cleanly at the flat `z = 1.20 mm` retention face.

---

## 6. 2D Grid Assembly Order (Horizontal & Vertical Seams)

Both `tab-hook` and `tab-dovetail` insert **straight down (`-Z`) from the back of the panel** into matching open slot mouths, so horizontal and vertical seams work identically.

### General `M × N` Grid Order
1. Lay row `1` plates (`R1C1`, `R1C2`, ..., `R1CN`) face-down on a flat table, aligning V-registration lugs and sockets along each vertical seam.
2. Drop connectors straight down (`-Z`) into each vertical seam slot between adjacent Row 1 plates (and press locking wedges flat into the split for `tab-hook`).
3. Lay Row `2` starting at `R2C1`, align its horizontal seam to `R1C1`, and drop its horizontal-seam connectors straight down (`-Z`).
4. Continue across Row `2` (`R2C2`, ..., `R2CN`), then repeat for Rows `3..M`.

### Panel Already Surrounded on Two Sides (e.g., `R2C2` next to `R1C2` and `R2C1`)
Because neither tab requires lateral sliding along the seam or tilting the panel after placement:
1. Lower `R2C2` directly into place face-down on the flat table, mating both the horizontal V-registration seam (`R1C2`) and vertical V-registration seam (`R2C1`) at the same time.
2. For **`tab-hook`**:
   - Squeeze the prongs gently inward by hand (`~2.4 N` per prong at nominal, `1.29%` strain — well inside PLA's elastic range).
   - Drop the tab straight down (`-Z`) into the open center channel of both opposing slots until it bottoms cleanly on the `0.60 mm` floor.
   - Release so all 4 hooks click outward behind the 4 flat `90°` ledges and underneath the 4 bridged horizontal lips.
   - Press the **locking wedge** straight down (`-Z`) into the split until its `0.60 mm` strap sits flush with the top of the raised boss.
   - Repeat for every slot on both the horizontal seam and vertical seam.
3. For **`tab-dovetail`**:
   - Align the dovetail tab over both opposing slot mouths and press straight down (`-Z`) until both end Z-latches click beneath the bridged end ceilings (`~8.0 N` total estimated insertion force).

---

## 7. Single-Color Dual-Variant Test Coupon

- **File:** `/workspace/panels-connectors/exports-tab/coupon.3mf` (copied to `/workspace/panels-connectors/tab-coupon.3mf`).
- **Single-color:** `filament_colour: ["#18181B"]`, `30` objects on **`1` plate** (`256 × 256 mm`), bounds `X ∈ [14.0, 209.6] mm`, `Y ∈ [10.58, 244.5] mm`, `0` overlaps, **every object and part on extruder 1**.
- **Row contents** (each pair of plates is `60 × 37 mm` with full unscaled `3.00 mm` slot depth and `2` slots; flat-printed tabs sit to the right of each pair):

| Row | Label on Plate | Variant | Slot Wall Clearance / Side | Edge Notches | Parts Included |
|---:|---|---|---:|---:|---|
| 1 | `H .10 A` / `H .10 B` | `tab-hook` | `0.10 mm` | `1` | Plate A, Plate B, 2× hook tabs, 2× locking wedges |
| 2 | `H .18 A` / `H .18 B` | `tab-hook` | `0.18 mm` | `2` | Plate A, Plate B, 2× hook tabs, 2× locking wedges |
| 3 | `H .25 A` / `H .25 B` | `tab-hook` | `0.25 mm` | `3` | Plate A, Plate B, 2× hook tabs, 2× locking wedges |
| 4 | `D .10 A` / `D .10 B` | `tab-dovetail` | `0.10 mm` | `4` | Plate A, Plate B, 2× dovetail tabs |
| 5 | `D .18 A` / `D .18 B` | `tab-dovetail` | `0.18 mm` | `5` | Plate A, Plate B, 2× dovetail tabs |
| 6 | `D .25 A` / `D .25 B` | `tab-dovetail` | `0.25 mm` | `6` | Plate A, Plate B, 2× dovetail tabs |

All embossed labels are raised `+0.40 mm` on the slab backing (`z = 1.94..2.34 mm`), placed clear of the `+2.40 mm` slot bosses.

---

## 8. Generated Exports (`/workspace/panels-connectors/exports-tab/`)

| File | Size | Details |
|---|---:|---|
| `sample-project.3mf` | `96,774` B | 3 plates (`panel_01_s1`, `panel_01_s2`, separate `Connector_Tabs` plate with 3 hooks + 3 wedges) |
| `coupon.3mf` (+ `../tab-coupon.3mf`) | `160,062` B | 1 plate, 30 objects, single-color extruder 1, 0 overlaps |
| `connector-tab-hook.stl` | `396` tris | Watertight, 0 non-manifold, 0 boundary, `289.72 mm³`, flat at `z = 0` |
| `connector-tab-hook-wedge.stl` | `60` tris | Watertight, 0 non-manifold, 0 boundary, `232.87 mm³`, flat at `z = 0` |
| `connector-tab-dovetail.stl` | `468` tris | Watertight, 0 non-manifold, 0 boundary, `672.54 mm³`, flat at `z = 0` |
| `seated-joint-section.stl` | `1,322` tris | Watertight cutaway at `x = +3.55 mm` through floor, cavity, bridged lip, hook, and wedge (`2,334.90 mm³`) |
