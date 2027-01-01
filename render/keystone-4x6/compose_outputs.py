import json
import os
import subprocess
import sys
from PIL import Image, ImageDraw, ImageFont

OUT_DIR = os.path.dirname(os.path.abspath(__file__))
TMP_DIR = "/tmp/panels_keystone_tmp"
CENTERS_PATH = os.path.join(TMP_DIR, "back_plate_centers.json")
VERIFY_PATH = os.path.join(TMP_DIR, "verification.json")
PLAN_PATH = os.path.join(OUT_DIR, "layout_plan.json")
VIDEO_BOUNDS_PATH = os.path.join(TMP_DIR, "video_panel_bounds.json")
VIDEO_FRAMES_DIR = os.path.join(TMP_DIR, "video_frames")
LABELED_VIDEO_DIR = os.path.join(TMP_DIR, "labeled_video_frames")
MP4_PATH = os.path.join(OUT_DIR, "assembly.mp4")

FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"

COL_BG = (15, 23, 42, 224)
COL_BORDER = (226, 232, 240, 115)
COL_TEXT = (248, 250, 252, 255)
COL_MUTED = (203, 213, 225, 255)
COL_AMBER = (225, 95, 18, 255)
COL_AMBER_LT = (250, 168, 32, 255)
COL_BADGE_BG = (15, 23, 42, 218)
COL_BADGE_BORDER = (248, 250, 252, 220)
COL_LOCK = (52, 211, 153, 255)


def font(path, size):
    return ImageFont.truetype(path, size=size)


def draw_centered_text(draw, cx, cy, text, fnt, fill):
    bb = draw.textbbox((0, 0), text, font=fnt)
    tw = bb[2] - bb[0]
    th = bb[3] - bb[1]
    draw.text((cx - tw / 2.0 - bb[0], cy - th / 2.0 - bb[1]), text, font=fnt, fill=fill)


