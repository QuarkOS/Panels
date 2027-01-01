# PanelForge Mixed Slide-In & Hook-Tab Connectors (`slide-connectors`)

## Overview

Emilio requested a **slide panel mode** where one seam orientation uses the existing hooked split tab + locking wedge (`tab-hook`) and the perpendicular seam orientation uses a **slide-in joint** that can only engage or disengage along **one sliding direction** — defaulting to slide-ins on **vertical seams** (load direction) and hooked tabs on **horizontal seams**, with a single option to swap them ("vice versa").

The new connector style is **`slide-mixed`** (UI label: **Slide-in + Hook tab**), with a **`slideSeamOrientation`** toggle (`'vertical'` default, `'horizontal'` swapped).

All existing connector styles (`tab-hook`, `tab-dovetail`, `back-keys`, `none`) and all seam-hiding options (content-aware seam cuts, `45°` backing shiplap, selective dark-edge mask, seam-only elephant-foot compensation, and V-registration lugs/sockets) stay intact.

---

## 1. Joint Design & Why Parts Stay Separate

### Separate Double-Dovetail Slide Rail + Snap-In Entry-Bay Retainer

Consistent with the decision to print connectors separately from cooling plates (plates shrink as they cool, losing accuracy on integrated features), the slide-in joint uses **two separate flat-printed parts** that lock into matching `45°` dovetail channels cut into the raised backing bosses of the two mating plates:

1. **Slide Rail (`connector-slide-rail.stl`)**: A rigid U-bridged **double-dovetail key** (`16.80 mm` wide × `22.00 mm` long × `3.40 mm` tall). One leg seats into Plate A's `45°` dovetail channel and the other leg seats into Plate B's `45°` dovetail channel, joined across the seam by a solid **`1.80 mm`-thick × `10.80 mm`-wide** bridge.
2. **Entry-Bay Retainer Clip (`connector-slide-retainer.stl`)**: A separate flat-printed compliant lock block (`16.60 mm` wide × `22.20 mm` body length, `22.80 mm` including detent nose, `3.20 mm` tall) that drops straight down (`-Z`) into the open entry bay behind the seated rail. Its `0.95 mm`-thick cantilever beam snaps `0.40 mm` beneath a **flat `90°` horizontal bridged detent roof** (`u ∈ [2.20, 5.40 mm]`, `3.20 mm` straight anchored bridge span, `2.20 mm` thick solid roof at `dz = 1.40..3.60 mm`), preventing the rail from sliding back out with **zero cam-out force** under `+Z` lift.

### Why Separate Flat-Printed Instead of Integrated

- Plates experience differential cooling shrinkage across large beds, which shifts tolerances on thin integrated overhangs and dovetails.
- Printing the rail flat upside-down on its `10.80 × 22.00 mm` bridge produces continuous perimeter lines spanning directly across the seam with zero supports and consistent cross-bed dimensions.
- It keeps the `0.60 mm` solid black floor above the art intact and allows the exact same assembly order across both vertical and horizontal seams without tilting or sliding whole large panels against one another.

---

## 2. Exact Dimensions

Default 2-color print profile: `layerHeightMm = 0.08 mm`, `variableLayerHeights = true`, `earlyLayerHeightMm = 0.06 mm`, `backingLayerHeightMm = 0.20 mm`, `baseLayers = 6` (`1.20 mm` slab backing), `whiteLayers = 10` (`0.74 mm` detail art).

