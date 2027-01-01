# Keystone-Only 4×6 Panels Render Notes

## Summary

| Parameter | Value |
|---|---|
| Grid | `4 × 6` = `24` plates |
| Overall assembled size | `880.0 × 1080.0 mm` |
| Nominal plate size | `220.0 × 180.0 mm` |
| Routed plate width range | `215.50–243.00 mm` (min `R4C4`, max `R4C3`) |
| Routed plate height range | `176.00–210.00 mm` (min `R6C1`, max `R5C1`) |
| Largest printed footprint (incl. `0.40 mm` male shiplap) | `243.40 × 210.40 mm` envelope (`R4C3`: `243.40 × 201.86 mm`; `R5C1`: `217.40 × 210.40 mm`) |
| Clearance on `256 × 256 mm` print bed | `12.60 mm` X margin, `45.60 mm` Y margin |
| Interior seam segments | `38` total (`18` vertical + `20` horizontal) |
| Keystone connectors — vertical seams | `54` tabs + `54` wedges (`18` segments × `3`) |
| Keystone connectors — horizontal seams | `60` tabs + `60` wedges (`20` segments × `3`) |
| Keystone connectors — total | `114` tabs + `114` wedges (`228` loose parts, `228` integral half-slot bosses) |
| Slide / dovetail / BBD joints | `0` |
| Normal slab thickness | `1.94 mm` (`0.74 mm` art + `0.60 mm` black floor + `0.60 mm` backing slab) |
| Max thickness at Keystone bosses | `4.34 mm` (`+2.40 mm` local raised boss, `3.00 mm` slot depth) |
| Max seam routing deviation | `±15.00 mm` overall (`9.00–15.00 mm` across the 8 seam lines) |
| Connector fit clearance | `c = 0.18 mm / side` (mid coupon) |
| Modeled front seam gap | `0.10 mm` seating gap (`0.05 mm/side`) + `0.15 mm/side` chamfer (`0.40 mm` surface V-groove) |
| Assembly order | `1 → 24`, face-down on flat table, bottom row first (`R6 → R1`), right-to-left in back view (`C4 → C1`) |

## Deliverables

- `front.png` — `1920 × 1080` straight-on gallery wall view (Cycles CPU, 32 spp, matching `previous-slide-front.png`).
- `front-closeup.png` — `1920 × 1080` close-up on the same 4-plate corner (`R5C3 #6`, `R5C4 #5`, `R4C3 #10`, `R4C4 #9`, routed junction at `x_back = 671.067 mm, y = 356.267 mm`; Cycles CPU, 48 spp, matching `previous-slide-front-closeup.png`).
- `back.png` — `2400 × 1800` actual back view (horizontally mirrored vs front), all `114` Keystones colored amber, plate numbers `1–24`, legend card (Cycles CPU, 24 spp, matching `previous-slide-back.png`).
- `assembly.mp4` — `1280 × 720`, H.264 (`yuv420p`), `10.50 s` (`105` frames @ `10 fps`), silent, back-view drop-in assembly. The legend sidebar sits at `x ∈ [24, 392]` while the full animated panel envelope (including peak `+95 mm` drop height) stays inside `x ∈ [550.33, 970.36], y ∈ [102.46, 617.72]`, leaving `158 px` clear margin and zero overlap with any edge.
- `panels_4x6.blend` — `11 MB` packed Blender 5.2 scene (under 50 MB).
- `seam_map.png`, `layout_plan.json`, `artwork_4x6.png`, and pipeline scripts (`prepare_artwork.py`, `build_and_verify.py`, `render_stills.py`, `compose_outputs.py`, `render_video.py`).

## Connector Geometry, Placement & Corner Handling

- **Connector source:** exact `tab-hook` geometry from `connectors-v2` (`src/lib/mesh3mf.ts` at `59f1262`, `buildTabHookConnectorMesh` and `buildTabHookWedgeMesh`), `36.00 mm` hooked split tab (`396` tris, `289.720 mm³`) + locking wedge (`60` tris, `232.875 mm³`) with `c = 0.18 mm/side` half-slot bosses (`416.729 mm³` each).
- **Per-seam distribution:** every one of the `38` interior seam segments (`18` vertical, `20` horizontal) receives exactly `3` Keystones (`54` vertical + `60` horizontal = `114` total). No segment needed a reduced or increased count.
- **Spacing & flat landings:** outer Keystones are corner-biased (`28.0 mm` from outer wall edges, `30.5 mm` from interior 4-plate junctions), with the third Keystone centered on the segment. Each Keystone sits on an enforced `17.0 mm` straight landing (`±8.50 mm` along the seam) so the seam never curves through a slot footprint, and the boss/tab axis is strictly perpendicular to the local seam tangent.
- **Corner clearances:** iterative keep-out validation in `prepare_artwork.py` ensures every half-slot boss remains fully inside its plate (`>= 0.50 mm` safety margin), achieving a minimum boss-to-boss gap of `2.06 mm` (`>= 2.00 mm` target) and a minimum corner keep-out of `20.66 mm` (`>= 12.00 mm` target).