def compose_stills():
    for src_name, dst_name in [("raw_front.png", "front.png"), ("raw_front_closeup.png", "front-closeup.png")]:
        src = os.path.join(TMP_DIR, src_name)
        dst = os.path.join(OUT_DIR, dst_name)
        if os.path.exists(src):
            Image.open(src).convert("RGB").save(dst, "PNG")
            print(f"Wrote {dst}")

    raw_back = os.path.join(TMP_DIR, "raw_back.png")
    if not os.path.exists(raw_back):
        return
    with open(CENTERS_PATH, "r", encoding="utf-8") as f:
        centers = json.load(f)
    with open(VERIFY_PATH, "r", encoding="utf-8") as f:
        ver = json.load(f)
    with open(PLAN_PATH, "r", encoding="utf-8") as f:
        plan = json.load(f)

    img = Image.open(raw_back).convert("RGBA")
    overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    f_num = font(FONT_BOLD, 44)
    f_lbl = font(FONT_BOLD, 18)
    for rec in centers["plates"]:
        px, py = rec["px_2400x1800"]
        order = str(rec["order"])
        lbl = rec["label"]
        rw, rh = 44, 40
        x0, y0, x1, y1 = int(px - rw), int(py - rh), int(px + rw), int(py + rh)
        draw.rounded_rectangle((x0, y0, x1, y1), radius=16, fill=COL_BADGE_BG, outline=COL_BADGE_BORDER, width=3)
        draw_centered_text(draw, px, py - 9, order, f_num, COL_TEXT)
        draw_centered_text(draw, px, py + 22, lbl, f_lbl, COL_MUTED)

    counts = ver["counts"]
    card_x0 = 1690
    card_x1 = 2348
    card_y0 = 110
    card_y1 = 1690
    draw.rounded_rectangle((card_x0, card_y0, card_x1, card_y1), radius=22, fill=COL_BG, outline=COL_BORDER, width=3)

    cx = card_x0 + 44
    cw = card_x1 - card_x0 - 88
    f_title = font(FONT_BOLD, 39)
    f_sub = font(FONT_BOLD, 21)
    f_h = font(FONT_BOLD, 24)
    f_body = font(FONT_REG, 20)
    f_small = font(FONT_REG, 19)

    y = card_y0 + 46
    draw.text((cx, y), "4×6 Keystone Back View", font=f_title, fill=COL_TEXT)
    y += 58
    draw.text((cx, y), "Actual back seen from behind", font=f_sub, fill=COL_AMBER_LT)
    y += 28
    draw.text((cx, y), "(horizontally mirrored vs front)", font=f_sub, fill=COL_AMBER_LT)
    y += 54
    draw.line((cx, y, cx + cw, y), fill=(148, 163, 184, 110), width=2)
    y += 36

    draw.text((cx, y), "CONNECTOR LEGEND (SINGLE TYPE)", font=font(FONT_BOLD, 19), fill=COL_MUTED)
    y += 44

    sw = 44
    draw.rounded_rectangle((cx, y + 4, cx + sw, y + 4 + sw), radius=9, fill=COL_AMBER, outline=COL_AMBER_LT, width=2)
    draw.text((cx + sw + 20, y), f"Keystone tab + wedge ({counts['hook_tabs']})", font=f_h, fill=COL_TEXT)
    draw.text((cx + sw + 20, y + 36), f"Vertical: {counts['keystones_vertical']}  ({counts['vertical_seam_segments']} seams × 3)", font=f_body, fill=COL_MUTED)
    draw.text((cx + sw + 20, y + 64), f"Horizontal: {counts['keystones_horizontal']}  ({counts['horizontal_seam_segments']} seams × 3)", font=f_body, fill=COL_MUTED)
    draw.text((cx + sw + 20, y + 92), "36 mm hooked split tab + locking wedge", font=f_body, fill=COL_MUTED)
    draw.text((cx + sw + 20, y + 120), "No slide joints — dropped −Z from back", font=f_body, fill=COL_MUTED)
    y += 176

    draw.rounded_rectangle((cx, y + 4, cx + sw, y + 4 + sw), radius=9, fill=COL_BADGE_BG, outline=COL_BADGE_BORDER, width=3)
    draw_centered_text(draw, cx + sw / 2.0, y + 4 + sw / 2.0, "1", font(FONT_BOLD, 24), COL_TEXT)
    draw.text((cx + sw + 20, y), "Assembly order: 1 → 24", font=f_h, fill=COL_TEXT)
    draw.text((cx + sw + 20, y + 36), "Face-down on flat table", font=f_body, fill=COL_MUTED)
    draw.text((cx + sw + 20, y + 64), "Bottom row first (R6 → R1)", font=f_body, fill=COL_MUTED)
    draw.text((cx + sw + 20, y + 92), "Right to left in back view (C4 → C1)", font=f_body, fill=COL_MUTED)
    y += 156

    draw.line((cx, y, cx + cw, y), fill=(148, 163, 184, 110), width=2)
    y += 36
    draw.text((cx, y), "DIMENSIONS & FIT", font=font(FONT_BOLD, 19), fill=COL_MUTED)
    y += 42
    min_w, max_w = plan["plate_width_range_mm"]
    min_h, max_h = plan["plate_height_range_mm"]
    bx, by = plan["max_printed_bed_mm"]
    max_dev = plan["overall_max_dev_mm"]
    lines = [
        ("Overall assembled", "880 × 1080 mm (4 × 6 plates)"),
        ("Nominal plate", "220 × 180 mm (routed seams)"),
        ("Routed widths", f"{min_w:.1f}–{max_w:.1f} mm"),
        ("Routed heights", f"{min_h:.1f}–{max_h:.1f} mm"),
        ("Max seam deviation", f"±{max_dev:.2f} mm (DP art-aware)"),
        ("Max bed footprint", f"{bx:.1f} × {by:.1f} mm (256 bed)"),
        ("Normal slab thick.", "1.94 mm (0.74 art + 0.60 + 0.60)"),
        ("Keystone boss", "4.34 mm (+2.40 mm raised)"),
        ("Fit clearance", "c = 0.18 mm / side"),
        ("Seam gap", "0.10 mm + 0.15 mm/side chamfer"),
    ]
    for k, v in lines:
        draw.text((cx, y), k + ":", font=font(FONT_BOLD, 19), fill=COL_TEXT)
        draw.text((cx + 225, y), v, font=f_small, fill=COL_MUTED)
        y += 38

    y += 20
    draw.line((cx, y, cx + cw, y), fill=(148, 163, 184, 110), width=2)
    y += 36
    draw.text((cx, y), "ASSEMBLY STEPS (DROP-IN ONLY)", font=font(FONT_BOLD, 19), fill=COL_MUTED)
    y += 42
    steps = [
        "1. Lay plates 1 → 24 face-down straight −Z",
        "   onto their routed 45° shiplap edges.",
        f"2. Drop all {counts['hook_tabs']} amber hooked tabs straight",
        "   −Z across every seam (V + H) from back.",
        f"3. Press all {counts['lock_wedges']} locking wedges flush",
        "   into tab splits to lock rigidly.",
    ]
    for st in steps:
        draw.text((cx, y), st, font=f_small, fill=COL_MUTED)
        y += 33

    y += 22
    draw.line((cx, y, cx + cw, y), fill=(148, 163, 184, 110), width=2)
    y += 30
    draw.text((cx, y), "PARTS SUMMARY", font=font(FONT_BOLD, 19), fill=COL_MUTED)
    y += 38
    draw.text((cx, y), f"24 plates  •  {counts['tab_half_slot_bosses']} integral half-slot bosses", font=f_small, fill=COL_MUTED)
    y += 32
    draw.text((cx, y), f"{counts['hook_tabs']} tabs + {counts['lock_wedges']} wedges = {counts['hook_tabs'] + counts['lock_wedges']} loose parts", font=f_small, fill=COL_MUTED)
    y += 32
    draw.text((cx, y), "0 slide joints  •  38 seam segments total", font=f_small, fill=COL_AMBER_LT)

    out_path = os.path.join(OUT_DIR, "back.png")
    Image.alpha_composite(img, overlay).convert("RGB").save(out_path, "PNG")
    print(f"Wrote {out_path}")


