import os
import sys
import bpy

TMP_DIR = "/tmp/panels_keystone_v2_tmp"
BLEND_PATH = os.path.join(TMP_DIR, "panels_4x6.blend")
FRAMES_DIR = os.path.join(TMP_DIR, "video_frames")


def main():
    os.makedirs(FRAMES_DIR, exist_ok=True)
    bpy.ops.wm.open_mainfile(filepath=BLEND_PATH)
    scene = bpy.context.scene
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    f_start = int(args[0]) if len(args) >= 1 else 1
    f_end = int(args[1]) if len(args) >= 2 else 105

    for name in ("L_Front_Key", "L_Front_Fill", "L_Front_Raking", "GalleryWall"):
        o = bpy.data.objects.get(name)
        if o:
            o.hide_render = True
            o.hide_viewport = True
    for name in ("L_Back_Key", "L_Back_Fill", "L_Back_Rim", "BackBench"):
        o = bpy.data.objects.get(name)
        if o:
            o.hide_render = False
            o.hide_viewport = False

    scene.camera = bpy.data.objects["Cam_Video"]
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 14
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.04
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 3
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 1
    scene.cycles.transmission_bounces = 0
    scene.cycles.volume_bounces = 0
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0

    for fr in range(f_start, f_end + 1):
        out_p = os.path.join(FRAMES_DIR, f"frame_{fr:04d}.png")
        scene.frame_set(fr)
        scene.render.filepath = out_p
        bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