## Content-Aware Seam Routing

- **Method:** dynamic programming (`DP`) over a `1 mm` resolution cost grid combining luminance (`0.55`), multi-scale Sobel edge strength (`-0.36`, `σ = 0.8` and `2.2`), and local dark valleys (`-0.20`), with `2.0 mm` longitudinal steps, `0.5 mm` lateral resolution, max slope `0.40`, smoothness penalty (`0.22`), nominal-grid regularization (`0.03`), and hard bounds `±15.00 mm` deviation and `<= 246.0 mm` plate span. Routed polylines are simplified with Ramer-Douglas-Peucker (`tol = 0.65 mm`) before enforcing flat Keystone landings.

| Seam | Nominal (mm, back X/Y) | Deviation range (mm) | Max `\|dev\|` (mm) | Mean luminance (nominal → routed) | Darkness gain |
|---|---:|---:|---:|---:|---:|
| Vertical #1 (`C1\|C2`) | `220.0` | `-10.00` to `+15.00` | `15.00` | `0.5114 → 0.4766` | `+6.81%` |
| Vertical #2 (`C2\|C3`) | `440.0` | `-9.00` to `+4.50` | `9.00` | `0.4099 → 0.3680` | `+10.21%` |
| Vertical #3 (`C3\|C4`) | `660.0` | `-12.50` to `+15.00` | `15.00` | `0.3569 → 0.3109` | `+12.87%` |
| Horizontal #1 (`R6\|R5`) | `180.0` | `-15.00` to `+14.00` | `15.00` | `0.4268 → 0.3533` | `+17.23%` |
| Horizontal #2 (`R5\|R4`) | `360.0` | `-11.00` to `+15.00` | `15.00` | `0.3644 → 0.3041` | `+16.55%` |
| Horizontal #3 (`R4\|R3`) | `540.0` | `-7.50` to `+15.00` | `15.00` | `0.3277 → 0.3022` | `+7.77%` |
| Horizontal #4 (`R3\|R2`) | `720.0` | `-14.81` to `+10.00` | `14.81` | `0.3735 → 0.3341` | `+10.54%` |
| Horizontal #5 (`R2\|R1`) | `900.0` | `-13.00` to `+14.50` | `14.50` | `0.5288 → 0.5106` | `+3.44%` |

## Seam-Hiding Features & Modeled Gap

- **45° backing shiplap:** modeled along every routed interior seam (`0.40 mm` male overhang on bottom/right edges, `0.65 mm` female recess on top/left edges), swept along the polyline spans between corner clearances (`0.75 mm` female / `1.25 mm` male) and Keystone boss cutouts.
- **Selective dark-edge mask:** applied along all routed interior seams where artwork luminance `<= 0.35` (`32,397` core pixels darkened to RGB `(22, 24, 28)` with a `1 px` `35%` halo blend; light sky/wall areas left untouched).
- **Seam-only elephant-foot chamfer:** `0.15 mm` inward chamfer tapering over `z = 0.00..0.20 mm` along interior edges only.
- **Honest modeled gap:** `0.10 mm` seating clearance (`0.05 mm/side`) plus the `0.15 mm/side` chamfer (`0.40 mm` surface V-groove); seams are not faked invisible.

## Assembly Order

Because all `36` slide joints are removed, plates no longer slide laterally along seams. Any placement order is geometrically valid; the numbered sequence matches the previous render for direct comparison:

1. Lay plates `1 → 24` face-down on a flat table, dropping each straight `-Z` onto the `45°` shiplap edges, bottom row first (`R6 → R1`) and right-to-left in back view (`C4 → C1`: `1 = R6C4`, `4 = R6C1`, ..., `21 = R1C4`, `24 = R1C1`).
2. Drop all `114` hooked split tabs straight `-Z` from the back across all `18` vertical and `20` horizontal seam segments until hooks click beneath the bridged lips.
3. Press all `114` locking wedges straight `-Z` flush into the tab splits to block inward prong flex.

