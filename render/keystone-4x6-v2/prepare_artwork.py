import json
import math
import os
import sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

OUT_DIR = os.path.dirname(os.path.abspath(__file__))
BASELINE_DIR = os.path.abspath(os.path.join(OUT_DIR, "..", "keystone-4x6"))
TMP_DIR = "/tmp/panels_keystone_v2_tmp"
CLEAN_ART_PATH = os.path.join(BASELINE_DIR, "artwork_4x6.png")
RAW_RGBA_PATH = os.path.join(TMP_DIR, "artwork_0.4mm.rgba")
MASKED_ART_PATH = os.path.join(TMP_DIR, "artwork_masked.png")
PLAN_PATH = os.path.join(OUT_DIR, "layout_plan.json")
SEAM_MAP_PATH = os.path.join(OUT_DIR, "seam_map.png")
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"

WALL_W_MM = 880.0
WALL_H_MM = 1080.0
COLS = 4
ROWS = 6
NOM_W_MM = WALL_W_MM / COLS
NOM_H_MM = WALL_H_MM / ROWS
RES_MM = 0.4
GRID_COLS = int(round(WALL_W_MM / RES_MM)) + 1
GRID_ROWS = int(round(WALL_H_MM / RES_MM)) + 1
PX_PER_MM = 3
DARK_EDGE_WIDTH_MM = 0.45
DARK_EDGE_THRESHOLD = 0.35
DARK_EDGE_RGB = (22, 24, 28)


def luminance_grid(rgb_arr):
    f = rgb_arr.astype(np.float32) / 255.0
    return 0.2126 * f[:, :, 0] + 0.7152 * f[:, :, 1] + 0.0722 * f[:, :, 2]


def export_rgba():
    os.makedirs(TMP_DIR, exist_ok=True)
    im = Image.open(CLEAN_ART_PATH).convert("RGBA")
    rs = im.resize((GRID_COLS, GRID_ROWS), Image.Resampling.LANCZOS)
    with open(RAW_RGBA_PATH, "wb") as f:
        f.write(rs.tobytes())
    print(f"Wrote {RAW_RGBA_PATH} ({GRID_COLS}x{GRID_ROWS})")


def eval_rgb_seam_lum(lum_1mm, axis, pos_mm):
    h, w = lum_1mm.shape
    if axis == "vertical":
        ix = int(np.clip(round(pos_mm), 0, w - 1))
        return float(np.mean(lum_1mm[:, ix]))
    iy = int(np.clip(round(pos_mm), 0, h - 1))
    return float(np.mean(lum_1mm[iy, :]))


def apply_dark_edge_mask(rgb_front, col_mm, row_world_mm):
    h, w, _ = rgb_front.shape
    xs_mm = WALL_W_MM - (np.arange(w, dtype=np.float32) + 0.5) / PX_PER_MM
    ys_mm = WALL_H_MM - (np.arange(h, dtype=np.float32) + 0.5) / PX_PER_MM
    dx_min = np.full(w, 1e9, dtype=np.float32)
    for xb in col_mm[1:-1]:
        dx_min = np.minimum(dx_min, np.abs(xs_mm - xb))
    dy_min = np.full(h, 1e9, dtype=np.float32)
    for yw in row_world_mm[1:-1]:
        dy_min = np.minimum(dy_min, np.abs(ys_mm - yw))
    in_band = (dx_min[None, :] <= DARK_EDGE_WIDTH_MM) | (dy_min[:, None] <= DARK_EDGE_WIDTH_MM)
    lum = luminance_grid(rgb_front)
    out = rgb_front.astype(np.float32).copy()
    dark_col = np.array(DARK_EDGE_RGB, dtype=np.float32)
    core_mask = in_band & (lum <= DARK_EDGE_THRESHOLD)
    out[core_mask, :] = dark_col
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


def render_seam_map(rgb_front, plan):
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

    for xb in plan["col_cuts_mm_back"][1:-1]:
        p0, p1 = to_px(xb, 0.0), to_px(xb, WALL_H_MM)
        draw.line([p0, p1], fill=(15, 23, 42, 200), width=7)
        draw.line([p0, p1], fill=(34, 211, 238, 240), width=4)
    for yw in plan["row_cuts_mm_world"][1:-1]:
        p0, p1 = to_px(0.0, yw), to_px(WALL_W_MM, yw)
        draw.line([p0, p1], fill=(15, 23, 42, 200), width=7)
        draw.line([p0, p1], fill=(251, 191, 36, 240), width=4)

    for ks in plan["keystones"]:
        mx, my = ks["mid_mm"]
        nx, ny = ks["normal"]
        p_neg = to_px(mx - 18.0 * nx, my - 18.0 * ny)
        p_pos = to_px(mx + 18.0 * nx, my + 18.0 * ny)
        draw.line([p_neg, p_pos], fill=(15, 23, 42, 220), width=11)
        draw.line([p_neg, p_pos], fill=(249, 115, 22, 255), width=6)
        pm = to_px(mx, my)
        draw.ellipse((pm[0] - 5, pm[1] - 5, pm[0] + 5, pm[1] + 5), fill=(254, 243, 199, 255), outline=(15, 23, 42, 255), width=2)

    cu = plan["closeup_corner"]
    cx, cy = to_px(cu["x_mm_back"], cu["y_mm"])
    rr = 54
    draw.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), outline=(244, 63, 94, 255), width=5)

    f_lbl = ImageFont.truetype(FONT_BOLD, 24)
    f_sm = ImageFont.truetype(FONT_BOLD, 18)
    for pl in plan["plates"]:
        px, py = to_px(pl["label_center_mm"][0], pl["label_center_mm"][1])
        txt = f"#{pl['order']} {pl['label']}"
        bb = draw.textbbox((0, 0), txt, font=f_sm)
        tw, th = bb[2] - bb[0], bb[3] - bb[1]
        draw.rounded_rectangle((px - tw / 2 - 8, py - th / 2 - 5, px + tw / 2 + 8, py + th / 2 + 5), radius=7, fill=(15, 23, 42, 180))
        draw.text((px - tw / 2 - bb[0], py - th / 2 - bb[1]), txt, font=f_sm, fill=(248, 250, 252, 255))

    k_tot = plan["counts"]["keystones_total"]
    max_dev = plan["overall_max_dev_mm"]
    draw.rounded_rectangle((28, 24, 1460, 126), radius=14, fill=(15, 23, 42, 222), outline=(226, 232, 240, 130), width=2)
    draw.text((48, 38), "Content-Aware Seams from main (PR #18) — Keystone-Only 4×6", font=f_lbl, fill=(248, 250, 252, 255))
    draw.text((48, 76), f"Dashed white: nominal grid   •   Cyan/Yellow: PR #18 seams (±{max_dev:.1f} mm max)   •   Orange ticks: {k_tot} Keystones   •   Red ring: close-up", font=f_sm, fill=(226, 232, 240, 255))
    Image.alpha_composite(img, ov).convert("RGB").save(SEAM_MAP_PATH, "PNG")
    print(f"Saved {SEAM_MAP_PATH}")