| Parameter | Value | Source Constant |
|---|---:|---|
| Slide channel depth | `3.60 mm` (`18 × 0.20 mm` layers) | `SLIDE_SLOT_DEPTH_MM = 3.6` |
| Tab-hook slot depth (perpendicular seam) | `3.00 mm` (`15 × 0.20 mm` layers) | `TAB_SLOT_DEPTH_MM = 3.0` |
| Rail height (sub-flush in channel) | `3.40 mm` (`0.20 mm` below boss top) | `SLIDE_RAIL_HEIGHT_MM = 3.4` |
| Rail length along seam | `22.00 mm` | `SLIDE_RAIL_LEN_MM = 22.0` |
| Channel base vertical wall height | `0.40 mm` | `SLIDE_BASE_VERT_H_MM = 0.4` |
| Inner dovetail rib top height | `1.40 mm` above channel floor | `SLIDE_RIB_TOP_H_MM = 1.4` |
| Rail bridge bottom height (seated) | `1.60 mm` (`1.80 mm` solid bridge) | `SLIDE_RAIL_BRIDGE_BOT_Z_MM = 1.6` |
| Rail bridge top width | `10.80 mm` (`±5.40 mm`) | `2 × (8.40 - 3.00)` |
| Rail leg inner / outer base (`u`) | `2.80 mm` / `8.40 mm` | `SLIDE_RAIL_LEG_IN/OUT_BASE_U_MM` |
| Rail leg neck thickness | `3.60 mm` | `7.40 - 3.80` |
| Dovetail flank angle (inner & outer) | `45°` | Exact `1:1` slope |
| Closed stop clearance | `0.15 mm` | `SLIDE_STOP_CLEARANCE_MM = 0.15` |
| Closed stop end wall thickness | `2.50 mm` | `SLIDE_STOP_WALL_MM = 2.5` |
| Open entry bay length (top / detent pocket) | `22.60 mm` / `23.40 mm` | `22.0 + 0.6` (`+0.8` flat-roofed pocket) |
| Retainer detent pocket span (`u`) | `2.20..5.40 mm` (`3.20 mm` bridge) | `SLIDE_DETENT_BAY_U0/U1_MM` |
| Detent pocket ceiling height (`90°` flat) | `1.40 mm` (`2.20 mm` solid roof) | `zSlideRibTop` (`SLIDE_RIB_TOP_H_MM`) |
| Detent pocket depth (`s`) | `0.80 mm` (`0.40 mm` nose capture) | `SLIDE_DETENT_UNDERCUT_MM = 0.8` |
| Bay outer wall extra clearance | `0.20 mm` beyond channel outer base | `SLIDE_BAY_EXTRA_CLEAR_MM = 0.2` |
| Entry bay outer end wall | `2.20 mm` | `SLIDE_ENTRY_END_WALL_MM = 2.2` |
| Boss outer side wall | `2.20 mm` | `SLIDE_BOSS_OUTER_WALL_MM = 2.2` |
| Total slide site length along seam | `50.25 mm` | `getSlideSiteTotalSpanMm()` |
| Retainer width × body length × height | `16.60 × 22.20 × 3.20 mm` | `SLIDE_RETAINER_*` |
| Retainer detent nose protrusion | `0.60 mm` (`0.40 mm` under upper lip) | `SLIDE_RETAINER_NOSE_PROTRUSION_MM = 0.6` |
| Retainer cantilever beam thickness | `0.95 mm` (`L_eff = 10.90 mm`) | `SLIDE_RETAINER_BEAM_T_MM = 0.95` |
| Retainer flat `90°` step height | `1.30 mm` (`45°` lead-in `z = 0..0.50`) | `SLIDE_RETAINER_STEP_Z_MM = 1.3` |

### Solid Floor & Local Boss Heights (2-color & 3-color)

Both the `3.60 mm` slide channel and the `3.00 mm` tab-hook slot share a single uniform boss top plane. `CONNECTOR_MIN_BLACK_FLOOR_MM = 0.60 mm` (`3 × 0.20 mm` layers) is strictly enforced underneath the deepest channel (`3.60 mm`).

| Mode (`0.08/0.06/0.20 mm`, `6` base layers) | Detail Art Z | Art Top Z | Slide Floor Z | Tab Floor Z | Slab Top Z | Boss Extra | Boss Top Z |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2-color (`Black + White`) | `0.74 mm` | `0.74 mm` | `1.34 mm` | `1.94 mm` | `1.94 mm` | `+3.00 mm` (15L) | `4.94 mm` |
| 3-color (`Black + White + Gray`) | `0.74 mm` | `1.14 mm` | `1.74 mm` | `2.34 mm` | `1.94 mm` | `+3.40 mm` (17L) | `5.34 mm` |

---

## 3. Sliding Direction, Closed Stop, Retainer Lock & Seam Assignment

| Setting | Vertical Seams (left / right plate edges) | Horizontal Seams (top / bottom plate edges) | Slide Engage → Stop | Slide Disengage → Entry Bay |
|---|---|---|---|---|
| **Default (`'vertical'`)** | **Slide-in rail + retainer** (`3.60 mm` channel) | **Hooked split tab + wedge** (`3.00 mm` slot) | **`-Y`** (downward with gravity) | **`+Y`** (upward into open bay) |
| **Swapped (`'horizontal'`)** | **Hooked split tab + wedge** (`3.00 mm` slot) | **Slide-in rail + retainer** (`3.60 mm` channel) | **`-X`** (leftward into closed stop) | **`+X`** (rightward into open bay) |

Both mating plates place their closed stop wall on the same physical side (`-Y` for vertical seams, `-X` for horizontal seams) and their open drop-in entry bay on the opposite side (`+Y` for vertical, `+X` for horizontal).

