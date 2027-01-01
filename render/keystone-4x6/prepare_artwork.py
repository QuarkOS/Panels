import json
import math
import os
import shutil
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import gaussian_filter, sobel

WALL_W_MM = 880.0
WALL_H_MM = 1080.0
COLS = 4
ROWS = 6
NOM_W_MM = WALL_W_MM / COLS
NOM_H_MM = WALL_H_MM / ROWS
PX_PER_MM = 3
OUT_W = int(round(WALL_W_MM * PX_PER_MM))
OUT_H = int(round(WALL_H_MM * PX_PER_MM))

MAX_DEV_MM = 15.0
DP_STEP_MM = 2.0
DP_OFFSET_RES_MM = 0.5
DP_MAX_SLOPE = 0.40
DP_SMOOTH_W = 0.22
DP_REG_W = 0.03
MAX_COL_SPAN_MM = 246.0
MAX_ROW_SPAN_MM = 246.0
RDP_TOL_MM = 0.65

C_FIT = 0.18
TAB_HALF_BOSS_W = 4.20 + C_FIT + 0.10 + 2.00
TAB_BOSS_DEPTH = 20.50
FLAT_HALF_LEN_MM = 8.50
OUTER_WALL_TAB_DIST_MM = 28.0
JUNCTION_TAB_DIST_MM = 30.5
MIN_BOSS_GAP_MM = 2.0
MIN_CORNER_KEEPOUT_MM = 12.0
BOSS_SAFETY_MM = 0.5
SHIPLAP_RUN_MM = 0.40

DARK_EDGE_THRESHOLD = 0.35
DARK_EDGE_RGB = (22, 24, 28)

SRC_ART_PATH = "/workspace/panels-slide/render4x6/artwork_4x6.png"
OUT_DIR = "/workspace/panels-keystone/render4x6"
TMP_DIR = "/tmp/panels_keystone_tmp"
CLEAN_ART_PATH = os.path.join(OUT_DIR, "artwork_4x6.png")
SEAM_MAP_PATH = os.path.join(OUT_DIR, "seam_map.png")
MASKED_ART_PATH = os.path.join(TMP_DIR, "artwork_masked.png")
PLAN_PATH = os.path.join(TMP_DIR, "layout_plan.json")
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"


def luminance_grid(rgb_arr):
    f = rgb_arr.astype(np.float32) / 255.0
    return 0.2126 * f[:, :, 0] + 0.7152 * f[:, :, 1] + 0.0722 * f[:, :, 2]


def build_cost_grid(rgb_world):
    h_px, w_px, _ = rgb_world.shape
    h_mm = int(round(WALL_H_MM))
    w_mm = int(round(WALL_W_MM))
    rgb_1mm = cv2.resize(rgb_world, (w_mm, h_mm), interpolation=cv2.INTER_AREA)
    f = rgb_1mm.astype(np.float32) / 255.0
    lum = 0.2126 * f[:, :, 0] + 0.7152 * f[:, :, 1] + 0.0722 * f[:, :, 2]
    g_sum = np.zeros_like(lum)
    for sigma, wt in ((0.8, 0.55), (2.2, 0.45)):
        g_chan = np.zeros_like(lum)
        for ch in range(3):
            sm = gaussian_filter(f[:, :, ch], sigma=sigma)
            gx = sobel(sm, axis=1)
            gy = sobel(sm, axis=0)
            g_chan += np.hypot(gx, gy)
        g_sum += wt * (g_chan / 3.0)
    p90 = float(np.percentile(g_sum, 90))
    grad_norm = np.clip(g_sum / max(1e-5, p90), 0.0, 1.0)
    local_mean = gaussian_filter(lum, sigma=3.0)
    valley = np.clip((local_mean - lum) / 0.25, 0.0, 1.0)
    cost = 0.55 * lum - 0.36 * grad_norm - 0.20 * valley + 1.0
    return cost.astype(np.float64), lum.astype(np.float64)


def dp_route_1d(cost_along_pos, nom_pos, total_len, axis_len):
    n_steps = int(round(axis_len / DP_STEP_MM)) + 1
    offsets = np.arange(-MAX_DEV_MM, MAX_DEV_MM + 1e-9, DP_OFFSET_RES_MM)
    n_off = len(offsets)
    max_step_off = int(math.floor((DP_MAX_SLOPE * DP_STEP_MM) / DP_OFFSET_RES_MM + 1e-9))

    dp = np.full((n_steps, n_off), np.inf, dtype=np.float64)
    prev = np.zeros((n_steps, n_off), dtype=np.int32)

    reg = DP_REG_W * (offsets / MAX_DEV_MM) ** 2
    s_vals = np.linspace(0.0, axis_len, n_steps)

    def sample_cost(step_idx):
        sv = int(np.clip(round(s_vals[step_idx]), 0, cost_along_pos.shape[0] - 1))
        xs = nom_pos + offsets
        x0 = np.clip(np.floor(xs).astype(np.int32), 0, int(total_len) - 1)
        x1 = np.clip(x0 + 1, 0, int(total_len) - 1)
        alpha = np.clip(xs - x0, 0.0, 1.0)
        return (1.0 - alpha) * cost_along_pos[sv, x0] + alpha * cost_along_pos[sv, x1] + reg

    dp[0, :] = sample_cost(0)
    k_range = np.arange(-max_step_off, max_step_off + 1)
    step_pen = DP_SMOOTH_W * ((k_range * DP_OFFSET_RES_MM) / DP_STEP_MM) ** 2

    for t in range(1, n_steps):
        sc = sample_cost(t)
        prev_row = dp[t - 1, :]
        best = np.full(n_off, np.inf, dtype=np.float64)
        argb = np.zeros(n_off, dtype=np.int32)
        for ki, k in enumerate(k_range):
            pen = step_pen[ki]
            if k == 0:
                cand = prev_row + pen
                mask = cand < best
                best[mask] = cand[mask]
                argb[mask] = np.arange(n_off)[mask]
            elif k > 0:
                cand = prev_row[:-k] + pen
                sl = best[k:]
                mask = cand < sl
                sl[mask] = cand[mask]
                argb[k:][mask] = np.arange(n_off - k)[mask]
            else:
                kk = -k
                cand = prev_row[kk:] + pen
                sl = best[:-kk]
                mask = cand < sl
                sl[mask] = cand[mask]
                argb[:-kk][mask] = np.arange(kk, n_off)[mask]
        dp[t, :] = best + sc
        prev[t, :] = argb

    path_idx = np.zeros(n_steps, dtype=np.int32)
    path_idx[-1] = int(np.argmin(dp[-1, :]))
    for t in range(n_steps - 2, -1, -1):
        path_idx[t] = prev[t + 1, path_idx[t + 1]]
    pos = nom_pos + offsets[path_idx]
    return s_vals, pos


