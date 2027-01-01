TASK: 3D RENDER ONLY. Re-render the 4 x 6 Panels wall-art proposal using ONLY the "Keystone" connector on every seam.

Emilio approved: "Yeah lets use Keystone only". He wants the ultra-strong v4 connector on all seams, vertical and horizontal, and seams that follow the artwork.

DEFINITION
- "Keystone" = the v4 connector: the separate 36 mm hooked split tab (hooks on both ends) plus the locking wedge pushed into the middle split so it cannot come loose. Geometry source: repo QuarkOS/Panels, branch connectors-v2 at commit 59f1262 (local clone /tmp/Panels, read-only; git show 59f1262:DESIGN-TAB.md), the "tab-hook" variant. The previous 4x6 render already used this exact geometry on its horizontal seams: exported STLs /workspace/panels-slide/exports/connector-tab-hook.stl and /workspace/panels-slide/exports/connector-tab-hook-wedge.stl, and the half-slot boss geometry in /workspace/panels-slide/render4x6/build_and_verify.py. Use that geometry AS-IS (same tab, wedge, boss, clearance c = 0.18 mm). Only rotate/orient it so its long axis is perpendicular to the local seam direction.

HARD RULES
- Proposal / visual only. Do not change, commit or push anything in /tmp/Panels or any repo, and do not touch GitHub or any PR.
- Do not modify /workspace/panels-slide/ (read and reuse it only).
- Write files only in /workspace/panels-keystone/render4x6/ (temporary files in /tmp/panels_keystone_tmp/).
- No code comments in scripts (only tool-required directives such as shebangs).
- Do not invent measured numbers; label estimates as estimates.
- Do not message anyone.

PREVIOUS RENDER TO MATCH (same camera views, same artwork, same style, so Emilio can compare side by side)
- /workspace/panels-slide/render4x6/: front.png, front-closeup.png, back.png, assembly.mp4, panels_4x6.blend, artwork_4x6.png, NOTES.md, SPEC.md and the scripts (prepare_artwork.py, build_and_verify.py, render_stills.py, compose_outputs.py, render_video.py). Read NOTES.md there fully.
- Reuse artwork_4x6.png exactly (copy it). Reuse the same cameras: front straight-on at wall distance on the same warm gallery plaster; the same close-up on the same 4-plate corner (previously x_back = 661.0 mm, y = 351.67 mm, plates R5C3 #6, R5C4 #5, R4C3 #10, R4C4 #9; if the routed seams move that corner, center the close-up on the new position of that same 4-plate corner); same back view as seen from behind (mirrored vs front), same plate numbering style, same legend card style.
- Keep: 4 columns x 6 rows = 24 plates, 880 x 1080 mm overall, plates ~220 x 180 mm nominal, every printed plate must fit a 256 x 256 mm bed with margin.

WHAT CHANGES
1. NO slide / dovetail / BBD joints anywhere. Remove all 36 integrated slide joints. Every seam segment, vertical and horizontal, gets Keystones.
2. Keystone count: about 3 per seam segment on every seam (vertical and horizontal), spaced like the previous horizontal seams (outer ones corner-biased, about 28 mm from the segment corners, center one in the middle), respecting corner keep-outs (>= 12 mm) so connectors on crossing seams never collide. 18 vertical seam segments + 20 horizontal seam segments = 38 segments, so expect about 114 tabs + 114 wedges; report the exact counts from the scene, per seam type and total, and explain any segment that gets a different count.
3. Seams follow the artwork (content-aware cuts) instead of straight lines. The previous render kept all seams straight (only shifted whole straight lines by up to 10 mm) because the slide joints needed straight seams. Now seams may curve or step to follow outlines, edges and dark regions in the artwork (for example along roof edges, walls, cloud edges, shoreline), within a bounded deviation from the nominal grid line (suggest up to about +/-15 mm, and never so far that a plate exceeds the 256 mm bed or becomes fragile). Requirements:
   - Seams must be continuous and meet correctly at the 4-plate junctions; plates must tile with no gaps or overlaps.
   - Each Keystone sits on a locally straight portion of the seam, with its axis perpendicular to the local seam tangent, and the seam must not curve within the Keystone slot footprint.
   - Keep the other seam-hiding features from the previous render where they still apply: 45 degree backing shiplap (if feasible along routed seams; otherwise say why not), selective dark-edge mask, seam-only elephant-foot chamfer, and the same honest modeled gap (0.10 mm seating gap, 0.40 mm surface V-groove). Do not fake seams invisible.
   - Report how seams were routed (method) and the maximum deviation from the nominal straight grid lines, per seam and overall.
4. Assembly: plates are laid face-down and simply placed (dropped straight -Z) next to each other, no sliding; then Keystone tabs and wedges are dropped -Z from the back. Any order works; use a sensible order (e.g. bottom row first) and number plates 1-24 as before. State the order.

DELIVERABLES in /workspace/panels-keystone/render4x6/
1. front.png: finished artwork straight-on at wall-viewing distance, 1920x1080, same framing/lighting as previous front.png.
2. front-closeup.png: same 4-plate corner close-up as previous front-closeup.png, 1920x1080, honest seam.
3. back.png: full back, all Keystones colored (amber tabs + wedges, one color since there is only one connector type), plate numbers 1-24, legend. 2400x1800 like before.
4. assembly.mp4: short back-view assembly (<= 12 s, H.264, silent, 1280x720). IMPORTANT: no legend, caption or overlay may cover the bottom edge (or any edge) of the panel; keep all overlays fully outside the panel silhouette in every frame, or omit them.
5. panels_4x6_keystone.blend and the scripts.
6. artwork_4x6.png (copy) and optionally a seam-map image showing the routed seams over the artwork.
7. NOTES.md with: summary table (grid, overall size, plate size range, max printed footprint vs 256 mm bed, Keystone tabs and wedges counts per seam type and total, thickness of normal slab and max thickness at tabs, assembly order); connector placement and corner handling; how seams were routed and max deviation; seam-hiding features modeled and modeled gap; collision/fit checks (interpenetration checks on a representative 4-plate corner including Keystones seated and lock checks); comparison notes vs the previous render.

VERIFICATION
- Count plates, seam segments and Keystones from the actual scene.
- Check a representative 4-plate corner for interpenetration (plates, tabs, wedges) and that Keystones lock.
- Open and visually inspect every output image and several video frames yourself. Confirm Keystones on every seam, seams visibly following the art, no visible interpenetration, readable numbers, no overlay covering the panel in the video. Fix problems before finishing.
Finish with a short report listing files and exact numbers.