def video_phase(frame_num, total_tabs, total_wedges):
    if frame_num <= 125:
        idx = min(24, max(1, (frame_num - 2) // 5 + 1))
        return f"Plates {idx}/24", "drop straight −Z", COL_TEXT
    if frame_num <= 162:
        return "Hooked tabs", f"drop −Z ({total_tabs} parts)", COL_AMBER_LT
    if frame_num <= 196:
        return "Locking wedges", f"press flush ({total_wedges} parts)", COL_AMBER_LT
    return "Locked", f"24 plates • {total_tabs} Keystones", COL_LOCK


def wrap_text(draw, text, fnt, max_w):
    words = text.split(" ")
    lines = []
    cur = ""
    for wd in words:
        cand = wd if not cur else cur + " " + wd
        bb = draw.textbbox((0, 0), cand, font=fnt)
        if bb[2] - bb[0] <= max_w:
            cur = cand
        else:
            if cur:
                lines.append(cur)
            cur = wd
    if cur:
        lines.append(cur)
    return lines


def compose_video(fps=10, total_frames=105, step=2):
    os.makedirs(LABELED_VIDEO_DIR, exist_ok=True)
    with open(VIDEO_BOUNDS_PATH, "r", encoding="utf-8") as f:
        vbounds = json.load(f)
    with open(VERIFY_PATH, "r", encoding="utf-8") as f:
        ver = json.load(f)
    counts = ver["counts"]
    panel_min_x = float(vbounds["min_x"])
    card_x0 = 24
    card_x1 = int(min(392, panel_min_x - 24))
    assert card_x1 <= panel_min_x - 20.0, f"Overlay x1={card_x1} too close to panel min_x={panel_min_x}"
    assert card_x1 - card_x0 >= 220, f"Left margin too narrow: {card_x1 - card_x0}px (panel min_x={panel_min_x})"

    f_title = font(FONT_BOLD, 24)
    f_phase = font(FONT_BOLD, 22)
    f_sub = font(FONT_REG, 18)
    f_hdr = font(FONT_BOLD, 15)
    f_body = font(FONT_REG, 16)
    cw = card_x1 - card_x0 - 40

    for f in range(1, total_frames + 1):
        src_f = 1 + (f - 1) * step
        src = os.path.join(VIDEO_FRAMES_DIR, f"frame_{f:04d}.png")
        dst = os.path.join(LABELED_VIDEO_DIR, f"frame_{f:04d}.png")
        img = Image.open(src).convert("RGBA")
        overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
        draw = ImageDraw.Draw(overlay)

        draw.rounded_rectangle((card_x0, 28, card_x1, img.height - 28), radius=16, fill=COL_BG, outline=COL_BORDER, width=2)
        cx = card_x0 + 20
        y = 54
        draw.text((cx, y), "Keystone-Only 4×6", font=f_title, fill=COL_TEXT)
        y += 34
        draw.text((cx, y), "Back view (mirrored vs front)", font=f_body, fill=COL_AMBER_LT)
        y += 34
        draw.line((cx, y, cx + cw, y), fill=(148, 163, 184, 100), width=2)
        y += 28

        draw.text((cx, y), "CURRENT STEP", font=f_hdr, fill=COL_MUTED)
        y += 28
        ph_title, ph_sub, dot = video_phase(src_f, counts["hook_tabs"], counts["lock_wedges"])
        draw.ellipse((cx, y + 6, cx + 16, y + 22), fill=dot)
        draw.text((cx + 26, y), ph_title, font=f_phase, fill=COL_TEXT)
        y += 34
        draw.text((cx + 26, y), ph_sub, font=f_sub, fill=COL_MUTED)
        y += 50
        draw.line((cx, y, cx + cw, y), fill=(148, 163, 184, 100), width=2)
        y += 28

        draw.text((cx, y), "CONNECTOR", font=f_hdr, fill=COL_MUTED)
        y += 28
        draw.rounded_rectangle((cx, y + 2, cx + 22, y + 24), radius=5, fill=COL_AMBER, outline=COL_AMBER_LT, width=2)
        draw.text((cx + 32, y + 2), "Amber: Keystone", font=f_sub, fill=COL_TEXT)
        y += 34
        for line in wrap_text(draw, f"{counts['keystones_vertical']} vertical + {counts['keystones_horizontal']} horizontal", f_body, cw):
            draw.text((cx, y), line, font=f_body, fill=COL_MUTED)
            y += 24
        for line in wrap_text(draw, f"= {counts['hook_tabs']} tabs + {counts['lock_wedges']} wedges", f_body, cw):
            draw.text((cx, y), line, font=f_body, fill=COL_MUTED)
            y += 24
        y += 26
        draw.line((cx, y, cx + cw, y), fill=(148, 163, 184, 100), width=2)
        y += 28

        draw.text((cx, y), "ASSEMBLY ORDER", font=f_hdr, fill=COL_MUTED)
        y += 28
        for txt in (
            "1. Drop plates 1→24 −Z",
            "   (R6→R1, right→left)",
            f"2. Drop {counts['hook_tabs']} tabs −Z",
            f"3. Press {counts['lock_wedges']} wedges flush",
        ):
            draw.text((cx, y), txt, font=f_body, fill=COL_MUTED)
            y += 26

        y = img.height - 86
        draw.line((cx, y - 16, cx + cw, y - 16), fill=(148, 163, 184, 100), width=2)
        draw.text((cx, y), "No slide joints", font=f_body, fill=COL_AMBER_LT)
        draw.text((cx, y + 24), "Content-aware routed seams", font=f_body, fill=COL_MUTED)

        Image.alpha_composite(img, overlay).convert("RGB").save(dst, "PNG")

    cmd = [
        "ffmpeg",
        "-y",
        "-framerate",
        str(fps),
        "-i",
        os.path.join(LABELED_VIDEO_DIR, "frame_%04d.png"),
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "19",
        "-preset",
        "medium",
        "-movflags",
        "+faststart",
        "-an",
        MP4_PATH,
    ]
    subprocess.run(cmd, check=True)
    print(f"Encoded {MP4_PATH} (overlay x=[{card_x0},{card_x1}] vs panel min_x={panel_min_x:.1f})")


def main():
    args = sys.argv[1:]
    fps = 10
    frames = 105
    step = 2
    for i, a in enumerate(args):
        if a == "--fps" and i + 1 < len(args):
            fps = int(args[i + 1])
        if a == "--frames" and i + 1 < len(args):
            frames = int(args[i + 1])
        if a == "--step" and i + 1 < len(args):
            step = int(args[i + 1])
    if "--stills" in args or not args:
        compose_stills()
    if "--video" in args:
        compose_video(fps=fps, total_frames=frames, step=step)


if __name__ == "__main__":
    main()