def enforce_span_limit(curves, noms, max_span):
    n = len(curves)
    for i in range(n - 1):
        diff = curves[i + 1] - curves[i]
        excess = diff - max_span
        mask = excess > 0.0
        if np.any(mask):
            shift = 0.5 * excess[mask]
            curves[i][mask] += shift
            curves[i + 1][mask] -= shift
            curves[i] = np.clip(curves[i], noms[i] - MAX_DEV_MM, noms[i] + MAX_DEV_MM)
            curves[i + 1] = np.clip(curves[i + 1], noms[i + 1] - MAX_DEV_MM, noms[i + 1] + MAX_DEV_MM)
    return curves


def seg_intersect_2d(a0, a1, b0, b1):
    da = a1 - a0
    db = b1 - b0
    denom = da[0] * db[1] - da[1] * db[0]
    if abs(denom) < 1e-12:
        return None
    diff = b0 - a0
    t = (diff[0] * db[1] - diff[1] * db[0]) / denom
    u = (diff[0] * da[1] - diff[1] * da[0]) / denom
    if -1e-9 <= t <= 1.0 + 1e-9 and -1e-9 <= u <= 1.0 + 1e-9:
        return a0 + t * da, float(np.clip(t, 0.0, 1.0)), float(np.clip(u, 0.0, 1.0))
    return None


def find_curve_intersection(v_pts, h_pts):
    for i in range(len(v_pts) - 1):
        va, vb = v_pts[i], v_pts[i + 1]
        vy_min = min(va[1], vb[1]) - 1e-6
        vy_max = max(va[1], vb[1]) + 1e-6
        vx_min = min(va[0], vb[0]) - 1e-6
        vx_max = max(va[0], vb[0]) + 1e-6
        for j in range(len(h_pts) - 1):
            ha, hb = h_pts[j], h_pts[j + 1]
            if max(ha[1], hb[1]) < vy_min or min(ha[1], hb[1]) > vy_max:
                continue
            if max(ha[0], hb[0]) < vx_min or min(ha[0], hb[0]) > vx_max:
                continue
            res = seg_intersect_2d(va, vb, ha, hb)
            if res is not None:
                pt, t, u = res
                return pt, i + t, j + u
    raise RuntimeError("No intersection found between vertical and horizontal seams")


def slice_polyline_by_param(pts, p_start, p_end):
    i0 = int(math.floor(p_start))
    t0 = p_start - i0
    i1 = int(math.floor(p_end))
    t1 = p_end - i1
    n = len(pts) - 1
    if i0 >= n:
        pt0 = pts[-1].copy()
    else:
        pt0 = (1.0 - t0) * pts[i0] + t0 * pts[min(n, i0 + 1)]
    if i1 >= n:
        pt1 = pts[-1].copy()
    else:
        pt1 = (1.0 - t1) * pts[i1] + t1 * pts[min(n, i1 + 1)]
    out = [pt0]
    for k in range(i0 + 1, min(i1 + 1, n + 1)):
        if np.linalg.norm(pts[k] - out[-1]) > 1e-5:
            out.append(pts[k].copy())
    if np.linalg.norm(pt1 - out[-1]) > 1e-5:
        out.append(pt1)
    elif len(out) >= 2:
        out[-1] = pt1
    else:
        out.append(pt1)
    return np.array(out, dtype=np.float64)


def rdp_simplify(pts, tol):
    if len(pts) <= 2:
        return pts.copy()
    a = pts[0]
    b = pts[-1]
    ab = b - a
    denom = float(np.linalg.norm(ab))
    if denom < 1e-12:
        dists = np.linalg.norm(pts[1:-1] - a, axis=1)
    else:
        ap = pts[1:-1] - a
        dists = np.abs(ap[:, 0] * ab[1] - ap[:, 1] * ab[0]) / denom
    idx = int(np.argmax(dists))
    if dists[idx] > tol:
        left = rdp_simplify(pts[: idx + 2], tol)
        right = rdp_simplify(pts[idx + 1 :], tol)
        return np.vstack([left[:-1], right])
    return np.vstack([a, b])


def polyline_arclen(pts):
    diffs = np.diff(pts, axis=0)
    lens = np.hypot(diffs[:, 0], diffs[:, 1])
    return np.concatenate(([0.0], np.cumsum(lens)))


def sample_polyline_at_s(pts, arc, s):
    s = float(np.clip(s, 0.0, arc[-1]))
    idx = int(np.searchsorted(arc, s, side="right")) - 1
    idx = int(np.clip(idx, 0, len(pts) - 2))
    seg_l = arc[idx + 1] - arc[idx]
    if seg_l < 1e-12:
        return pts[idx].copy()
    t = (s - arc[idx]) / seg_l
    return (1.0 - t) * pts[idx] + t * pts[idx + 1]


