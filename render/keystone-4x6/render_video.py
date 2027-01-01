import os
import shutil
import sys
import time
import bpy
from mathutils import Vector, Matrix

OUT_DIR = "/workspace/panels-keystone/render4x6"
TMP_DIR = "/tmp/panels_keystone_tmp"
BLEND_PATH = os.path.join(OUT_DIR, "panels_4x6_keystone.blend")
FRAMES_DIR = os.path.join(TMP_DIR, "video_frames")


def aim_camera_y_up(cam, loc, target, lens):
    cam.constraints.clear()
    cam.location = Vector(loc)
    cam.data.lens = lens
    forward = (Vector(target) - Vector(loc)).normalized()
    world_up = Vector((0.0, 1.0, 0.0))
    right = forward.cross(world_up).normalized()
    up = right.cross(forward).normalized()
    cam.rotation_euler = Matrix((right, up, -forward)).transposed().to_euler()


def configure_cycles(samples, adaptive, rx, ry, denoise=True):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.threads_mode = "AUTO"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = adaptive
    scene.cycles.use_denoising = denoise
    scene.cycles.denoising_input_passes = "RGB_ALBEDO_NORMAL"
    scene.cycles.max_bounces = 2
    scene.cycles.diffuse_bounces = 1
    scene.cycles.glossy_bounces = 1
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


def unlink_bevel_nodes():
    for mat in bpy.data.materials:
        if not mat.use_nodes:
            continue
        nt = mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if not bsdf:
            continue
        for link in list(nt.links):
            if link.to_node == bsdf and link.to_socket.name == "Normal":
                nt.links.remove(link)


def setup_video_scene():
    scene = bpy.context.scene
    wall = bpy.data.objects["Gallery_Wall"]
    back_bg = bpy.data.objects["Back_Backdrop"]
    lights_front = bpy.data.collections["Lights_Front"]
    lights_back = bpy.data.collections["Lights_Back"]
    wall.hide_render = True
    back_bg.hide_render = False
    for o in lights_front.objects:
        o.hide_render = True
    for o in lights_back.objects:
        o.hide_render = False
    cam_v = bpy.data.objects["Cam_Video"]
    scene.camera = cam_v


def state_key():
    parts = []
    for cname in ("Plates", "Hook_Tabs", "Lock_Wedges"):
        col = bpy.data.collections[cname]
        for o in col.objects:
            if o.hide_render:
                parts.append((o.name, 1))
            else:
                parts.append((o.name, 0, round(o.location.x, 3), round(o.location.y, 3), round(o.location.z, 3)))
    return tuple(parts)


def parse_args():
    argv = sys.argv
    if "--" in argv:
        return argv[argv.index("--") + 1 :]
    return []


def main():
    args = parse_args()
    os.makedirs(FRAMES_DIR, exist_ok=True)
    samples = 4
    adaptive = 0.06
    start_f = 1
    end_f = 210
    step = 2
    denoise = "--no-denoise" not in args
    for i, a in enumerate(args):
        if a == "--samples" and i + 1 < len(args):
            samples = int(args[i + 1])
        if a == "--adaptive" and i + 1 < len(args):
            adaptive = float(args[i + 1])
        if a == "--start" and i + 1 < len(args):
            start_f = int(args[i + 1])
        if a == "--end" and i + 1 < len(args):
            end_f = int(args[i + 1])
        if a == "--step" and i + 1 < len(args):
            step = int(args[i + 1])

    bpy.ops.wm.open_mainfile(filepath=BLEND_PATH)
    setup_video_scene()
    unlink_bevel_nodes()
    configure_cycles(samples, adaptive, 1280, 720, denoise=denoise)
    scene = bpy.context.scene

    prev_key = None
    prev_path = None
    rendered = 0
    copied = 0
    t_all = time.time()
    out_idx = 0
    frame_list = list(range(start_f, end_f + 1, step))
    for f in frame_list:
        out_idx += 1
        scene.frame_set(f)
        out_path = os.path.join(FRAMES_DIR, f"frame_{out_idx:04d}.png")
        cur_key = state_key()
        if prev_key is not None and cur_key == prev_key and prev_path is not None:
            shutil.copy2(prev_path, out_path)
            copied += 1
            dt = 0.0
        else:
            scene.render.filepath = out_path
            t0 = time.time()
            bpy.ops.render.render(write_still=True)
            dt = time.time() - t0
            rendered += 1
            prev_key = cur_key
            prev_path = out_path
        if out_idx in (1, len(frame_list)) or out_idx % 15 == 0:
            elapsed = time.time() - t_all
            avg = elapsed / max(1, rendered)
            print(f"Out {out_idx:03d}/{len(frame_list)} (src {f:03d}) dt={dt:.2f}s rendered={rendered} copied={copied} elapsed={elapsed:.1f}s avg={avg:.2f}s")
    print(f"Done {len(frame_list)} out frames in {time.time() - t_all:.1f}s (rendered={rendered}, copied={copied})")


if __name__ == "__main__":
    main()
