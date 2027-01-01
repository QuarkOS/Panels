import os
import sys
import bpy

TMP_DIR = "/tmp/panels_keystone_v2_tmp"
BLEND_PATH = os.path.join(TMP_DIR, "panels_4x6.blend")


def configure_cycles(scene, samples, res_x, res_y):
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.025
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 2
    scene.cycles.transmission_bounces = 0
    scene.cycles.volume_bounces = 0
    scene.cycles.transparent_max_bounces = 2
    scene.render.resolution_x = res_x
    scene.render.resolution_y = res_y
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0


def set_mode(mode):
    front_names = {"L_Front_Key", "L_Front_Fill", "L_Front_Raking", "GalleryWall"}
    back_names = {"L_Back_Key", "L_Back_Fill", "L_Back_Rim", "BackBench"}
    for name in front_names:
        o = bpy.data.objects.get(name)
        if o:
            o.hide_render = (mode != "front")
            o.hide_viewport = (mode != "front")
    for name in back_names:
        o = bpy.data.objects.get(name)
        if o:
            o.hide_render = (mode != "back")
            o.hide_viewport = (mode != "back")


def main():
    bpy.ops.wm.open_mainfile(filepath=BLEND_PATH)
    scene = bpy.context.scene
    scene.frame_set(105)
    targets = set(sys.argv[sys.argv.index("--") + 1:]) if "--" in sys.argv else {"front", "closeup", "back"}

    if "front" in targets:
        set_mode("front")
        scene.camera = bpy.data.objects["Cam_Front"]
        configure_cycles(scene, 32, 1920, 1080)
        scene.render.filepath = os.path.join(TMP_DIR, "front_raw.png")
        bpy.ops.render.render(write_still=True)

    if "closeup" in targets:
        set_mode("front")
        scene.camera = bpy.data.objects["Cam_Closeup"]
        configure_cycles(scene, 48, 1920, 1080)
        scene.render.filepath = os.path.join(TMP_DIR, "front_closeup_raw.png")
        bpy.ops.render.render(write_still=True)

    if "back" in targets:
        set_mode("back")
        scene.camera = bpy.data.objects["Cam_Back"]
        configure_cycles(scene, 24, 2400, 1800)
        scene.render.filepath = os.path.join(TMP_DIR, "back_raw.png")
        bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