def enforce_flat_landings(base_pts, s_centers, half_flat=FLAT_HALF_LEN_MM):
    arc = polyline_arclen(base_pts)
    total = float(arc[-1])
    intervals = []
    for s_c in s_centers:
        a = max(0.5, s_c - half_flat)
        b = min(total - 0.5, s_c + half_flat)
        intervals.append((a, b))
    for i in range(len(intervals) - 1):
        if intervals[i][1] >= intervals[i + 1][0] - 0.5:
            raise RuntimeError(f"Overlapping flat landings: {intervals}")
    new_pts = [base_pts[0].copy()]
    cur_idx = 0
    for a, b in intervals:
        while cur_idx + 1 < len(base_pts) and arc[cur_idx + 1] < a - 1e-6:
            cur_idx += 1
            if np.linalg.norm(base_pts[cur_idx] - new_pts[-1]) > 1e-5:
                new_pts.append(base_pts[cur_idx].copy())
        pt_a = sample_polyline_at_s(base_pts, arc, a)
        pt_b = sample_polyline_at_s(base_pts, arc, b)
        if np.linalg.norm(pt_a - new_pts[-1]) > 1e-5:
            new_pts.append(pt_a)
        if np.linalg.norm(pt_b - new_pts[-1]) > 1e-5:
            new_pts.append(pt_b)
        while cur_idx + 1 < len(base_pts) and arc[cur_idx + 1] <= b + 1e-6:
            cur_idx += 1
    for k in range(cur_idx + 1, len(base_pts)):
        if np.linalg.norm(base_pts[k] - new_pts[-1]) > 1e-5:
            new_pts.append(base_pts[k].copy())
    arr = np.array(new_pts, dtype=np.float64)
    new_arc = polyline_arclen(arr)
    landings = []
    for a, b in intervals:
        pa = sample_polyline_at_s(base_pts, arc, a)
        pb = sample_polyline_at_s(base_pts, arc, b)
        ia = int(np.argmin(np.linalg.norm(arr - pa, axis=1)))
        ib = int(np.argmin(np.linalg.norm(arr - pb, axis=1)))
        sa = float(new_arc[ia])
        sb = float(new_arc[ib])
        mid = 0.5 * (pa + pb)
        dv = pb - pa
        fl = float(np.linalg.norm(dv))
        tang = dv / fl
        norm = np.array([-tang[1], tang[0]], dtype=np.float64)
        theta = float(math.atan2(tang[1], tang[0]))
        landings.append({
            "s_start": sa,
            "s_end": sb,
            "s_mid": 0.5 * (sa + sb),
            "flat_len_mm": fl,
            "mid": mid,
            "tangent": tang,
            "normal": norm,
            "theta": theta,
        })
    return arr, landings


def boss_rect_corners(mid, tang, norm, sign_n, extra=0.0):
    hw = TAB_HALF_BOSS_W + extra
    u0 = 0.05
    u1 = TAB_BOSS_DEPTH + extra
    p0 = mid - hw * tang + sign_n * u0 * norm
    p1 = mid + hw * tang + sign_n * u0 * norm
    p2 = mid + hw * tang + sign_n * u1 * norm
    p3 = mid - hw * tang + sign_n * u1 * norm
    return np.array([p0, p1, p2, p3], dtype=np.float64)


def point_in_poly(pt, poly):
    x, y = float(pt[0]), float(pt[1])
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = float(poly[i][0]), float(poly[i][1])
        xj, yj = float(poly[j][0]), float(poly[j][1])
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / (yj - yi + 1e-18) + xi):
            inside = not inside
        j = i
    return inside


def point_to_seg_dist(pt, a, b):
    ab = b - a
    l2 = float(np.dot(ab, ab))
    if l2 < 1e-16:
        return float(np.linalg.norm(pt - a))
    t = float(np.clip(np.dot(pt - a, ab) / l2, 0.0, 1.0))
    proj = a + t * ab
    return float(np.linalg.norm(pt - proj))


def seg_to_seg_dist(a0, a1, b0, b1):
    if seg_intersect_2d(a0, a1, b0, b1) is not None:
        return 0.0
    return min(
        point_to_seg_dist(a0, b0, b1),
        point_to_seg_dist(a1, b0, b1),
        point_to_seg_dist(b0, a0, a1),
        point_to_seg_dist(b1, a0, a1),
    )


def poly_to_poly_dist(pa, pb):
    for p in pa:
        if point_in_poly(p, pb):
            return 0.0
    for p in pb:
        if point_in_poly(p, pa):
            return 0.0
    dmin = float("inf")
    na, nb = len(pa), len(pb)
    for i in range(na):
        a0, a1 = pa[i], pa[(i + 1) % na]
        for j in range(nb):
            b0, b1 = pb[j], pb[(j + 1) % nb]
            d = seg_to_seg_dist(a0, a1, b0, b1)
            if d < dmin:
                dmin = d
    return dmin


def boss_inside_plate_check(rect, poly):
    for p in rect:
        if not point_in_poly(p, poly):
            return False
    return True


def plate_info_for_cell(c_idx, r_world_idx):
    r_top_based = ROWS - 1 - r_world_idx
    order = (ROWS - 1 - r_top_based) * COLS + (COLS - c_idx)
    label = f"R{r_top_based + 1}C{c_idx + 1}"
    return order, label


def build_plate_edges(c, rw, v_segs, h_segs):
    e_bot_raw = h_segs[(rw, c)]
    e_top_raw = h_segs[(rw + 1, c)]
    e_left_raw = v_segs[(c, rw)]
    e_right_raw = v_segs[(c + 1, rw)]
    return [
        {"side": "bottom", "seg_key": f"H_{rw}_{c}", "is_interior": rw > 0, "forward": True, "pts": e_bot_raw["pts"]},
        {"side": "right", "seg_key": f"V_{c+1}_{rw}", "is_interior": c < COLS - 1, "forward": True, "pts": e_right_raw["pts"]},
        {"side": "top", "seg_key": f"H_{rw+1}_{c}", "is_interior": rw < ROWS - 1, "forward": False, "pts": e_top_raw["pts"][::-1]},
        {"side": "left", "seg_key": f"V_{c}_{rw}", "is_interior": c > 0, "forward": False, "pts": e_left_raw["pts"][::-1]},
    ]


def assemble_ccw_poly(edge_list):
    pts = []
    for ed in edge_list:
        for p in ed["pts"][:-1]:
            pts.append(p)
    return np.array(pts, dtype=np.float64)


def signed_area(poly):
    x = poly[:, 0]
    y = poly[:, 1]
    return 0.5 * float(np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y))


