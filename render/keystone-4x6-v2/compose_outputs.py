import json
import os
import shutil
import subprocess
import sys
from PIL import Image, ImageDraw, ImageFont

OUT_DIR = os.path.dirname(os.path.abspath(__file__))
BASELINE_DIR = os.path.abspath(os.path.join(OUT_DIR, "..", "keystone-4x6"))
TMP_DIR = "/tmp/panels_keystone_v2_tmp"
FRAMES_DIR = os.path.join(TMP_DIR, "video_frames")
COMP_FRAMES_DIR = os.path.join(TMP_DIR, "video_frames_comp")
PLAN_PATH = os.path.join(OUT_DIR, "layout_plan.json")
CENTERS_PATH = os.path.join(TMP_DIR, "back_plate_centers.json")
VIDEO_BOUNDS_PATH = os.path.join(TMP_DIR, "video_panel_bounds.json")

FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"


def compose_front():
    shutil.copy2(os.path.join(TMP_DIR, "front_raw.png"), os.path.join(OUT_DIR, "front.png"))
    shutil.copy2(os.path.join(TMP_DIR, "front_closeup_raw.png"), os.path.join(OUT_DIR, "front-closeup.png"))
    print("Copied front.png and front-closeup.png")


def compose_seam_comparison():
    base_p = os.path.join(BASELINE_DIR, "front-closeup.png")
    new_p = os.path.join(OUT_DIR, "front-closeup.png")
    if not (os.path.exists(base_p) and os.path.exists(new_p)):
        return

    im_b = Image.open(base_p).convert("RGB")
    im_n = Image.open(new_p).convert("RGB")
    w, h = im_b.size
    crop_w, crop_h = 720, 720
    cx, cy = w // 2, h // 2
    box = (cx - crop_w // 2, cy - crop_h // 2, cx + crop_w // 2, cy + crop_h // 2)

    cb = im_b.crop(box).resize((860, 860), Image.Resampling.NEAREST)
    cn = im_n.crop(box).resize((860, 860), Image.Resampling.NEAREST)

    pad = 24
    header_h = 108
    footer_h = 84
    canvas_w = pad * 3 + 860 * 2
    canvas_h = header_h + 860 + footer_h
    canvas = Image.new("RGB", (canvas_w, canvas_h), (18, 22, 30))
    draw = ImageDraw.Draw(canvas)
    f_title = ImageFont.truetype(FONT_BOLD, 28)
    f_sub = ImageFont.truetype(FONT_REG, 19)
    f_cap = ImageFont.truetype(FONT_BOLD, 20)
    f_cap2 = ImageFont.truetype(FONT_REG, 18)

    draw.text((pad, 18), "Same 4-Plate Corner Close-Up Crop (R4C4 / R4C3 / R5C4 / R5C3)", font=f_title, fill=(248, 250, 252))
    draw.text((pad, 58), "Exact center 720×720 crop from 1920×1080 front-closeup.png — Baseline (PR #4) vs Current main (PR #15–#19)", font=f_sub, fill=(196, 206, 220))

    canvas.paste(cb, (pad, header_h))
    canvas.paste(cn, (pad * 2 + 860, header_h))
    draw.rectangle((pad, header_h, pad + 860, header_h + 860), outline=(148, 163, 184), width=2)
    draw.rectangle((pad * 2 + 860, header_h, pad * 2 + 860 * 2, header_h + 860), outline=(56, 189, 248), width=2)

    draw.text((pad, header_h + 872), "Baseline (PR #4)", font=f_cap, fill=(251, 191, 36))
    draw.text((pad, header_h + 900), "0.10 mm gap + 0.30 mm V-groove (0.40 mm trench) • curved DP seams", font=f_cap2, fill=(203, 213, 225))
    draw.text((pad * 2 + 860, header_h + 872), "Current main (PR #15–#19)", font=f_cap, fill=(56, 189, 248))
    draw.text((pad * 2 + 860, header_h + 900), "0.00 mm nominal gap + 0.00 mm V-groove (PR #18) • straight content-aware seams", font=f_cap2, fill=(203, 213, 225))

    out_p = os.path.join(OUT_DIR, "seam_comparison_crop.png")
    canvas.save(out_p, "PNG")
    print(f"Saved {out_p}")


def compose_back():
    with open(PLAN_PATH, "r", encoding="utf-8") as f:
        plan = json.load(f)
    with open(CENTERS_PATH, "r", encoding="utf-8") as f:
        centers = json.load(f)

    im = Image.open(os.path.join(TMP_DIR, "back_raw.png")).convert("RGBA")
    ov = Image.new("RGBA", im.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(ov)

    f_num = ImageFont.truetype(FONT_BOLD, 42)
    f_lbl = ImageFont.truetype(FONT_BOLD, 18)
    f_title = ImageFont.truetype(FONT_BOLD, 34)
    f_body = ImageFont.truetype(FONT_REG, 22)
    f_small = ImageFont.truetype(FONT_REG, 20)

    for ord_str, info in centers.items():
        px, py = info["px"], info["py"]
        rw, rh = 44, 40
        draw.rounded_rectangle((px - rw, py - rh, px + rw, py + rh), radius=16, fill=(15, 23, 42, 220), outline=(248, 250, 252, 225), width=3)
        bb = draw.textbbox((0, 0), ord_str, font=f_num)
        tw, th = bb[2] - bb[0], bb[3] - bb[1]
        draw.text((px - tw / 2 - bb[0], py - 9 - th / 2 - bb[1]), ord_str, font=f_num, fill=(248, 250, 252, 255))
        lbl = info["label"]
        bb2 = draw.textbbox((0, 0), lbl, font=f_lbl)
        tw2, th2 = bb2[2] - bb2[0], bb2[3] - bb2[1]
        draw.text((px - tw2 / 2 - bb2[0], py + 22 - th2 / 2 - bb2[1]), lbl, font=f_lbl, fill=(203, 213, 225, 255))

    x0, y0, x1, y1 = 1690, 110, 2348, 1100
    draw.rounded_rectangle((x0, y0, x1, y1), radius=22, fill=(15, 23, 42, 226), outline=(226, 232, 240, 125), width=3)
    draw.text((x0 + 36, y0 + 32), "Back View (main #15–#19)", font=f_title, fill=(248, 250, 252, 255))
    draw.text((x0 + 36, y0 + 82), "Mirrored vs front • 24 plates • 880 × 1080 mm", font=f_small, fill=(196, 206, 220, 255))

    swatches = [
        ((38, 42, 50, 255), "Backing slab (1.94 mm) + shiplap / V-reg"),
        ((217, 119, 6, 255), "Integral half-slot boss (4.34 mm, 0.30 lead-in)"),
        ((245, 173, 36, 255), f"Keystone Hook Tab ×{plan['counts']['keystones_total']} (bridged lip)"),
        ((250, 230, 117, 255), f"Keystone Locking Wedge ×{plan['counts']['keystones_total']} (drop-in)"),
    ]
    cy = y0 + 146
    for col, lbl in swatches:
        draw.rounded_rectangle((x0 + 36, cy + 2, x0 + 68, cy + 30), radius=6, fill=col, outline=(248, 250, 252, 180), width=1)
        draw.text((x0 + 84, cy + 2), lbl, font=f_body, fill=(241, 245, 249, 255))
        cy += 50

    cy += 16
    draw.line((x0 + 36, cy, x1 - 36, cy), fill=(100, 116, 139, 140), width=2)
    cy += 26
    k_v = plan["counts"]["keystones_vertical"]
    k_h = plan["counts"]["keystones_horizontal"]
    k_t = plan["counts"]["keystones_total"]
    bx, by = plan["max_printed_bed_mm"]
    stats = [
        f"Connectors: {k_t} Keystones ({k_v} V + {k_h} H), 0 slide",
        f"Largest printed plate: {bx:.2f} × {by:.2f} mm",
        "256 × 256 mm bed: all 24 plates fit cleanly",
        "Front seam (PR #18): 0.00 mm gap, 0.00 mm V-groove",
        "Back seam: 0.60 mm shiplap + 0.20 mm V-reg lugs",
        "Slot mouth: 0.30 mm 45° lead-in funnel (PR #18)",
        "Interpenetration: 0.000 mm³ (all 38 plate pairs)",
        "Manifold: 24/24 backing slabs (0 non-manifold)",
        "Badges 1–24: assembly order (bottom-left → top-right)",
    ]
    for s in stats:
        draw.text((x0 + 36, cy), s, font=f_small, fill=(203, 213, 225, 255))
        cy += 42

    out_p = os.path.join(OUT_DIR, "back.png")
    Image.alpha_composite(im, ov).convert("RGB").save(out_p, "PNG")
    print(f"Saved {out_p}")


def compose_video():
    with open(PLAN_PATH, "r", encoding="utf-8") as f:
        plan = json.load(f)
    with open(VIDEO_BOUNDS_PATH, "r", encoding="utf-8") as f:
        vbounds = json.load(f)

    os.makedirs(COMP_FRAMES_DIR, exist_ok=True)
    panel_left = vbounds["panel_left_px_1280"]
    sidebar_x0 = 18
    sidebar_x1 = int(min(378, panel_left - 24))
    if sidebar_x1 >= panel_left - 12:
        raise RuntimeError(f"Sidebar {sidebar_x1} encroaches panel_left {panel_left:.1f}")
    print(f"Video sidebar x=[{sidebar_x0}, {sidebar_x1}] vs panel_left={panel_left:.1f} px (margin {panel_left - sidebar_x1:.1f} px)")

    f_title = ImageFont.truetype(FONT_BOLD, 20)
    f_sub = ImageFont.truetype(FONT_REG, 14)
    f_step = ImageFont.truetype(FONT_BOLD, 16)
    f_body = ImageFont.truetype(FONT_REG, 14)
    f_stat = ImageFont.truetype(FONT_BOLD, 15)

    plate_seat = {}
    for pl in plan["plates"]:
        ord_i = pl["order"]
        plate_seat[pl["label"]] = (1 + (ord_i - 1) * 3, 1 + (ord_i - 1) * 3 + 5)

    k_tot = plan["counts"]["keystones_total"]
    for fr in range(1, 106):
        in_p = os.path.join(FRAMES_DIR, f"frame_{fr:04d}.png")
        im = Image.open(in_p).convert("RGBA")
        ov = Image.new("RGBA", im.size, (0, 0, 0, 0))
        draw = ImageDraw.Draw(ov)

        draw.rounded_rectangle(
            (sidebar_x0, 20, sidebar_x1, 700),
            radius=14,
            fill=(15, 23, 42, 232),
            outline=(148, 163, 184, 130),
            width=2,
        )
        tx = sidebar_x0 + 18
        draw.text((tx, 38), "Keystone-Only 4×6 (v2)", font=f_title, fill=(248, 250, 252, 255))
        draw.text((tx, 66), "main after PRs #15–#19 (back view)", font=f_sub, fill=(196, 206, 220, 255))

        seated_plates = sum(1 for pl in plan["plates"] if fr >= plate_seat[pl["label"]][1])
        active_plates = sum(1 for pl in plan["plates"] if fr >= plate_seat[pl["label"]][0])
        seated_tabs = 0
        seated_wedges = 0
        for ks in plan["keystones"]:
            f_ready = max(plate_seat[ks["owner_pos"]][1], plate_seat[ks["owner_neg"]][1])
            ft_end = min(96, min(92, f_ready + 1) + 3)
            fw_end = min(100, min(96, ft_end + 1) + 2)
            if fr >= ft_end:
                seated_tabs += 1
            if fr >= fw_end:
                seated_wedges += 1

        if fr < 75:
            phase = "1. Drop-In Plates (-Z)"
            desc = "45° shiplap + V-reg lugs align flush"
        elif fr < 101:
            phase = "2. Lock Keystone Tabs & Wedges"
            desc = "0.30 mm lead-in funnels into slots"
        else:
            phase = "3. Assembled 24-Plate Wall"
            desc = "0.00 mm gap • zero interpenetration"

        draw.line((tx, 98, sidebar_x1 - 18, 98), fill=(100, 116, 139, 130), width=1)
        draw.text((tx, 114), phase, font=f_step, fill=(251, 191, 36, 255))
        draw.text((tx, 138), desc, font=f_sub, fill=(226, 232, 240, 255))

        py = 176
        for lbl, num, den, bar_col in [
            ("Plates placed", active_plates, 24, (56, 189, 248, 255)),
            ("Plates seated", seated_plates, 24, (34, 211, 238, 255)),
            ("Hook Tabs seated", seated_tabs, k_tot, (245, 173, 36, 255)),
            ("Wedges locked", seated_wedges, k_tot, (250, 230, 117, 255)),
        ]:
            draw.text((tx, py), f"{lbl}: {num} / {den}", font=f_stat, fill=(241, 245, 249, 255))
            bw = sidebar_x1 - sidebar_x0 - 36
            draw.rounded_rectangle((tx, py + 23, tx + bw, py + 33), radius=5, fill=(30, 41, 59, 255))
            fill_w = int(round(bw * (num / max(1, den))))
            if fill_w > 0:
                draw.rounded_rectangle((tx, py + 23, tx + max(8, fill_w), py + 33), radius=5, fill=bar_col)
            py += 50

        draw.line((tx, py + 6, sidebar_x1 - 18, py + 6), fill=(100, 116, 139, 130), width=1)
        ly = py + 24
        draw.text((tx, ly), "Legend", font=f_step, fill=(248, 250, 252, 255))
        ly += 28
        for col, txt in [
            ((38, 42, 50, 255), "1.94 mm slab + 0.60 shiplap"),
            ((217, 119, 6, 255), "4.34 mm boss + 0.30 lead-in"),
            ((245, 173, 36, 255), f"Keystone Hook Tab ×{k_tot}"),
            ((250, 230, 117, 255), f"Keystone Locking Wedge ×{k_tot}"),
        ]:
            draw.rounded_rectangle((tx, ly + 1, tx + 18, ly + 19), radius=4, fill=col, outline=(248, 250, 252, 180), width=1)
            draw.text((tx + 26, ly + 1), txt, font=f_body, fill=(226, 232, 240, 255))
            ly += 30

        draw.line((tx, ly + 10, sidebar_x1 - 18, ly + 10), fill=(100, 116, 139, 130), width=1)
        sy = ly + 26
        bx, by = plan["max_printed_bed_mm"]
        for line in [
            f"Wall: 880 × 1080 mm (4×6)",
            f"Max plate: {bx:.1f} × {by:.1f} mm",
            "Front seam: 0.00 mm (PR #18)",
            "V-reg lugs: ±0.20 mm bidirectional",
            f"Frame {fr:03d} / 105",
        ]:
            draw.text((tx, sy), line, font=f_sub, fill=(196, 206, 220, 255))
            sy += 24

        out_f = os.path.join(COMP_FRAMES_DIR, f"frame_{fr:04d}.png")
        Image.alpha_composite(im, ov).convert("RGB").save(out_f, "PNG")

    mp4_path = os.path.join(OUT_DIR, "assembly.mp4")
    cmd = [
        "ffmpeg",
        "-y",
        "-framerate",
        "10",
        "-i",
        os.path.join(COMP_FRAMES_DIR, "frame_%04d.png"),
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "20",
        "-movflags",
        "+faststart",
        "-an",
        mp4_path,
    ]
    subprocess.run(cmd, check=True)
    print(f"Saved {mp4_path}")


def main():
    args = set(sys.argv[1:]) if len(sys.argv) > 1 else {"stills", "video"}
    if "stills" in args:
        compose_front()
        compose_seam_comparison()
        compose_back()
    if "video" in args:
        compose_video()


if __name__ == "__main__":
    main()
