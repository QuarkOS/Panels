import json
import os
import time
import bpy
from mathutils import Vector, Matrix

OUT_DIR = "/workspace/panels-keystone/render4x6"
TMP_DIR = "/tmp/panels_keystone_tmp"
PLAN_PATH = os.path.join(TMP_DIR, "layout_plan.json")
BLEND_PATH = os.path.join(OUT_DIR, "panels_4x6_keystone.blend")
TOTAL_FRAMES = 210


def aim_camera_y_up(cam, loc, target):
    cam.constraints.clear()
    cam.location = Vector(loc)
    forward = (Vector(target) - Vector(loc)).normalized()
    world_up = Vector((0.0, 1.0, 0.0))
    right = forward.cross(world_up).normalized()
    up = right.cross(forward).normalized()
    rot = Matrix((right, up, -forward)).transposed()
    cam.rotation_euler = rot.to_euler()


def configure_cycles(samples, adaptive, max_bounces, diffuse_bounces, glossy_bounces, rx, ry):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.threads_mode = "AUTO"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = adaptive
    scene.cycles.use_denoising = True
    scene.cycles.denoising_input_passes = "RGB_ALBEDO_NORMAL"
    scene.cycles.max_bounces = max_bounces
    scene.cycles.diffuse_bounces = diffuse_bounces
    scene.cycles.glossy_bounces = glossy_bounces
    scene.cycles.transmission_bounces = 0
    scene.cycles.volume_bounces = 0
    scene.cycles.caustics_reflective = False
    scene.cycles.caustics_refractive = False
    scene.render.use_persistent_data = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.resolution_x = rx
    scene.render.resolution_y = ry
    scene.render.resolution_percentage = 100


def set_mode_front(wall, back_bg, lights_front, lights_back):
    wall.hide_render = False
    back_bg.hide_render = True
    for o in lights_front.objects:
        o.hide_render = False
    for o in lights_back.objects:
        o.hide_render = True


def set_mode_back(wall, back_bg, lights_front, lights_back):
    wall.hide_render = True
    back_bg.hide_render = False
    for o in lights_front.objects:
        o.hide_render = True
    for o in lights_back.objects:
        o.hide_render = False


def render_shot(name, out_file, cam, rx, ry, samples, adaptive):
    scene = bpy.context.scene
    scene.camera = cam
    configure_cycles(samples, adaptive, 3, 2, 1, rx, ry)
    scene.render.filepath = out_file
    t0 = time.time()
    bpy.ops.render.render(write_still=True)
    print(f"Rendered {name} ({rx}x{ry}, {samples} spp) in {time.time() - t0:.2f}s")


def main():
    os.makedirs(TMP_DIR, exist_ok=True)
    with open(PLAN_PATH, "r", encoding="utf-8") as f:
        plan = json.load(f)
    corner = plan["closeup_corner"]
    xc, yc = corner["x_mm_back"], corner["y_mm"]

    bpy.ops.wm.open_mainfile(filepath=BLEND_PATH)
    scene = bpy.context.scene
    scene.frame_set(TOTAL_FRAMES)

    wall = bpy.data.objects["Gallery_Wall"]
    back_bg = bpy.data.objects["Back_Backdrop"]
    lights_front = bpy.data.collections["Lights_Front"]
    lights_back = bpy.data.collections["Lights_Back"]
    cam_front = bpy.data.objects["Cam_Front"]
    cam_closeup = bpy.data.objects["Cam_Closeup"]
    cam_back = bpy.data.objects["Cam_Back"]

    set_mode_front(wall, back_bg, lights_front, lights_back)
    aim_camera_y_up(cam_front, (440.0, 540.0, -3120.0), (440.0, 540.0, 0.0))
    render_shot("front", os.path.join(TMP_DIR, "raw_front.png"), cam_front, 1920, 1080, 32, 0.025)

    aim_camera_y_up(cam_closeup, (xc - 18.0, yc + 10.0, -335.0), (xc, yc, 0.0))
    fk = bpy.data.objects["FrontKey"]
    ff = bpy.data.objects["FrontFill"]
    orig_fk_loc = fk.location.copy()
    orig_fk_e = fk.data.energy
    orig_ff_e = ff.data.energy
    fk.location = (xc + 280.0, yc + 320.0, -360.0)
    fk.data.energy = 1900000.0
    ff.data.energy = 2100000.0
    render_shot("front-closeup", os.path.join(TMP_DIR, "raw_front_closeup.png"), cam_closeup, 1920, 1080, 48, 0.02)
    fk.location = orig_fk_loc
    fk.data.energy = orig_fk_e
    ff.data.energy = orig_ff_e

    set_mode_back(wall, back_bg, lights_front, lights_back)
    render_shot("back", os.path.join(TMP_DIR, "raw_back.png"), cam_back, 2400, 1800, 24, 0.03)


if __name__ == "__main__":
    main()