def validate_and_adjust_segments(v_segs, h_segs, junctions):
    all_segs = {}
    for k, d in v_segs.items():
        all_segs[f"V_{k[0]}_{k[1]}"] = d
    for k, d in h_segs.items():
        all_segs[f"H_{k[0]}_{k[1]}"] = d

    interior_keys = [k for k, d in all_segs.items() if d["is_interior"]]

    for sk in interior_keys:
        d = all_segs[sk]
        base = d["base_pts"]
        arc = polyline_arclen(base)
        L = float(arc[-1])
        d0 = OUTER_WALL_TAB_DIST_MM if d["start_is_outer"] else JUNCTION_TAB_DIST_MM
        d1 = OUTER_WALL_TAB_DIST_MM if d["end_is_outer"] else JUNCTION_TAB_DIST_MM
        d["offsets"] = [d0, 0.5 * L, L - d1]

    def rebuild_seg(sk):
        d = all_segs[sk]
        pts, lands = enforce_flat_landings(d["base_pts"], d["offsets"], FLAT_HALF_LEN_MM)
        d["pts"] = pts
        d["landings"] = lands

    for sk in interior_keys:
        rebuild_seg(sk)

    for _iter in range(25):
        plate_polys = {}
        plate_corners = {}
        plate_bosses = {}
        for rw in range(ROWS):
            for c in range(COLS):
                edges = build_plate_edges(c, rw, v_segs, h_segs)
                poly = assemble_ccw_poly(edges)
                if signed_area(poly) <= 0.0:
                    raise RuntimeError(f"Plate R{rw}C{c} non-positive area")
                plate_polys[(c, rw)] = poly
                plate_corners[(c, rw)] = [
                    junctions[(c, rw)],
                    junctions[(c + 1, rw)],
                    junctions[(c + 1, rw + 1)],
                    junctions[(c, rw + 1)],
                ]
                plate_bosses[(c, rw)] = []

        for sk in interior_keys:
            d = all_segs[sk]
            if d["axis"] == "V":
                ci, rw = d["idx"]
                owner_neg = (ci, rw)
                owner_pos = (ci - 1, rw)
            else:
                rj, c = d["idx"]
                owner_pos = (c, rj)
                owner_neg = (c, rj - 1)
            for li, lnd in enumerate(d["landings"]):
                r_pos = boss_rect_corners(lnd["mid"], lnd["tangent"], lnd["normal"], 1.0, extra=0.0)
                r_neg = boss_rect_corners(lnd["mid"], lnd["tangent"], lnd["normal"], -1.0, extra=0.0)
                r_pos_safe = boss_rect_corners(lnd["mid"], lnd["tangent"], lnd["normal"], 1.0, extra=BOSS_SAFETY_MM)
                r_neg_safe = boss_rect_corners(lnd["mid"], lnd["tangent"], lnd["normal"], -1.0, extra=BOSS_SAFETY_MM)
                plate_bosses[owner_pos].append((sk, li, r_pos, r_pos_safe))
                plate_bosses[owner_neg].append((sk, li, r_neg, r_neg_safe))

        adjust_set = set()
        for (c, rw), bosses in plate_bosses.items():
            poly = plate_polys[(c, rw)]
            corners = plate_corners[(c, rw)]
            for sk, li, r_raw, r_safe in bosses:
                if not boss_inside_plate_check(r_safe, poly):
                    adjust_set.add((sk, li))
                for cn in corners:
                    cd = min(point_to_seg_dist(cn, r_raw[k], r_raw[(k + 1) % 4]) for k in range(4))
                    if cd < MIN_CORNER_KEEPOUT_MM:
                        adjust_set.add((sk, li))
            for i in range(len(bosses)):
                for j in range(i + 1, len(bosses)):
                    s1, l1, r1, _ = bosses[i]
                    s2, l2, r2, _ = bosses[j]
                    dist = poly_to_poly_dist(r1, r2)
                    if dist < MIN_BOSS_GAP_MM:
                        if l1 != 1:
                            adjust_set.add((s1, l1))
                        if l2 != 1:
                            adjust_set.add((s2, l2))

        if not adjust_set:
            break
        moved = False
        for sk, li in sorted(adjust_set):
            d = all_segs[sk]
            base_arc = polyline_arclen(d["base_pts"])
            L = float(base_arc[-1])
            if li == 0:
                if d["offsets"][0] + 1.0 < d["offsets"][1] - 2.0 * FLAT_HALF_LEN_MM - 4.0 and d["offsets"][0] < OUTER_WALL_TAB_DIST_MM + 16.0:
                    d["offsets"][0] += 1.0
                    rebuild_seg(sk)
                    moved = True
            elif li == 2:
                if d["offsets"][2] - 1.0 > d["offsets"][1] + 2.0 * FLAT_HALF_LEN_MM + 4.0 and L - d["offsets"][2] < OUTER_WALL_TAB_DIST_MM + 16.0:
                    d["offsets"][2] -= 1.0
                    rebuild_seg(sk)
                    moved = True
        if not moved:
            break

    min_boss_gap = float("inf")
    min_corner_dist = float("inf")
    for (c, rw), bosses in plate_bosses.items():
        poly = plate_polys[(c, rw)]
        corners = plate_corners[(c, rw)]
        for sk, li, r_raw, r_safe in bosses:
            if not boss_inside_plate_check(r_safe, poly):
                raise RuntimeError(f"Boss {sk}[{li}] protrudes outside plate ({c},{rw})")
            for cn in corners:
                cd = min(point_to_seg_dist(cn, r_raw[k], r_raw[(k + 1) % 4]) for k in range(4))
                min_corner_dist = min(min_corner_dist, cd)
                if cd < MIN_CORNER_KEEPOUT_MM - 1e-4:
                    raise RuntimeError(f"Boss {sk}[{li}] corner keep-out violation: {cd:.2f} mm")
        for i in range(len(bosses)):
            for j in range(i + 1, len(bosses)):
                d = poly_to_poly_dist(bosses[i][2], bosses[j][2])
                min_boss_gap = min(min_boss_gap, d)
                if d < MIN_BOSS_GAP_MM - 1e-4:
                    raise RuntimeError(f"Boss pair gap violation on ({c},{rw}): {bosses[i][0]}[{bosses[i][1]}] vs {bosses[j][0]}[{bosses[j][1]}] = {d:.2f} mm")

    return min_boss_gap, min_corner_dist


def eval_seam_lum(lum_1mm, pts, axis):
    vals = []
    h, w = lum_1mm.shape
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        n = max(2, int(math.ceil(float(np.linalg.norm(b - a)))))
        for t in np.linspace(0.0, 1.0, n, endpoint=False):
            p = (1.0 - t) * a + t * b
            ix = int(np.clip(round(p[0]), 0, w - 1))
            iy = int(np.clip(round(p[1]), 0, h - 1))
            vals.append(lum_1mm[iy, ix])
    return float(np.mean(vals)) if vals else 0.0