### Verified 6-Direction Kinematic Lock (`src/lib/__tests__/mesh3mf.test.ts`)

Tested with exact AABB-culled triangle-triangle intersection + point-in-mesh checks on both vertical and horizontal seams across all three fits (`0.10`, `0.18`, `0.25 mm`):

- **`+slide` (disengage, away from stop):** Free for `0 → 22.30 mm`, followed by `+Z` lift `0 → 10.0 mm` with **0 collisions**.
- **`-slide` (toward closed stop):** Collides within `≤ 0.30 mm` (blocked by solid `2.50 mm` stop wall).
- **`+perp` / `-perp` (pull-apart perpendicular to seam):** Both collide within `≤ clr + 0.10 mm` (blocked by `45°` dovetail legs and inner ribs).
- **`+lift` (`+Z`, out of plane toward back):** Collides within `≤ clr + 0.10 mm` (blocked by `45°` dovetail capture).
- **`-lift` (`-Z`, out of plane toward art face):** Collides within `≤ 0.10 mm` (blocked by channel floor over `0.60 mm` solid black floor).
- **With retainer clip seated in the entry bay:** Retainer has **0 collisions** with the seated rail and physically blocks `+slide` travel (`0.50 mm` shift collides). Under `+Z` lift, the retainer's flat `90°` top step (`z = 1.30 mm`, `dz = 1.35 mm`) hits the flat `90°` bridged detent ceiling (`dz = 1.40 mm`) within **`≤ 0.12 mm`** in pure compression/shear — **zero cam-out force component**. Earlier snap latches slipped out because `45°` retention ramps turned pull load into inward flexing force; replacing the entry-bay ramp with a flat `90°` bridged ceiling eliminates that failure mode while keeping the `45°` **bottom lead-in** (`z = 0..0.50 mm`) for effortless drop-in installation.

To remove a locked slide rail intentionally, push the retainer's cantilever tab gently inward (`-y`) through its relief gap to clear the `0.40 mm` flat ceiling overhang, lift the retainer straight out (`+Z`), slide the rail `+slide` into the entry bay, and lift the rail straight out (`+Z`).

---

## 4. Tolerance Levels & Shrinkage Assumption

> **ASSUMPTION (to be validated by printing `slide-coupon.3mf`):**
> Printed plates shrink more than small flat-printed connectors. Consistent with `DESIGN-TAB.md`, the design assumes **`0.075 mm` per side** plate shrinkage (`0.15 mm` total width shrinkage).

- Default app setting (`connectorClearanceMm = 0.10 mm`) models channel walls at `0.10 + 0.075 = 0.175 mm` per side wider than the rail.
- The test coupon (`slide-coupon.3mf`) arranges **3 corner pieces per fit as an L** (`A` `40 × 56 mm`, `B` `34 × 56 mm`, `C` `40 × 34 mm`): **`A`+`B`** mate on a **facing vertical slide seam** (`y = 28.0 mm`), and **`A`+`C`** mate on a **facing horizontal `tab-hook` seam** (`x = 14.0 mm`), all with full unscaled joints. Modeled wall clearance sweeps across **`0.10`, `0.18`, and `0.25 mm` per side** (verified directly on both sides of each seam in the exported `.3mf`).

---

## 5. Bending Stiffness & Retainer Mechanics (Estimates Only)

> **ESTIMATES ONLY — NOT MEASURED VALUES.**
> All stiffness, strain, and force values below are analytical linear-elastic beam-theory estimates assuming isotropic PLA (`E = 3200 MPa`, sliding friction `μ = 0.20`). Real FDM prints vary with layer adhesion, print orientation, infill, and filament brand.

### Cross-Seam Bending Stiffness Comparison

Second moment of area of a rectangular bridge spanning across the seam, `I_bridge = (L · h³) / 12`:
- **Slide rail bridge** (`L = 22.00 mm`, `h = 1.80 mm`):
  `I_bridge = (22.00 × 1.80³) / 12 = 10.69 mm⁴`
- **Hooked split tab (`tab-hook`)** (two outer prongs spanning the split at `z = 0..2.40 mm`, each `1.35 mm` wide; bridge height `2.40 mm`, length `3.60 mm` at central solid bridge):
  The slide rail concentrates a continuous `22.00 mm`-long solid plate across the seam with `3.60 mm`-thick solid leg necks (vs `1.35 mm` flexing prongs on `tab-hook`) and continuous `45°` dovetail engagement along the entire `22.00 mm` length, eliminating local prong bending under out-of-plane load.

### Retainer Clip Cantilever Beam Estimate (`computeSlideConnectorMetrics`)