## Build Fix & Geometry Verification

- **Bug fixed in `build_and_verify.py`:** `bmesh.ops.triangulate(..., ngon_method="EAR_CLIP")` produced inverted triangles bridging across concave bays of routed plate polygons. On slab prisms, those self-overlapping caps caused Blender's `MANIFOLD` boolean solver to emit zero-thickness opposite-normal duplicate face pairs (`ValueError: faces.new(verts): face already exists` in `append_mesh_into_bm`), and on art/floor bodies they caused plate-vs-plate interpenetration. Replacing `bmesh.ops.triangulate` with an exact 2D ear-clipping triangulator (`triangulate_ccw_ring`, minimum triangle area `0.255 mm²`, max area error `2e-10 mm²`), batching slab cutters into a single `COLLECTION` `MANIFOLD` boolean with zero-thickness shell pruning, and updating Blender 5.2 APIs (`scene.render.threads_mode`, layered action f-curves) resolved both errors cleanly.
- **Watertightness:** all `3` connector templates and all `24` built plate meshes are strictly manifold (`non_manifold = 0`).
- **Representative 4-plate corner verification (`R5C3`, `R5C4`, `R4C3`, `R4C4`, `KS_H_2_2_0` & `KS_V_3_2_0`):** **33 / 33 exact boolean checks passed**:
  - `6 / 6` seated plate pairs: `0.000000 mm³` (`0` verts).
  - `9 / 9` straight `-Z` drop-path checks (`+8.00`, `+1.50`, `+0.25 mm` above seated): `0.000000 mm³` (`0` verts).
  - `10 / 10` seated tab/wedge vs plate & tab vs wedge clearances: `0.000000–0.000001 mm³`.
  - `8 / 8` mechanical lock checks: `±1.0 mm` normal pull collides (`2.443 mm³`), `+1.0 mm` Z-lift collides under bridged lip (`5.032 mm³`), and `0.5 mm` tangential flex collides with locking wedge (`23.238 mm³`).
- **Exhaustive full-scene check:** verified all `38` adjacent plate pairs and all `114` Keystones (tabs and wedges against both owner plates and each other) in `panels_4x6.blend` — **0 failures** (`max_plate_vol = 0.000000 mm³`, `max_tab_plate = 0.000000 mm³`, `max_wedge_plate = 0.000000 mm³`, `max_tab_wedge = 0.000001 mm³`).

## Honest Seam-Visibility Comparison vs `previous-slide-*.png`

- **Busy / architectural / dark regions (village roofs, timber frames, stone walls, harbor quay, foliage, dark water):** routed seams hide noticeably better than the straight grid lines in `previous-slide-front.png`. Following roof eaves, stair shadows, dark wood trim, and shoreline edges cuts average seam luminance by `7.8%–17.2%` across rows 2–6 and makes the seam breaks read as part of the illustration rather than a superimposed grid.
- **Smooth sky gradients (upper rows 1–2, especially between clouds):** routed seams are **mixed to slightly more noticeable locally** than straight seams. Where a vertical seam (`V1` or `V2`) snakes across a uniform twilight sky patch to hug nearby cloud shadows, the slight curved jogs draw the eye more than a ruler-straight seam would in the same flat sky patch (and mean luminance improvement on the top horizontal seam `H5` is only `+3.44%`). In the dark cloud undersides it still hides well, but open gradient sky remains the hardest area for any physical seam.
- **4-plate corner close-up (`front-closeup.png` vs `previous-slide-front-closeup.png`):** the straight vertical cut in `previous-slide-front-closeup.png` sliced straight through the bright shoji lattice and wooden handrail, whereas the routed vertical seam in `front-closeup.png` snaps directly onto the dark vertical timber post between the shoji panels above the junction and bends away through the darker roof tile grooves below. The horizontal seam dips to follow the dark shadow band under the railing on the right side, though its kinked transition across the left wooden post and across the lower roof tiles remains clearly visible at macro inspection due to the honest `0.40 mm` V-groove.
- **Back profile & assembly trade-off:** replacing the `36` slide bosses (`6.34 mm` max thickness) with Keystones reduces max back protrusion by `2.00 mm` (uniform `4.34 mm` across all seams) and eliminates lateral sliding during assembly, at the cost of `54` additional loose tabs + `54` wedges (`114` total vs `60` previously).