def apply_dark_edge_mask_routed(rgb_front, all_segs):
    h, w, _ = rgb_front.shape
    mask_line = np.full((h, w), 255, dtype=np.uint8)
    for sk, d in all_segs.items():
        if not d["is_interior"]:
            continue
        pts = d["pts"]
        poly = np.zeros((len(pts), 2), dtype=np.int32)
        for i, p in enumerate(pts):
            xf = int(np.clip(round((WALL_W_MM - p[0]) * PX_PER_MM), 0, w - 1))
            yf = int(np.clip(round((WALL_H_MM - p[1]) * PX_PER_MM), 0, h - 1))
            poly[i, 0] = xf
            poly[i, 1] = yf
        cv2.polylines(mask_line, [poly], isClosed=False, color=0, thickness=1, lineType=cv2.LINE_8)
    dist = cv2.distanceTransform(mask_line, cv2.DIST_L2, 3)
    lum = luminance_grid(rgb_front)
    out = rgb_front.astype(np.float32).copy()
    dark_col = np.array(DARK_EDGE_RGB, dtype=np.float32)
    core_mask = (dist <= 1.0) & (lum <= DARK_EDGE_THRESHOLD)
    halo_mask = (dist > 1.0) & (dist <= 2.0) & (lum <= DARK_EDGE_THRESHOLD)
    out[core_mask, :] = dark_col
    out[halo_mask, :] = out[halo_mask, :] * 0.65 + dark_col * 0.35
    return np.clip(out, 0, 255).astype(np.uint8), int(np.sum(core_mask))


def draw_dashed_line(draw, p0, p1, color, width=2, dash=14, gap=10):
    v = np.array([p1[0] - p0[0], p1[1] - p0[1]], dtype=np.float64)
    L = float(np.linalg.norm(v))
    if L < 1e-6:
        return
    u = v / L
    s = 0.0
    while s < L:
        s_end = min(L, s + dash)
        a = (p0[0] + u[0] * s, p0[1] + u[1] * s)
        b = (p0[0] + u[0] * s_end, p0[1] + u[1] * s_end)
        draw.line([a, b], fill=color, width=width)
        s += dash + gap