Formulas (`t = 0.95 mm`, `L_eff = 10.90 mm`, `h = 3.20 mm`, `δ = 0.40 mm` to pass the upper lip during drop-in):
- Peak bending strain: `ε_max = (3 · t · δ) / (2 · L_eff²) = 0.48%` (`< 2.0%` limit)
- Second moment of area: `I = (h · t³) / 12 = 0.2286 mm⁴`
- Stiffness: `k = (3 · E · I) / L_eff³ = 1.695 N/mm`
- Normal flex force: `F_n = k · δ = 0.68 N`
- Estimated insertion force (`45°` bottom lead-in, `μ = 0.20`): `F_ins = F_n · (1 + μ) / (1 - μ) = 1.02 N`
- Seated bending strain: **`0.00%`** once snapped behind the flat `90°` bridged detent pocket.

---

## 6. Print Orientation & Support-Free Geometry

- **Panel plates (face-down, art at `z = 0`, backing upward in `+Z`):**
  - Slide channels have a maximum **`45°` inward slope** on the dovetail walls and a straight, fully anchored **`3.20 mm` flat bridge span** (`u ∈ [2.20, 5.40 mm]`, `2.20 mm` thick solid roof at `dz = 1.40..3.60 mm`) over the retainer's detent pocket.
  - Perpendicular `tab-hook` slots retain the `6.00 mm` straight anchored bridge span (`1.00 mm` thick roof at `dz = 2.00..3.00 mm`).
  - Continuous `45°` backing shiplap remains support-free with `0.20 mm` clearance.
- **Separate connectors (flat on the bed, `z = 0`):**
  - **`connector-slide-rail.stl`**: Printed flat upside-down with its `10.80 × 22.00 mm` bridge flat on the bed (`z = 0..1.80 mm`) and both legs flaring upward at `45°` (`z = 1.80..3.40 mm`). Zero overhangs steeper than `45°`, zero supports.
  - **`connector-slide-retainer.stl`**: Printed flat (`z = 0..3.20 mm`) with a `45°` bottom lead-in flare (`z = 0..0.50 mm`). Zero supports.
  - **`connector-tab-hook.stl`** & **`connector-tab-hook-wedge.stl`**: Unchanged from `DESIGN-TAB.md`, flat on the bed, zero supports.

---

## 7. `M × N` Grid Assembly Order (Including the Last Panel)

PanelForge's backing shiplap places **male** tongues (protruding at upper Z) on **`bot` and `right`** edges, and **female** recesses (recessed at upper Z) on **`top` and `left`** edges.

### Concrete Order (Works for Any `M × N` Grid)

1. Work **back-to-front from bottom-right (`R_M,C_N`) to top-left (`R1C1`)**, face-down on a flat table.
   - For a `2 × 2` grid: place **`R2C2`**, then **`R2C1`**, then **`R1C2`**, then **`R1C1`** last.
2. Each new panel lowers **straight down (`-Z`)** into place. Because its `bot` and `right` male shiplap edges meet already-placed `top` and `left` female recesses, there is **zero shiplap collision** — even on the last panel `R1C1` surrounded on two sides.
3. For each **slide seam** (vertical by default, horizontal when swapped):
   - Lower each **slide rail** straight down (`-Z`) into the open **entry bay** (`+Y` end on vertical seams, `+X` end on horizontal seams). Because entry bays open straight upward to the back of the panel (`+Z`), adjacent panels above or below **never block insertion**.
   - Slide the rail along **`-slide`** (`-Y` downward on vertical seams, `-X` leftward on horizontal seams) for `22.30 mm` until it bottoms against the closed stop wall.
   - Drop the **retainer clip** straight down (`-Z`) into the now-empty entry bay until its nose snaps behind the flat `90°` bridged detent roof (`0.40 mm` horizontal capture, `0.05 mm` vertical clearance).
4. For each **hook-tab seam** (horizontal by default, vertical when swapped):
   - Squeeze the `tab-hook` prongs gently inward, drop straight down (`-Z`) into both opposing slot mouths until all 4 hooks click behind the flat `90°` ledges, then press the **locking wedge** straight down (`-Z`) into the split flush with the boss top.

This full **20-object `2 × 2` assembly sequence** (4 plates + 4 slide rails + 4 flexed-then-snapped retainers + 4 squeezed-prong-then-seated hook tabs + 4 locking wedges, checked against all previously placed plates and connectors at every step) is geometrically verified collision-free in `src/lib/__tests__/mesh3mf.test.ts` for both `'vertical'` and `'horizontal'` orientations.
