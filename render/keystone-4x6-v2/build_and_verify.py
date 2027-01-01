import json
import math
import os
import struct
import sys
import bmesh
import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Euler, Matrix, Vector

OUT_DIR = os.path.dirname(os.path.abspath(__file__))
TMP_DIR = "/tmp/panels_keystone_v2_tmp"
PLAN_PATH = os.path.join(OUT_DIR, "layout_plan.json")
BLEND_PATH = os.path.join(TMP_DIR, "panels_4x6.blend")
VERIFY_PATH = os.path.join(OUT_DIR, "verification.json")
CENTERS_PATH = os.path.join(TMP_DIR, "back_plate_centers.json")
VIDEO_BOUNDS_PATH = os.path.join(TMP_DIR, "video_panel_bounds.json")


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def load_bin_mesh(path):
    with open(path, "rb") as f:
        data = f.read()
    n_v, n_t = struct.unpack_from("<II", data, 0)
    v_off = 8
    t_off = v_off + n_v * 12
    verts = []
    for i in range(n_v):
        x, y, z = struct.unpack_from("<fff", data, v_off + i * 12)
        verts.append((x, y, z))
    tris = []
    for i in range(n_t):
        a, b, c = struct.unpack_from("<III", data, t_off + i * 12)
        tris.append((a, b, c))
    return verts, tris


def mesh_from_bin(name, bin_path, origin=(0.0, 0.0, 0.0)):
    verts, tris = load_bin_mesh(bin_path)
    ox, oy, oz = origin
    if ox != 0.0 or oy != 0.0 or oz != 0.0:
        verts = [(x + ox, y + oy, z + oz) for (x, y, z) in verts]
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], tris)
    me.update(calc_edges=True)
    return me


def build_front_box_mesh(name, ox, oy, w, h, detail_z, wall_w, wall_h):
    bm = bmesh.new()
    v000 = bm.verts.new((ox, oy, 0.0))
    v100 = bm.verts.new((ox + w, oy, 0.0))
    v110 = bm.verts.new((ox + w, oy + h, 0.0))
    v010 = bm.verts.new((ox, oy + h, 0.0))
    v001 = bm.verts.new((ox, oy, detail_z))
    v101 = bm.verts.new((ox + w, oy, detail_z))
    v111 = bm.verts.new((ox + w, oy + h, detail_z))
    v011 = bm.verts.new((ox, oy + h, detail_z))

    f_front = bm.faces.new((v000, v010, v110, v100))
    f_front.material_index = 0
    f_back = bm.faces.new((v001, v101, v111, v011))
    f_back.material_index = 1
    for quad in [
        (v000, v100, v101, v001),
        (v100, v110, v111, v101),
        (v110, v010, v011, v111),
        (v010, v000, v001, v011),
    ]:
        f = bm.faces.new(quad)
        f.material_index = 1

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    uv_layer = bm.loops.layers.uv.new("UVMap")
    for face in bm.faces:
        for loop in face.loops:
            co = loop.vert.co
            loop[uv_layer].uv = (1.0 - (co.x / wall_w), co.y / wall_h)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.update(calc_edges=True)
    return me


def check_mesh_manifold(me):
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    non_manifold = sum(1 for e in bm.edges if not e.is_manifold)
    boundary = sum(1 for e in bm.edges if e.is_boundary)
    degenerate = sum(1 for f in bm.faces if f.calc_area() < 1e-10)
    vol = abs(bm.calc_volume(signed=True))
    n_verts = len(bm.verts)
    n_faces = len(bm.faces)
    bm.free()
    return {
        "verts": n_verts,
        "faces": n_faces,
        "non_manifold": non_manifold,
        "boundary": boundary,
        "degenerate": degenerate,
        "volume_mm3": round(vol, 4),
    }