def render_seam_map(rgb_front, all_segs, keystones, plates, closeup):
    scale = 2
    sw = int(round(WALL_W_MM * scale))
    sh = int(round(WALL_H_MM * scale))
    base = Image.fromarray(rgb_front, mode="RGB").resize((sw, sh), Image.Resampling.LANCZOS)
    arr = np.array(base, dtype=np.float32) * 0.85
    img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGB").convert("RGBA")
    ov = Image.new("RGBA", img.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(ov)

    def to_px(xb, yw):
        return ((WALL_W_MM - xb) * scale, (WALL_H_MM - yw) * scale)

    for ci in range(1, COLS):
        xn = ci * NOM_W_MM
        draw_dashed_line(draw, to_px(xn, 0.0), to_px(xn, WALL_H_MM), (255, 255, 255, 130), width=2)
    for rj in range(1, ROWS):
        yn = rj * NOM_H_MM
        draw_dashed_line(draw, to_px(0.0, yn), to_px(WALL_W_MM, yn), (255, 255, 255, 130), width=2)

    for sk, d in all_segs.items():
        if not d["is_interior"]:
            continue
        col = (34, 211, 238, 240) if d["axis"] == "V" else (251, 191, 36, 240)
        pts_px = [to_px(p[0], p[1]) for p in d["pts"]]
        draw.line(pts_px, fill=(15, 23, 42, 200), width=7)
        draw.line(pts_px, fill=col, width=4)

    for ks in keystones:
        mx, my = ks["mid_mm"]
        tx, ty = ks["tangent"]
        nx, ny = ks["normal"]
        p_neg = to_px(mx - 18.0 * nx, my - 18.0 * ny)
        p_pos = to_px(mx + 18.0 * nx, my + 18.0 * ny)
        draw.line([p_neg, p_pos], fill=(15, 23, 42, 220), width=11)
        draw.line([p_neg, p_pos], fill=(249, 115, 22, 255), width=6)
        pm = to_px(mx, my)
        draw.ellipse((pm[0] - 5, pm[1] - 5, pm[0] + 5, pm[1] + 5), fill=(254, 243, 199, 255), outline=(15, 23, 42, 255), width=2)

    cx, cy = to_px(closeup["x_mm_back"], closeup["y_mm"])
    rr = 54
    draw.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), outline=(244, 63, 94, 255), width=5)
    f_lbl = ImageFont.truetype(FONT_BOLD, 24)
    f_sm = ImageFont.truetype(FONT_BOLD, 18)
    for pl in plates:
        px, py = to_px(pl["label_center_mm"][0], pl["label_center_mm"][1])
        txt = f"#{pl['order']} {pl['label']}"
        bb = draw.textbbox((0, 0), txt, font=f_sm)
        tw, th = bb[2] - bb[0], bb[3] - bb[1]
        draw.rounded_rectangle((px - tw / 2 - 8, py - th / 2 - 5, px + tw / 2 + 8, py + th / 2 + 5), radius=7, fill=(15, 23, 42, 180))
        draw.text((px - tw / 2 - bb[0], py - th / 2 - bb[1]), txt, font=f_sm, fill=(248, 250, 252, 255))

    draw.rounded_rectangle((28, 24, 980, 126), radius=14, fill=(15, 23, 42, 222), outline=(226, 232, 240, 130), width=2)
    draw.text((48, 38), "Content-Aware Routed Seams (Front View) — Keystone-Only 4×6", font=f_lbl, fill=(248, 250, 252, 255))
    draw.text((48, 76), "Dashed white: nominal straight grid   •   Cyan/Yellow: routed seams (±15 mm max)   •   Orange ticks: 114 Keystones   •   Red ring: close-up corner", font=f_sm, fill=(226, 232, 240, 255))
    Image.alpha_composite(img, ov).convert("RGB").save(SEAM_MAP_PATH, "PNG")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    os.makedirs(TMP_DIR, exist_ok=True)
    shutil.copy2(SRC_ART_PATH, CLEAN_ART_PATH)
    src = Image.open(CLEAN_ART_PATH).convert("RGB")
    if src.size != (OUT_W, OUT_H):
        raise RuntimeError(f"Expected artwork {OUT_W}x{OUT_H}, got {src.size}")

    rgb_front = np.array(src, dtype=np.uint8)
    rgb_world = np.flip(np.flip(rgb_front, axis=0), axis=1)
    cost_grid, lum_1mm = build_cost_grid(rgb_world)

    v_noms = [ci * NOM_W_MM for ci in range(1, COLS)]
    v_curves = []
    v_s = None
    for ci, nom in enumerate(v_noms, start=1):
        sv, pos = dp_route_1d(cost_grid, nom, WALL_W_MM, WALL_H_MM)
        v_s = sv
        v_curves.append(pos)
    v_curves = enforce_span_limit(v_curves, v_noms, MAX_COL_SPAN_MM)

    h_noms = [rj * NOM_H_MM for rj in range(1, ROWS)]
    cost_T = cost_grid.T
    h_curves = []
    h_s = None
    for rj, nom in enumerate(h_noms, start=1):
        sv, pos = dp_route_1d(cost_T, nom, WALL_H_MM, WALL_W_MM)
        h_s = sv
        h_curves.append(pos)
    h_curves = enforce_span_limit(h_curves, h_noms, MAX_ROW_SPAN_MM)

    v_full = {
        0: np.array([[0.0, 0.0], [0.0, WALL_H_MM]], dtype=np.float64),
        COLS: np.array([[WALL_W_MM, 0.0], [WALL_W_MM, WALL_H_MM]], dtype=np.float64),
    }
    for i, c_pos in enumerate(v_curves, start=1):
        v_full[i] = np.column_stack([c_pos, v_s])

    h_full = {
        0: np.array([[0.0, 0.0], [WALL_W_MM, 0.0]], dtype=np.float64),
        ROWS: np.array([[0.0, WALL_H_MM], [WALL_W_MM, WALL_H_MM]], dtype=np.float64),
    }
    for j, r_pos in enumerate(h_curves, start=1):
        h_full[j] = np.column_stack([h_s, r_pos])

    junctions = {}
    v_params = {(ci, rj): 0.0 for ci in range(COLS + 1) for rj in range(ROWS + 1)}
    h_params = {(ci, rj): 0.0 for ci in range(COLS + 1) for rj in range(ROWS + 1)}
    for ci in range(COLS + 1):
        for rj in range(ROWS + 1):
            pt, vp, hp = find_curve_intersection(v_full[ci], h_full[rj])
            junctions[(ci, rj)] = pt
            v_params[(ci, rj)] = vp
            h_params[(ci, rj)] = hp

    v_segs = {}
    for ci in range(COLS + 1):
        for rw in range(ROWS):
            raw_pts = slice_polyline_by_param(v_full[ci], v_params[(ci, rw)], v_params[(ci, rw + 1)])
            is_int = 0 < ci < COLS
            base_pts = rdp_simplify(raw_pts, RDP_TOL_MM) if is_int else np.array([junctions[(ci, rw)], junctions[(ci, rw + 1)]], dtype=np.float64)
            base_pts[0] = junctions[(ci, rw)]
            base_pts[-1] = junctions[(ci, rw + 1)]
            v_segs[(ci, rw)] = {
                "axis": "V",
                "idx": (ci, rw),
                "is_interior": is_int,
                "start_is_outer": rw == 0,
                "end_is_outer": rw == ROWS - 1,
                "base_pts": base_pts,
                "pts": base_pts.copy(),
                "landings": [],
            }

    h_segs = {}
    for rj in range(ROWS + 1):
        for c in range(COLS):
            raw_pts = slice_polyline_by_param(h_full[rj], h_params[(c, rj)], h_params[(c + 1, rj)])
            is_int = 0 < rj < ROWS
            base_pts = rdp_simplify(raw_pts, RDP_TOL_MM) if is_int else np.array([junctions[(c, rj)], junctions[(c + 1, rj)]], dtype=np.float64)
            base_pts[0] = junctions[(c, rj)]
            base_pts[-1] = junctions[(c + 1, rj)]
            h_segs[(rj, c)] = {
                "axis": "H",
                "idx": (rj, c),
                "is_interior": is_int,
                "start_is_outer": c == 0,
                "end_is_outer": c == COLS - 1,
                "base_pts": base_pts,
                "pts": base_pts.copy(),
                "landings": [],
            }

    min_boss_gap, min_corner_dist = validate_and_adjust_segments(v_segs, h_segs, junctions)

    all_segs = {}
    for k, d in v_segs.items():
        all_segs[f"V_{k[0]}_{k[1]}"] = d
    for k, d in h_segs.items():
        all_segs[f"H_{k[0]}_{k[1]}"] = d

    keystones = []
    seg_keystone_map = {}
    for sk, d in sorted(all_segs.items()):
        if not d["is_interior"]:
            continue
        seg_keystone_map[sk] = []
        if d["axis"] == "V":
            ci, rw = d["idx"]
            owner_pos_lbl = plate_info_for_cell(ci - 1, rw)[1]
            owner_neg_lbl = plate_info_for_cell(ci, rw)[1]
            seam_type = "vertical"
        else:
            rj, c = d["idx"]
            owner_pos_lbl = plate_info_for_cell(c, rj)[1]
            owner_neg_lbl = plate_info_for_cell(c, rj - 1)[1]
            seam_type = "horizontal"
        for li, lnd in enumerate(d["landings"]):
            rec = {
                "id": f"KS_{sk}_{li}",
                "seam_id": sk,
                "seam_type": seam_type,
                "site_index": li,
                "owner_pos": owner_pos_lbl,
                "owner_neg": owner_neg_lbl,
                "s_start_mm": round(lnd["s_start"], 4),
                "s_end_mm": round(lnd["s_end"], 4),
                "s_mid_mm": round(lnd["s_mid"], 4),
                "flat_len_mm": round(lnd["flat_len_mm"], 4),
                "mid_mm": [round(float(lnd["mid"][0]), 4), round(float(lnd["mid"][1]), 4)],
                "tangent": [round(float(lnd["tangent"][0]), 6), round(float(lnd["tangent"][1]), 6)],
                "normal": [round(float(lnd["normal"][0]), 6), round(float(lnd["normal"][1]), 6)],
                "theta_rad": round(float(lnd["theta"]), 6),
            }
            keystones.append(rec)
            seg_keystone_map[sk].append(rec)

    seam_metrics = []
    overall_max_dev = 0.0
    for ci in range(1, COLS):
        nom_x = ci * NOM_W_MM
        all_pts = np.vstack([v_segs[(ci, rw)]["pts"] for rw in range(ROWS)])
        devs = all_pts[:, 0] - nom_x
        max_abs = float(np.max(np.abs(devs)))
        overall_max_dev = max(overall_max_dev, max_abs)
        nom_lum = eval_seam_lum(lum_1mm, np.array([[nom_x, 0.0], [nom_x, WALL_H_MM]]), "V")
        rt_lum = eval_seam_lum(lum_1mm, all_pts, "V")
        imp = ((nom_lum - rt_lum) / max(1e-6, nom_lum)) * 100.0
        seam_metrics.append({
            "axis": "vertical",
            "index": ci,
            "nominal_mm_back": round(nom_x, 3),
            "min_mm_back": round(float(np.min(all_pts[:, 0])), 3),
            "max_mm_back": round(float(np.max(all_pts[:, 0])), 3),
            "min_dev_mm": round(float(np.min(devs)), 3),
            "max_dev_mm": round(float(np.max(devs)), 3),
            "max_abs_dev_mm": round(max_abs, 3),
            "nominal_mean_lum": round(nom_lum, 4),
            "routed_mean_lum": round(rt_lum, 4),
            "darkness_improvement_pct": round(imp, 2),
        })
    for rj in range(1, ROWS):
        nom_y = rj * NOM_H_MM
        all_pts = np.vstack([h_segs[(rj, c)]["pts"] for c in range(COLS)])
        devs = all_pts[:, 1] - nom_y
        max_abs = float(np.max(np.abs(devs)))
        overall_max_dev = max(overall_max_dev, max_abs)
        nom_lum = eval_seam_lum(lum_1mm, np.array([[0.0, nom_y], [WALL_W_MM, nom_y]]), "H")
        rt_lum = eval_seam_lum(lum_1mm, all_pts, "H")
        imp = ((nom_lum - rt_lum) / max(1e-6, nom_lum)) * 100.0
        seam_metrics.append({
            "axis": "horizontal",
            "index": rj,
            "nominal_mm_back": round(nom_y, 3),
            "min_mm_back": round(float(np.min(all_pts[:, 1])), 3),
            "max_mm_back": round(float(np.max(all_pts[:, 1])), 3),
            "min_dev_mm": round(float(np.min(devs)), 3),
            "max_dev_mm": round(float(np.max(devs)), 3),
            "max_abs_dev_mm": round(max_abs, 3),
            "nominal_mean_lum": round(nom_lum, 4),
            "routed_mean_lum": round(rt_lum, 4),
            "darkness_improvement_pct": round(imp, 2),
        })

    plates = []
    max_bed_x = 0.0
    max_bed_y = 0.0
    min_w = float("inf")
    max_w = 0.0
    min_h = float("inf")
    max_h = 0.0
    for rw in range(ROWS):
        for c in range(COLS):
            order, label = plate_info_for_cell(c, rw)
            raw_edges = build_plate_edges(c, rw, v_segs, h_segs)
            poly = assemble_ccw_poly(raw_edges)
            xs = poly[:, 0]
            ys = poly[:, 1]
            x0, x1 = float(np.min(xs)), float(np.max(xs))
            y0, y1 = float(np.min(ys)), float(np.max(ys))
            pw = round(x1 - x0, 3)
            ph = round(y1 - y0, 3)
            has_right = c < COLS - 1
            has_bot = rw > 0
            bed_x = round(pw + (SHIPLAP_RUN_MM if has_right else 0.0), 3)
            bed_y = round(ph + (SHIPLAP_RUN_MM if has_bot else 0.0), 3)
            if bed_x > 256.0 or bed_y > 256.0:
                raise RuntimeError(f"Plate {label} exceeds 256 mm bed: {bed_x} x {bed_y}")
            max_bed_x = max(max_bed_x, bed_x)
            max_bed_y = max(max_bed_y, bed_y)
            min_w = min(min_w, pw)
            max_w = max(max_w, pw)
            min_h = min(min_h, ph)
            max_h = max(max_h, ph)

            edge_records = []
            for ed in raw_edges:
                pts = ed["pts"]
                arc = polyline_arclen(pts)
                L = float(arc[-1])
                ks_refs = []
                if ed["is_interior"]:
                    sk = ed["seg_key"]
                    for rec in seg_keystone_map[sk]:
                        if ed["forward"]:
                            ss, se = rec["s_start_mm"], rec["s_end_mm"]
                        else:
                            ss, se = L - rec["s_end_mm"], L - rec["s_start_mm"]
                        ks_refs.append({
                            "id": rec["id"],
                            "seam_id": sk,
                            "seam_type": rec["seam_type"],
                            "s_start_mm": round(ss, 4),
                            "s_end_mm": round(se, 4),
                        })
                    ks_refs.sort(key=lambda r: r["s_start_mm"])
                pol = "none"
                if ed["is_interior"]:
                    pol = "male" if ed["side"] in ("bottom", "right") else "female"
                edge_records.append({
                    "side": ed["side"],
                    "seg_key": ed["seg_key"],
                    "is_interior": ed["is_interior"],
                    "shiplap_polarity": pol,
                    "length_mm": round(L, 4),
                    "pts_mm": [[round(float(p[0]), 4), round(float(p[1]), 4)] for p in pts],
                    "keystone_spans": ks_refs,
                })

            cx_lbl = 0.25 * (junctions[(c, rw)][0] + junctions[(c + 1, rw)][0] + junctions[(c + 1, rw + 1)][0] + junctions[(c, rw + 1)][0])
            cy_lbl = 0.25 * (junctions[(c, rw)][1] + junctions[(c + 1, rw)][1] + junctions[(c + 1, rw + 1)][1] + junctions[(c, rw + 1)][1])
            plates.append({
                "order": order,
                "label": label,
                "col": c,
                "row_world": rw,
                "row_top": ROWS - 1 - rw,
                "bbox_mm": [round(x0, 3), round(x1, 3), round(y0, 3), round(y1, 3)],
                "width_mm": pw,
                "height_mm": ph,
                "bed_x_mm": bed_x,
                "bed_y_mm": bed_y,
                "label_center_mm": [round(float(cx_lbl), 3), round(float(cy_lbl), 3)],
                "edges": edge_records,
            })
    plates.sort(key=lambda p: p["order"])

    masked_rgb, masked_px_count = apply_dark_edge_mask_routed(rgb_front, all_segs)
    Image.fromarray(masked_rgb, mode="RGB").save(MASKED_ART_PATH, "PNG")

    cu_ci, cu_rj = 3, 2
    cu_pt = junctions[(cu_ci, cu_rj)]
    closeup = {
        "col_seam_index": cu_ci,
        "row_seam_index": cu_rj,
        "x_mm_back": round(float(cu_pt[0]), 3),
        "y_mm": round(float(cu_pt[1]), 3),
        "plates": {
            "back_bottom_left": {"order": plate_info_for_cell(cu_ci - 1, cu_rj - 1)[0], "label": plate_info_for_cell(cu_ci - 1, cu_rj - 1)[1], "col": cu_ci - 1, "row_world": cu_rj - 1},
            "back_bottom_right": {"order": plate_info_for_cell(cu_ci, cu_rj - 1)[0], "label": plate_info_for_cell(cu_ci, cu_rj - 1)[1], "col": cu_ci, "row_world": cu_rj - 1},
            "back_top_left": {"order": plate_info_for_cell(cu_ci - 1, cu_rj)[0], "label": plate_info_for_cell(cu_ci - 1, cu_rj)[1], "col": cu_ci - 1, "row_world": cu_rj},
            "back_top_right": {"order": plate_info_for_cell(cu_ci, cu_rj)[0], "label": plate_info_for_cell(cu_ci, cu_rj)[1], "col": cu_ci, "row_world": cu_rj},
        },
    }

    render_seam_map(rgb_front, all_segs, keystones, plates, closeup)

    v_ks_count = sum(1 for k in keystones if k["seam_type"] == "vertical")
    h_ks_count = sum(1 for k in keystones if k["seam_type"] == "horizontal")
    plan = {
        "clean_artwork_path": CLEAN_ART_PATH,
        "masked_artwork_path": MASKED_ART_PATH,
        "seam_map_path": SEAM_MAP_PATH,
        "artwork_px": [OUT_W, OUT_H],
        "px_per_mm": PX_PER_MM,
        "wall_size_mm": [WALL_W_MM, WALL_H_MM],
        "grid": [COLS, ROWS],
        "nominal_plate_mm": [NOM_W_MM, NOM_H_MM],
        "routing_params": {
            "max_dev_mm": MAX_DEV_MM,
            "dp_step_mm": DP_STEP_MM,
            "dp_offset_res_mm": DP_OFFSET_RES_MM,
            "dp_max_slope": DP_MAX_SLOPE,
            "dp_smooth_w": DP_SMOOTH_W,
            "dp_reg_w": DP_REG_W,
            "rdp_tol_mm": RDP_TOL_MM,
            "flat_landing_len_mm": 2.0 * FLAT_HALF_LEN_MM,
            "outer_wall_tab_dist_mm": OUTER_WALL_TAB_DIST_MM,
            "junction_tab_dist_mm": JUNCTION_TAB_DIST_MM,
        },
        "plate_width_range_mm": [round(min_w, 3), round(max_w, 3)],
        "plate_height_range_mm": [round(min_h, 3), round(max_h, 3)],
        "max_printed_bed_mm": [max_bed_x, max_bed_y],
        "bed_margin_256_mm": [round(256.0 - max_bed_x, 3), round(256.0 - max_bed_y, 3)],
        "overall_max_dev_mm": round(overall_max_dev, 3),
        "min_boss_gap_mm": round(min_boss_gap, 3),
        "min_corner_keepout_mm": round(min_corner_dist, 3),
        "dark_edge_masked_core_pixels": masked_px_count,
        "counts": {
            "plates": len(plates),
            "vertical_seam_segments": sum(1 for d in v_segs.values() if d["is_interior"]),
            "horizontal_seam_segments": sum(1 for d in h_segs.values() if d["is_interior"]),
            "keystones_vertical": v_ks_count,
            "keystones_horizontal": h_ks_count,
            "keystones_total": len(keystones),
        },
        "seam_metrics": seam_metrics,
        "closeup_corner": closeup,
        "junctions_mm": {f"{ci}_{rj}": [round(float(pt[0]), 4), round(float(pt[1]), 4)] for (ci, rj), pt in junctions.items()},
        "keystones": keystones,
        "plates": plates,
    }
    with open(PLAN_PATH, "w", encoding="utf-8") as f:
        json.dump(plan, f, indent=2)

    print(f"Copied artwork to {CLEAN_ART_PATH}")
    print(f"Saved masked artwork {MASKED_ART_PATH} (dark-edge core px={masked_px_count})")
    print(f"Saved seam map {SEAM_MAP_PATH}")
    print(f"Keystones: V={v_ks_count}, H={h_ks_count}, total={len(keystones)}")
    print(f"Min boss gap: {min_boss_gap:.2f} mm | Min corner keep-out: {min_corner_dist:.2f} mm")
    print(f"Plate widths: {min_w:.2f}–{max_w:.2f} mm | heights: {min_h:.2f}–{max_h:.2f} mm")
    print(f"Max bed footprint (256 mm): {max_bed_x:.2f} x {max_bed_y:.2f} mm (margins {256.0 - max_bed_x:.2f}, {256.0 - max_bed_y:.2f} mm)")
    print(f"Overall max seam deviation: {overall_max_dev:.2f} mm")
    print(f"Closeup corner (R5C3/R5C4/R4C3/R4C4): x_back={closeup['x_mm_back']} y={closeup['y_mm']}")
    for m in seam_metrics:
        print(f"  {m['axis']:10s} #{m['index']}: nom={m['nominal_mm_back']:6.1f} dev=[{m['min_dev_mm']:+6.2f},{m['max_dev_mm']:+6.2f}] max|dev|={m['max_abs_dev_mm']:5.2f} lum={m['nominal_mean_lum']:.4f}->{m['routed_mean_lum']:.4f} ({m['darkness_improvement_pct']:+.2f}%)")


if __name__ == "__main__":
    main()