def finalize_artwork():
    with open(PLAN_PATH, "r", encoding="utf-8") as f:
        plan = json.load(f)
    src = Image.open(CLEAN_ART_PATH).convert("RGB")
    rgb_front = np.array(src, dtype=np.uint8)
    rgb_world = np.flip(np.flip(rgb_front, axis=0), axis=1)
    rgb_1mm = cv2.resize(rgb_world, (int(round(WALL_W_MM)), int(round(WALL_H_MM))), interpolation=cv2.INTER_AREA)
    lum_1mm = luminance_grid(rgb_1mm)

    masked_rgb, masked_px = apply_dark_edge_mask(rgb_front, plan["col_cuts_mm_back"], plan["row_cuts_mm_world"])
    Image.fromarray(masked_rgb, mode="RGB").save(MASKED_ART_PATH, "PNG")

    rgb_metrics = []
    for ci, xb in enumerate(plan["col_cuts_mm_back"][1:-1], start=1):
        nom = ci * NOM_W_MM
        nl = eval_rgb_seam_lum(lum_1mm, "vertical", nom)
        cl = eval_rgb_seam_lum(lum_1mm, "vertical", xb)
        imp = ((nl - cl) / max(1e-6, nl)) * 100.0
        rgb_metrics.append({
            "axis": "vertical",
            "index": ci,
            "nominal_mm_back": round(nom, 3),
            "chosen_mm_back": round(xb, 3),
            "shift_mm": round(xb - nom, 3),
            "nominal_rgb_lum": round(nl, 4),
            "chosen_rgb_lum": round(cl, 4),
            "rgb_darkness_improvement_pct": round(imp, 2),
        })
    row_world_asc = sorted(plan["row_cuts_mm_world"])
    for rj, yw in enumerate(row_world_asc[1:-1], start=1):
        nom = rj * NOM_H_MM
        nl = eval_rgb_seam_lum(lum_1mm, "horizontal", nom)
        cl = eval_rgb_seam_lum(lum_1mm, "horizontal", yw)
        imp = ((nl - cl) / max(1e-6, nl)) * 100.0
        rgb_metrics.append({
            "axis": "horizontal",
            "index": rj,
            "nominal_mm_world": round(nom, 3),
            "chosen_mm_world": round(yw, 3),
            "shift_mm": round(yw - nom, 3),
            "nominal_rgb_lum": round(nl, 4),
            "chosen_rgb_lum": round(cl, 4),
            "rgb_darkness_improvement_pct": round(imp, 2),
        })

    plan["clean_artwork_path"] = CLEAN_ART_PATH
    plan["masked_artwork_path"] = MASKED_ART_PATH
    plan["seam_map_path"] = SEAM_MAP_PATH
    plan["dark_edge_masked_core_pixels"] = masked_px
    plan["rgb_seam_metrics"] = rgb_metrics
    with open(PLAN_PATH, "w", encoding="utf-8") as f:
        json.dump(plan, f, indent=2)

    render_seam_map(rgb_front, plan)
    print(f"Saved {MASKED_ART_PATH} (dark-edge core px={masked_px})")
    for m in rgb_metrics:
        pos_key = "chosen_mm_back" if m["axis"] == "vertical" else "chosen_mm_world"
        nom_key = "nominal_mm_back" if m["axis"] == "vertical" else "nominal_mm_world"
        print(f"  RGB {m['axis']:10s} #{m['index']}: nom={m[nom_key]:6.1f} -> {m[pos_key]:6.2f} ({m['shift_mm']:+6.2f}) lum={m['nominal_rgb_lum']:.4f}->{m['chosen_rgb_lum']:.4f} ({m['rgb_darkness_improvement_pct']:+.2f}%)")


def main():
    if "--finalize" in sys.argv[1:]:
        finalize_artwork()
    else:
        export_rgba()


if __name__ == "__main__":
    main()