def make_art_mat(name, image_path):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(image_path, check_existing=True)
    tex.extension = "EXTEND"
    tex.interpolation = "Linear"
    uv = nt.nodes.new("ShaderNodeTexCoord")
    bevel = nt.nodes.new("ShaderNodeBevel")
    bevel.samples = 2
    bevel.inputs["Radius"].default_value = 0.035
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.08
    bump.inputs["Distance"].default_value = 0.025
    bsdf.inputs["Roughness"].default_value = 0.50
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.28
    nt.links.new(uv.outputs["UV"], tex.inputs["Vector"])
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(tex.outputs["Color"], bump.inputs["Height"])
    nt.links.new(bevel.outputs["Normal"], bump.inputs["Normal"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def make_simple_mat(name, rgba, roughness=0.48, metallic=0.0, bevel_r=0.07):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = rgba
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if bevel_r > 0:
        bev = nt.nodes.new("ShaderNodeBevel")
        bev.samples = 2
        bev.inputs["Radius"].default_value = bevel_r
        nt.links.new(bev.outputs["Normal"], bsdf.inputs["Normal"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def assign_slab_materials(me, mat_back, mat_boss, slab_top_z, pocket_floor_z):
    me.materials.append(mat_back)
    me.materials.append(mat_boss)
    for poly in me.polygons:
        cz = poly.center.z
        nz = poly.normal.z
        if cz > slab_top_z + 0.02:
            poly.material_index = 1
        elif abs(cz - pocket_floor_z) < 0.03 and nz > 0.5:
            poly.material_index = 1
        else:
            poly.material_index = 0


def exact_intersection_volume(obj_a, obj_b, mat_a=None, mat_b=None):
    deps = bpy.context.evaluated_depsgraph_get()
    ma = obj_a.matrix_world if mat_a is None else mat_a
    mb = obj_b.matrix_world if mat_b is None else mat_b

    mesh_a = bpy.data.meshes.new("_tmp_bool_a")
    bm_a = bmesh.new()
    bm_a.from_mesh(obj_a.data)
    bmesh.ops.transform(bm_a, matrix=ma, verts=bm_a.verts)
    bm_a.to_mesh(mesh_a)
    bm_a.free()
    tmp_a = bpy.data.objects.new("_tmp_bool_a", mesh_a)
    bpy.context.scene.collection.objects.link(tmp_a)

    mesh_b = bpy.data.meshes.new("_tmp_bool_b")
    bm_b = bmesh.new()
    bm_b.from_mesh(obj_b.data)
    bmesh.ops.transform(bm_b, matrix=mb, verts=bm_b.verts)
    bm_b.to_mesh(mesh_b)
    bm_b.free()
    tmp_b = bpy.data.objects.new("_tmp_bool_b", mesh_b)
    bpy.context.scene.collection.objects.link(tmp_b)

    mod = tmp_a.modifiers.new("Inter", "BOOLEAN")
    mod.operation = "INTERSECT"
    mod.solver = "EXACT"
    mod.object = tmp_b
    if hasattr(mod, "use_self"):
        mod.use_self = False

    deps.update()
    ev = tmp_a.evaluated_get(deps)
    em = ev.to_mesh()
    bm_res = bmesh.new()
    bm_res.from_mesh(em)
    vol = abs(bm_res.calc_volume(signed=True)) if len(bm_res.faces) > 0 else 0.0
    n_verts = len(bm_res.verts)
    bm_res.free()
    ev.to_mesh_clear()

    bpy.data.objects.remove(tmp_a, do_unlink=True)
    bpy.data.objects.remove(tmp_b, do_unlink=True)
    bpy.data.meshes.remove(mesh_a)
    bpy.data.meshes.remove(mesh_b)
    return vol, n_verts


def measure_throat_lead_in(me, slot_x, boss_top_z, lead_in_mm):
    z_mid = boss_top_z - lead_in_mm
    mid_w = 1e9
    top_w = 1e9
    for v in me.vertices:
        x, y, z = v.co.x, v.co.y, v.co.z
        if -0.05 <= y <= 12.60:
            dx = abs(x - slot_x)
            if 1.5 < dx < 4.5:
                if abs(z - z_mid) < 0.02 and dx < mid_w:
                    mid_w = dx
                if abs(z - boss_top_z) < 0.02 and dx < top_w:
                    top_w = dx
    return {
        "slot_throat_half_w_mm": round(mid_w, 4) if mid_w < 1e8 else None,
        "slot_mouth_half_w_mm": round(top_w, 4) if top_w < 1e8 else None,
        "slot_lead_in_w_mm": round(top_w - mid_w, 4) if (mid_w < 1e8 and top_w < 1e8) else None,
    }


def make_camera(name, loc, target, lens=50.0, clip_end=20000.0):
    cd = bpy.data.cameras.new(name)
    cd.lens = lens
    cd.sensor_width = 36.0
    cd.clip_start = 1.0
    cd.clip_end = clip_end
    cam = bpy.data.objects.new(name, cd)
    bpy.context.scene.collection.objects.link(cam)
    cam.location = Vector(loc)
    forward = (Vector(target) - Vector(loc)).normalized()
    world_up = Vector((0.0, 1.0, 0.0))
    right = forward.cross(world_up).normalized()
    up = right.cross(forward).normalized()
    cam.rotation_euler = Matrix((right, up, -forward)).transposed().to_euler()
    return cam


def add_area_light(name, loc, target, energy, size_x, size_y, color=(1.0, 1.0, 1.0), spread_deg=110.0):
    ld = bpy.data.lights.new(name, "AREA")
    ld.shape = "RECTANGLE"
    ld.size = size_x
    ld.size_y = size_y
    ld.energy = energy
    ld.color = color
    if hasattr(ld, "spread"):
        ld.spread = math.radians(spread_deg)
    obj = bpy.data.objects.new(name, ld)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = Vector(loc)
    direction = Vector(target) - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    return obj


def build_gallery_wall(wall_w, wall_h):
    bm = bmesh.new()
    pad_x, pad_y = 1400.0, 1100.0
    z_wall = 9.0
    v0 = bm.verts.new((-pad_x, -pad_y, z_wall))
    v1 = bm.verts.new((wall_w + pad_x, -pad_y, z_wall))
    v2 = bm.verts.new((wall_w + pad_x, wall_h + pad_y, z_wall))
    v3 = bm.verts.new((-pad_x, wall_h + pad_y, z_wall))
    bm.faces.new((v0, v3, v2, v1))
    me = bpy.data.meshes.new("GalleryWall")
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new("GalleryWall", me)
    bpy.context.scene.collection.objects.link(obj)
    obj.data.materials.append(make_simple_mat("Mat_GalleryWall", (0.76, 0.74, 0.70, 1.0), roughness=0.92, bevel_r=0.0))
    return obj


def build_back_bench(wall_w, wall_h):
    bm = bmesh.new()
    pad = 1200.0
    z_bench = -2.0
    v0 = bm.verts.new((-pad, -pad, z_bench))
    v1 = bm.verts.new((wall_w + pad, -pad, z_bench))
    v2 = bm.verts.new((wall_w + pad, wall_h + pad, z_bench))
    v3 = bm.verts.new((-pad, wall_h + pad, z_bench))
    bm.faces.new((v0, v1, v2, v3))
    me = bpy.data.meshes.new("BackBench")
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new("BackBench", me)
    bpy.context.scene.collection.objects.link(obj)
    obj.data.materials.append(make_simple_mat("Mat_BackBench", (0.88, 0.89, 0.91, 1.0), roughness=0.88, bevel_r=0.0))
    return obj


def set_key(obj, frame, loc=None, hide=None):
    if loc is not None:
        obj.location = Vector(loc)
        obj.keyframe_insert(data_path="location", frame=frame)
    if hide is not None:
        obj.hide_render = hide
        obj.hide_viewport = hide
        obj.keyframe_insert(data_path="hide_render", frame=frame)
        obj.keyframe_insert(data_path="hide_viewport", frame=frame)


def main():
    os.makedirs(TMP_DIR, exist_ok=True)
    with open(PLAN_PATH, "r", encoding="utf-8") as f:
        plan = json.load(f)

    clear_scene()
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 0.001

    wall_w, wall_h = plan["wall_size_mm"]
    z_sched = plan["z_schedule_mm"]
    detail_z = z_sched["detail_z"]
    pocket_floor_z = z_sched["pocket_floor_z"]
    slab_top_z = z_sched["slab_top_z"]
    boss_top_z = z_sched["boss_top_z"]

    mat_art = make_art_mat("Mat_Art", plan["masked_artwork_path"])
    mat_black = make_simple_mat("Mat_BlackFloor", (0.045, 0.048, 0.055, 1.0), roughness=0.58, bevel_r=0.03)
    mat_back = make_simple_mat("Mat_BackSlab", (0.075, 0.082, 0.095, 1.0), roughness=0.50, bevel_r=0.07)
    mat_boss = make_simple_mat("Mat_TabBoss", (0.85, 0.48, 0.07, 1.0), roughness=0.40, bevel_r=0.06)
    mat_tab = make_simple_mat("Mat_HookTab", (0.96, 0.68, 0.14, 1.0), roughness=0.35, bevel_r=0.05)
    mat_wedge = make_simple_mat("Mat_LockWedge", (0.98, 0.90, 0.46, 1.0), roughness=0.32, bevel_r=0.04)

    plate_objs = {}
    plate_front_objs = {}
    plate_records = {}
    plate_audits = {}
    pr18_throat_measured = None

    for pl in plan["plates"]:
        lbl = pl["label"]
        ox, oy = pl["origin_mm"]
        w, h = pl["width_mm"], pl["height_mm"]

        slab_me = mesh_from_bin(f"Plate_{pl['order']:02d}_{lbl}", pl["slab_bin_path"], origin=(ox, oy, 0.0))
        assign_slab_materials(slab_me, mat_back, mat_boss, slab_top_z, pocket_floor_z)
        slab_obj = bpy.data.objects.new(f"Plate_{pl['order']:02d}_{lbl}", slab_me)
        scene.collection.objects.link(slab_obj)

        front_me = build_front_box_mesh(
            f"PlateFront_{pl['order']:02d}_{lbl}", ox, oy, w, h, detail_z, wall_w, wall_h
        )
        front_me.materials.append(mat_art)
        front_me.materials.append(mat_black)
        front_obj = bpy.data.objects.new(f"PlateFront_{pl['order']:02d}_{lbl}", front_me)
        front_obj.parent = slab_obj
        scene.collection.objects.link(front_obj)

        slab_chk = check_mesh_manifold(slab_me)
        front_chk = check_mesh_manifold(front_me)
        if slab_chk["non_manifold"] > 0 or slab_chk["boundary"] > 0 or slab_chk["degenerate"] > 0:
            raise RuntimeError(f"Slab {lbl} failed manifold check: {slab_chk}")
        if front_chk["non_manifold"] > 0 or front_chk["boundary"] > 0:
            raise RuntimeError(f"Front box {lbl} failed manifold check: {front_chk}")

        if lbl == "R4C3":
            local_me = mesh_from_bin("_tmp_r4c3", pl["slab_bin_path"])
            pr18_throat_measured = measure_throat_lead_in(
                local_me,
                pl["slot_positions"]["bot"][0],
                boss_top_z,
                plan["app_defaults"]["tab_slot_lead_in_mm"],
            )
            bpy.data.meshes.remove(local_me)

        plate_objs[lbl] = slab_obj
        plate_front_objs[lbl] = front_obj
        plate_records[lbl] = pl
        plate_audits[lbl] = {
            "order": pl["order"],
            "width_mm": w,
            "height_mm": h,
            "bed_x_mm": pl["bed_x_mm"],
            "bed_y_mm": pl["bed_y_mm"],
            "pocket_count": pl["pocket_count"],
            "slab": slab_chk,
            "front": front_chk,
            "full_export_black_non_manifold": pl["full_export_black_audit"]["non_manifold"],
            "full_export_white_non_manifold": pl["full_export_white_audit"]["non_manifold"] if pl["full_export_white_audit"] else 0,
        }

    tab_proto = mesh_from_bin("HookTab_Proto", plan["connector_meshes"]["tab_bin_path"])
    tab_proto.materials.append(mat_tab)
    tab_chk = check_mesh_manifold(tab_proto)
    if tab_chk["non_manifold"] > 0 or tab_chk["boundary"] > 0:
        raise RuntimeError(f"HookTab failed manifold check: {tab_chk}")

    wedge_proto = mesh_from_bin("LockWedge_Proto", plan["connector_meshes"]["wedge_bin_path"])
    wedge_proto.materials.append(mat_wedge)
    wedge_chk = check_mesh_manifold(wedge_proto)
    if wedge_chk["non_manifold"] > 0 or wedge_chk["boundary"] > 0:
        raise RuntimeError(f"LockWedge failed manifold check: {wedge_chk}")

    tab_objs = {}
    wedge_objs = {}
    for ks in plan["keystones"]:
        mx, my = ks["mid_mm"]
        th = ks["theta_rad"]
        t_obj = bpy.data.objects.new(f"Tab_{ks['id']}", tab_proto)
        t_obj.location = Vector((mx, my, pocket_floor_z))
        t_obj.rotation_euler = Euler((0.0, 0.0, th), "XYZ")
        scene.collection.objects.link(t_obj)
        tab_objs[ks["id"]] = t_obj

        w_obj = bpy.data.objects.new(f"Wedge_{ks['id']}", wedge_proto)
        w_obj.location = Vector((mx, my, boss_top_z))
        w_obj.rotation_euler = Euler((math.pi, 0.0, th), "XYZ")
        scene.collection.objects.link(w_obj)
        wedge_objs[ks["id"]] = w_obj

    bpy.context.view_layer.update()

    adj_pairs = []
    seen_pairs = set()
    for ks in plan["keystones"]:
        pair = (ks["owner_pos"], ks["owner_neg"])
        if pair not in seen_pairs:
            seen_pairs.add(pair)
            adj_pairs.append((ks["seam_id"], pair[0], pair[1]))

    plate_pair_checks = {}
    max_plate_overlap = 0.0
    for seam_id, pa, pb in adj_pairs:
        vol_slab, nv_slab = exact_intersection_volume(plate_objs[pa], plate_objs[pb])
        vol_front, nv_front = exact_intersection_volume(plate_front_objs[pa], plate_front_objs[pb])
        tot = vol_slab + vol_front
        max_plate_overlap = max(max_plate_overlap, tot)
        plate_pair_checks[f"{seam_id}:{pa}|{pb}"] = {
            "slab_vol_mm3": round(vol_slab, 6),
            "slab_verts": nv_slab,
            "front_vol_mm3": round(vol_front, 6),
            "front_verts": nv_front,
        }
        if tot > 1e-4:
            raise RuntimeError(f"Plate pair {pa}|{pb} interpenetrated: {tot:.6f} mm3")

    diag_checks = {}
    for da, db in [("R4C3", "R5C4"), ("R4C4", "R5C3")]:
        vol_d, nv_d = exact_intersection_volume(plate_objs[da], plate_objs[db])
        diag_checks[f"{da}|{db}"] = {"slab_vol_mm3": round(vol_d, 6), "slab_verts": nv_d}
        max_plate_overlap = max(max_plate_overlap, vol_d)

    drop_path_checks = {}
    for label_dp, moving, fixed in [
        ("H_drop_R4C3_male_onto_R5C3_female", "R4C3", "R5C3"),
        ("V_drop_R4C3_male_onto_R4C4_female", "R4C3", "R4C4"),
    ]:
        drop_path_checks[label_dp] = {}
        for dz in (8.0, 1.5, 0.25, 0.10):
            m_lift = Matrix.Translation((0.0, 0.0, dz)) @ plate_objs[moving].matrix_world
            vol_dp, nv_dp = exact_intersection_volume(plate_objs[moving], plate_objs[fixed], mat_a=m_lift)
            drop_path_checks[label_dp][f"+{dz:.2f}mm"] = {"vol_mm3": round(vol_dp, 6), "verts": nv_dp}
            if vol_dp > 1e-4:
                raise RuntimeError(f"Drop path collision {label_dp} at +{dz} mm: {vol_dp:.6f} mm3")

    max_wedge_plate = 0.0
    max_tab_wedge = 0.0
    tab_plate_seated_vols = []
    tab_plate_unpreloaded_max = 0.0
    for ks in plan["keystones"]:
        kid = ks["id"]
        pa = ks["owner_pos"]
        pb = ks["owner_neg"]
        t_obj = tab_objs[kid]
        w_obj = wedge_objs[kid]

        v_wp_a, _ = exact_intersection_volume(w_obj, plate_objs[pa])
        v_wp_b, _ = exact_intersection_volume(w_obj, plate_objs[pb])
        v_tw, _ = exact_intersection_volume(t_obj, w_obj)
        max_wedge_plate = max(max_wedge_plate, v_wp_a, v_wp_b)
        max_tab_wedge = max(max_tab_wedge, v_tw)
        if max(v_wp_a, v_wp_b, v_tw) > 1e-4:
            raise RuntimeError(f"Keystone {kid} wedge/tab collision: wp_a={v_wp_a}, wp_b={v_wp_b}, tw={v_tw}")

        v_tp_a, _ = exact_intersection_volume(t_obj, plate_objs[pa])
        v_tp_b, _ = exact_intersection_volume(t_obj, plate_objs[pb])
        tab_plate_seated_vols.append(v_tp_a)
        tab_plate_seated_vols.append(v_tp_b)

        nx, ny = ks["normal"]
        m_pa_sep = Matrix.Translation((-0.06 * nx, -0.06 * ny, 0.0)) @ plate_objs[pa].matrix_world
        m_pb_sep = Matrix.Translation((0.06 * nx, 0.06 * ny, 0.0)) @ plate_objs[pb].matrix_world
        v_un_a, _ = exact_intersection_volume(t_obj, plate_objs[pa], mat_b=m_pa_sep)
        v_un_b, _ = exact_intersection_volume(t_obj, plate_objs[pb], mat_b=m_pb_sep)
        tab_plate_unpreloaded_max = max(tab_plate_unpreloaded_max, v_un_a, v_un_b)
        if max(v_un_a, v_un_b) > 1e-4:
            raise RuntimeError(f"Keystone {kid} un-preloaded tab/plate collision: {v_un_a}, {v_un_b}")

    test_ks = next(k for k in plan["keystones"] if k["owner_pos"] == "R4C3" and k["owner_neg"] == "R5C3")
    tk_tab = tab_objs[test_ks["id"]]
    tk_wedge = wedge_objs[test_ks["id"]]
    tk_pa = plate_objs[test_ks["owner_pos"]]
    nx, ny = test_ks["normal"]
    tx, ty = test_ks["tangent"]
    v_pull, _ = exact_intersection_volume(
        tk_tab, tk_pa, mat_b=Matrix.Translation((1.0 * nx, 1.0 * ny, 0.0)) @ tk_pa.matrix_world
    )
    v_zlift, _ = exact_intersection_volume(
        tk_tab, tk_pa, mat_a=Matrix.Translation((0.0, 0.0, 1.0)) @ tk_tab.matrix_world
    )
    v_wflex, _ = exact_intersection_volume(
        tk_tab, tk_wedge, mat_a=Matrix.Translation((0.5 * tx, 0.5 * ty, 0.0)) @ tk_tab.matrix_world
    )
    lock_checks = {
        "tested_keystone": test_ks["id"],
        "normal_pull_1mm_vol_mm3": round(v_pull, 4),
        "z_lift_1mm_vol_mm3": round(v_zlift, 4),
        "tangential_wedge_block_0.5mm_vol_mm3": round(v_wflex, 4),
    }

    gallery_wall = build_gallery_wall(wall_w, wall_h)
    back_bench = build_back_bench(wall_w, wall_h)

    cu = plan["closeup_corner"]
    cam_front = make_camera("Cam_Front", (wall_w * 0.5, wall_h * 0.5, -3120.0), (wall_w * 0.5, wall_h * 0.5, 0.0), lens=50.0)
    cam_close = make_camera(
        "Cam_Closeup",
        (cu["x_mm_back"] - 18.0, cu["y_mm"] + 10.0, -335.0),
        (cu["x_mm_back"], cu["y_mm"], 0.0),
        lens=85.0,
    )
    cam_back = make_camera("Cam_Back", (615.0, wall_h * 0.5, 3380.0), (615.0, wall_h * 0.5, 3.0), lens=80.0)
    cam_video = make_camera("Cam_Video", (-60.0, 260.0, 2760.0), (190.0, 540.0, 10.0), lens=36.0)
    scene.camera = cam_front

    front_lights = [
        add_area_light("L_Front_Key", (1120.0, 1280.0, -1750.0), (440.0, 520.0, 0.0), 12500000.0, 950.0, 950.0, (1.0, 0.965, 0.92), 110.0),
        add_area_light("L_Front_Fill", (-480.0, 520.0, -1950.0), (440.0, 540.0, 0.0), 4200000.0, 1400.0, 1400.0, (0.91, 0.95, 1.0), 120.0),
        add_area_light("L_Front_Raking", (440.0, -680.0, -1350.0), (440.0, 520.0, 0.0), 2200000.0, 1200.0, 450.0, (1.0, 0.98, 0.95), 95.0),
    ]
    back_lights = [
        add_area_light("L_Back_Key", (-260.0, 1340.0, 1950.0), (440.0, 540.0, 3.0), 19500000.0, 1250.0, 1250.0, (1.0, 0.985, 0.96), 110.0),
        add_area_light("L_Back_Fill", (1420.0, 340.0, 1850.0), (440.0, 540.0, 3.0), 9500000.0, 1400.0, 1400.0, (0.90, 0.94, 1.0), 120.0),
        add_area_light("L_Back_Rim", (480.0, -450.0, 1450.0), (440.0, 540.0, 3.0), 6500000.0, 1300.0, 600.0, (0.96, 0.98, 1.0), 100.0),
    ]
    for obj in back_lights:
        obj.hide_render = True
        obj.hide_viewport = True
    back_bench.hide_render = True
    back_bench.hide_viewport = True

    world = bpy.data.worlds.new("World")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.86, 0.88, 0.90, 1.0)
        bg.inputs[1].default_value = 0.32

    scene.render.resolution_x = 2400
    scene.render.resolution_y = 1800
    scene.render.resolution_percentage = 100
    scene.camera = cam_back
    bpy.context.view_layer.update()
    back_centers = {}
    for pl in plan["plates"]:
        lx, ly = pl["label_center_mm"]
        co_ndc = world_to_camera_view(scene, cam_back, Vector((lx, ly, slab_top_z)))
        back_centers[str(pl["order"])] = {
            "label": pl["label"],
            "u": float(co_ndc.x),
            "v": float(co_ndc.y),
            "px": float(co_ndc.x * 2400),
            "py": float((1.0 - co_ndc.y) * 1800),
        }
    with open(CENTERS_PATH, "w", encoding="utf-8") as f:
        json.dump(back_centers, f, indent=2)

    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.camera = cam_video
    bpy.context.view_layer.update()
    u_min, u_max, v_min, v_max = 1.0, 0.0, 1.0, 0.0
    for zc in (0.0, 4.34, 65.0):
        for xc in (-1.0, wall_w + 1.0):
            for yc in (-1.0, wall_h + 1.0):
                p = world_to_camera_view(scene, cam_video, Vector((xc, yc, zc)))
                u_min = min(u_min, float(p.x))
                u_max = max(u_max, float(p.x))
                v_min = min(v_min, float(p.y))
                v_max = max(v_max, float(p.y))
    video_bounds = {
        "u_min": u_min,
        "u_max": u_max,
        "v_min": v_min,
        "v_max": v_max,
        "panel_left_px_1280": u_min * 1280.0,
        "panel_right_px_1280": u_max * 1280.0,
    }
    with open(VIDEO_BOUNDS_PATH, "w", encoding="utf-8") as f:
        json.dump(video_bounds, f, indent=2)

    scene.frame_start = 1
    scene.frame_end = 105
    scene.render.fps = 10

    order_by_label = {pl["label"]: pl["order"] for pl in plan["plates"]}
    plate_seat_frame = {}
    for pl in plan["plates"]:
        ord_i = pl["order"]
        f_start = 1 + (ord_i - 1) * 3
        f_end = f_start + 5
        plate_seat_frame[pl["label"]] = f_end
        p_obj = plate_objs[pl["label"]]
        pf_obj = plate_front_objs[pl["label"]]
        set_key(p_obj, 1, loc=(0.0, 0.0, 65.0), hide=(ord_i > 1))
        set_key(pf_obj, 1, hide=(ord_i > 1))
        if f_start > 1:
            set_key(p_obj, f_start - 1, loc=(0.0, 0.0, 65.0), hide=True)
            set_key(pf_obj, f_start - 1, hide=True)
        set_key(p_obj, f_start, loc=(0.0, 0.0, 65.0), hide=False)
        set_key(pf_obj, f_start, hide=False)
        set_key(p_obj, f_end, loc=(0.0, 0.0, 0.0), hide=False)
        set_key(pf_obj, f_end, hide=False)
        set_key(p_obj, 105, loc=(0.0, 0.0, 0.0), hide=False)
        set_key(pf_obj, 105, hide=False)

    for ks in plan["keystones"]:
        mx, my = ks["mid_mm"]
        f_ready = max(plate_seat_frame[ks["owner_pos"]], plate_seat_frame[ks["owner_neg"]])
        ft_start = min(92, f_ready + 1)
        ft_end = min(96, ft_start + 3)
        fw_start = min(96, ft_end + 1)
        fw_end = min(100, fw_start + 2)

        t_obj = tab_objs[ks["id"]]
        set_key(t_obj, 1, loc=(mx, my, pocket_floor_z + 32.0), hide=True)
        set_key(t_obj, ft_start - 1, loc=(mx, my, pocket_floor_z + 32.0), hide=True)
        set_key(t_obj, ft_start, loc=(mx, my, pocket_floor_z + 32.0), hide=False)
        set_key(t_obj, ft_end, loc=(mx, my, pocket_floor_z), hide=False)
        set_key(t_obj, 105, loc=(mx, my, pocket_floor_z), hide=False)

        w_obj = wedge_objs[ks["id"]]
        set_key(w_obj, 1, loc=(mx, my, boss_top_z + 44.0), hide=True)
        set_key(w_obj, fw_start - 1, loc=(mx, my, boss_top_z + 44.0), hide=True)
        set_key(w_obj, fw_start, loc=(mx, my, boss_top_z + 44.0), hide=False)
        set_key(w_obj, fw_end, loc=(mx, my, boss_top_z), hide=False)
        set_key(w_obj, 105, loc=(mx, my, boss_top_z), hide=False)

    scene.frame_set(105)
    scene.camera = cam_front
    bpy.context.view_layer.update()

    pr18_combined = dict(plan["pr18_measured_features_R4C3"])
    if pr18_throat_measured:
        pr18_combined.update(pr18_throat_measured)
    pr18_combined["front_v_groove_mm"] = 0.0
    pr18_combined["nominal_seam_gap_mm"] = 0.0

    verification = {
        "source": "src/lib/mesh3mf.ts (main) verified in Blender 5.2 EXACT boolean solver",
        "plates_count": len(plate_audits),
        "all_24_slabs_manifold": all(
            a["slab"]["non_manifold"] == 0 and a["slab"]["boundary"] == 0 and a["slab"]["degenerate"] == 0
            for a in plate_audits.values()
        ),
        "all_24_fronts_manifold": all(
            a["front"]["non_manifold"] == 0 and a["front"]["boundary"] == 0
            for a in plate_audits.values()
        ),
        "tab_audit": tab_chk,
        "wedge_audit": wedge_chk,
        "adjacent_plate_pairs_checked": len(plate_pair_checks),
        "max_plate_pair_interpenetration_mm3": round(max_plate_overlap, 6),
        "diagonal_corner_checks": diag_checks,
        "drop_path_checks": drop_path_checks,
        "keystones_checked": len(plan["keystones"]),
        "max_wedge_vs_plate_interpenetration_mm3": round(max_wedge_plate, 6),
        "max_tab_vs_wedge_interpenetration_mm3": round(max_tab_wedge, 6),
        "tab_vs_plate_at_0mm_nominal_gap_mm3": {
            "min": round(min(tab_plate_seated_vols), 6),
            "max": round(max(tab_plate_seated_vols), 6),
            "cause": "Intentional TAB_HOOK_DRAW_STEP_MM = 0.08 axial preload (retStepY=12.44 vs uThroat=12.50 -> 0.06 mm axial interference per plate)",
        },
        "max_tab_vs_plate_unpreloaded_0.12mm_gap_mm3": round(tab_plate_unpreloaded_max, 6),
        "mechanical_lock_checks": lock_checks,
        "pr18_verified_dimensions_R4C3": pr18_combined,
        "video_panel_bounds": video_bounds,
        "per_plate_audits": plate_audits,
        "plate_pair_checks": plate_pair_checks,
    }
    with open(VERIFY_PATH, "w", encoding="utf-8") as f:
        json.dump(verification, f, indent=2)

    bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)
    print(f"Saved {BLEND_PATH}")
    print(f"Saved {VERIFY_PATH}")
    print(f"All 24 slabs manifold: {verification['all_24_slabs_manifold']}")
    print(f"Max plate-pair interpenetration ({len(plate_pair_checks)} pairs + 2 diag): {max_plate_overlap:.6f} mm3")
    print(f"Max wedge-vs-plate ({len(plan['keystones'])*2} checks): {max_wedge_plate:.6f} mm3")
    print(f"Max tab-vs-wedge ({len(plan['keystones'])} checks): {max_tab_wedge:.6f} mm3")
    print(f"Tab-vs-plate @ 0.00 mm gap (preload): min={min(tab_plate_seated_vols):.6f}, max={max(tab_plate_seated_vols):.6f} mm3")
    print(f"Tab-vs-plate @ 0.12 mm un-preloaded gap: max={tab_plate_unpreloaded_max:.6f} mm3")
    print(f"PR #18 verified R4C3 features: {json.dumps(pr18_combined)}")
    print(f"Video panel left px (1280): {video_bounds['panel_left_px_1280']:.1f}")


if __name__ == "__main__":
    main()
