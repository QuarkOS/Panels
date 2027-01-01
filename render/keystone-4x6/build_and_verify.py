import json
import math
import os
import bpy
import bmesh
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector, Matrix

OUT_DIR = os.path.dirname(os.path.abspath(__file__))
TMP_DIR = "/tmp/panels_keystone_tmp"
PLAN_PATH = os.path.join(OUT_DIR, "layout_plan.json")
VERIFY_PATH = os.path.join(TMP_DIR, "verification.json")
CENTERS_PATH = os.path.join(TMP_DIR, "back_plate_centers.json")
VIDEO_BOUNDS_PATH = os.path.join(TMP_DIR, "video_panel_bounds.json")
BLEND_PATH = os.path.join(OUT_DIR, "panels_4x6.blend")

STL_TAB_HOOK = os.path.join(TMP_DIR, "exports", "connector-tab-hook.stl")
STL_TAB_WEDGE = os.path.join(TMP_DIR, "exports", "connector-tab-hook-wedge.stl")

Z_ART_TOP = 0.74
Z_FLOOR_TOP = 1.34
Z_SLAB_TOP = 1.94
Z_TAB_BOSS_TOP = 4.34
Z_EF_TOP = 0.20
SEAM_HALF_GAP = 0.05
EF_CHAMFER = 0.15
SHIPLAP_RUN = 0.40
SHIPLAP_Z0 = 1.54
SHIPLAP_FEM_RECESS = 0.65
SHIPLAP_CORNER_CLR_FEM = 0.75
SHIPLAP_CORNER_CLR_MALE = 1.25
SLIDE_OVERLAP_Z = 0.04

C_FIT = 0.18
TAB_HALF_BOSS_W = 4.20 + C_FIT + 0.10 + 2.00
TAB_BOSS_DEPTH = 20.50
TAB_THROAT_HALF_W = 3.00 + C_FIT
TAB_RECESS_HALF_W = 4.20 + C_FIT + 0.10
TAB_THROAT_U = 12.42
TAB_SLOT_END_U = 18.50
TAB_CAVITY_H = 2.00

TOTAL_FRAMES = 210
FPS = 20


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_collection(name, parent=None):
    col = bpy.data.collections.new(name)
    if parent is None:
        bpy.context.scene.collection.children.link(col)
    else:
        parent.children.link(col)
    return col


def make_box_mesh(name, x0, x1, y0, y1, z0, z1):
    bm = bmesh.new()
    v0 = bm.verts.new((x0, y0, z0))
    v1 = bm.verts.new((x1, y0, z0))
    v2 = bm.verts.new((x1, y1, z0))
    v3 = bm.verts.new((x0, y1, z0))
    v4 = bm.verts.new((x0, y0, z1))
    v5 = bm.verts.new((x1, y0, z1))
    v6 = bm.verts.new((x1, y1, z1))
    v7 = bm.verts.new((x0, y1, z1))
    bm.faces.new((v0, v3, v2, v1))
    bm.faces.new((v4, v5, v6, v7))
    bm.faces.new((v0, v1, v5, v4))
    bm.faces.new((v1, v2, v6, v5))
    bm.faces.new((v2, v3, v7, v6))
    bm.faces.new((v3, v0, v4, v7))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    return mesh


def make_box_obj(name, x0, x1, y0, y1, z0, z1, col):
    mesh = make_box_mesh(name, x0, x1, y0, y1, z0, z1)
    obj = bpy.data.objects.new(name, mesh)
    col.objects.link(obj)
    return obj


def make_local_box_obj(name, mid, tang, norm, t0, t1, u0, u1, z0, z1, col):
    mx, my = mid
    tx, ty = tang
    nx, ny = norm

    def pt(t, u, z):
        return (mx + t * tx + u * nx, my + t * ty + u * ny, z)

    bm = bmesh.new()
    v0 = bm.verts.new(pt(t0, u0, z0))
    v1 = bm.verts.new(pt(t1, u0, z0))
    v2 = bm.verts.new(pt(t1, u1, z0))
    v3 = bm.verts.new(pt(t0, u1, z0))
    v4 = bm.verts.new(pt(t0, u0, z1))
    v5 = bm.verts.new(pt(t1, u0, z1))
    v6 = bm.verts.new(pt(t1, u1, z1))
    v7 = bm.verts.new(pt(t0, u1, z1))
    bm.faces.new((v0, v3, v2, v1))
    bm.faces.new((v4, v5, v6, v7))
    bm.faces.new((v0, v1, v5, v4))
    bm.faces.new((v1, v2, v6, v5))
    bm.faces.new((v2, v3, v7, v6))
    bm.faces.new((v3, v0, v4, v7))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    col.objects.link(obj)
    return obj


def boolean_apply(target, tool, operation):
    mod = target.modifiers.new("BoolOp", "BOOLEAN")
    mod.operation = operation
    mod.solver = "MANIFOLD"
    mod.object = tool
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_obj = target.evaluated_get(depsgraph)
    new_mesh = bpy.data.meshes.new_from_object(eval_obj)
    old_mesh = target.data
    target.modifiers.remove(mod)
    target.data = new_mesh
    bpy.data.meshes.remove(old_mesh, do_unlink=True)
    bpy.data.objects.remove(tool, do_unlink=True)


def boolean_apply_collection(target, cut_col, operation):
    mod = target.modifiers.new("BoolCol", "BOOLEAN")
    mod.operation = operation
    mod.operand_type = "COLLECTION"
    mod.solver = "MANIFOLD"
    mod.collection = cut_col
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_obj = target.evaluated_get(depsgraph)
    new_mesh = bpy.data.meshes.new_from_object(eval_obj)
    old_mesh = target.data
    target.modifiers.remove(mod)
    target.data = new_mesh
    bpy.data.meshes.remove(old_mesh, do_unlink=True)
    for o in list(cut_col.objects):
        me = o.data
        bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.meshes.remove(me, do_unlink=True)
    bpy.data.collections.remove(cut_col)


def strip_degenerate_shells(mesh):
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.faces.ensure_lookup_table()
    seen = set()
    keep_faces = []
    for f in bm.faces:
        if f in seen:
            continue
        stack = [f]
        seen.add(f)
        comp = []
        while stack:
            cf = stack.pop()
            comp.append(cf)
            for e in cf.edges:
                for nf in e.link_faces:
                    if nf not in seen:
                        seen.add(nf)
                        stack.append(nf)
        if len(comp) < 4:
            continue
        zs = [v.co.z for fa in comp for v in fa.verts]
        if max(zs) - min(zs) < 1e-3:
            continue
        sbm = bmesh.new()
        vmap = {}
        dup_found = False
        for fa in comp:
            vs = []
            for v in fa.verts:
                if v not in vmap:
                    vmap[v] = sbm.verts.new(v.co)
                vs.append(vmap[v])
            try:
                sbm.faces.new(vs)
            except ValueError:
                dup_found = True
                break
        vol = abs(sbm.calc_volume(signed=True)) if not dup_found else 0.0
        sbm.free()
        if not dup_found and vol >= 1e-3:
            keep_faces.extend(comp)
    keep_set = set(keep_faces)
    drop_faces = [f for f in bm.faces if f not in keep_set]
    if drop_faces:
        bmesh.ops.delete(bm, geom=drop_faces, context="FACES")
        loose_edges = [e for e in bm.edges if not e.link_faces]
        if loose_edges:
            bmesh.ops.delete(bm, geom=loose_edges, context="EDGES")
        loose_verts = [v for v in bm.verts if not v.link_faces]
        if loose_verts:
            bmesh.ops.delete(bm, geom=loose_verts, context="VERTS")
        bm.to_mesh(mesh)
        mesh.update()
    bm.free()


def check_manifold_and_volume(mesh):
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.edges.ensure_lookup_table()
    nm = sum(1 for e in bm.edges if not e.is_manifold)
    vol = bm.calc_volume(signed=True)
    if vol < 0.0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
        bm.to_mesh(mesh)
        mesh.update()
        vol = -vol
    bm.free()
    return nm, vol


def build_tab_boss_mesh(name, sign_y, tmp_col, mat):
    z_bot = Z_FLOOR_TOP - SLIDE_OVERLAP_Z
    u0 = SEAM_HALF_GAP
    u1 = TAB_BOSS_DEPTH
    if sign_y > 0:
        y0, y1 = u0, u1
        yt0, yt1 = 0.0, TAB_SLOT_END_U
        yr0, yr1 = TAB_THROAT_U, TAB_SLOT_END_U
    else:
        y0, y1 = -u1, -u0
        yt0, yt1 = -TAB_SLOT_END_U, 0.0
        yr0, yr1 = -TAB_SLOT_END_U, -TAB_THROAT_U
    boss = make_box_obj(name + "_b", -TAB_HALF_BOSS_W, TAB_HALF_BOSS_W, y0, y1, z_bot, Z_TAB_BOSS_TOP, tmp_col)
    throat = make_box_obj(name + "_t", -TAB_THROAT_HALF_W, TAB_THROAT_HALF_W, yt0, yt1, z_bot - 0.10, Z_TAB_BOSS_TOP + 0.10, tmp_col)
    recess = make_box_obj(name + "_r", -TAB_RECESS_HALF_W, TAB_RECESS_HALF_W, yr0, yr1, z_bot - 0.10, Z_FLOOR_TOP + TAB_CAVITY_H, tmp_col)
    boolean_apply(boss, throat, "DIFFERENCE")
    boolean_apply(boss, recess, "DIFFERENCE")
    mesh = boss.data
    mesh.name = name
    bpy.data.objects.remove(boss, do_unlink=True)
    nm, vol = check_manifold_and_volume(mesh)
    if nm != 0 or vol <= 0.0:
        raise RuntimeError(f"{name} invalid nm={nm} vol={vol}")
    mesh.materials.clear()
    mesh.materials.append(mat)
    return mesh, nm, vol


def import_stl_mesh(stl_path, name, mat, tmp_col):
    before = set(bpy.data.objects)
    bpy.ops.wm.stl_import(filepath=stl_path)
    after = set(bpy.data.objects)
    new_objs = list(after - before)
    if len(new_objs) != 1:
        raise RuntimeError(f"Expected 1 object importing {stl_path}, got {len(new_objs)}")
    obj = new_objs[0]
    mesh = obj.data
    mesh.name = name
    bpy.data.objects.remove(obj, do_unlink=True)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    nm, vol = check_manifold_and_volume(mesh)
    if nm != 0 or vol <= 0.0:
        raise RuntimeError(f"{name} invalid nm={nm} vol={vol}")
    mesh.materials.clear()
    mesh.materials.append(mat)
    return mesh, nm, vol


def vec2_norm(v):
    l = math.hypot(v[0], v[1])
    if l < 1e-12:
        return (0.0, 0.0)
    return (v[0] / l, v[1] / l)


def intersect_lines_2d(p1, n1, d1, p2, n2, d2):
    a1x, a1y = p1[0] + d1 * n1[0], p1[1] + d1 * n1[1]
    a2x, a2y = p2[0] + d2 * n2[0], p2[1] + d2 * n2[1]
    det = n1[0] * n2[1] - n1[1] * n2[0]
    if abs(det) < 1e-4:
        dm = 0.5 * (d1 + d2)
        return (p2[0] + dm * n2[0], p2[1] + dm * n2[1])
    rhs1 = a1x * n1[0] + a1y * n1[1]
    rhs2 = a2x * n2[0] + a2y * n2[1]
    x = (rhs1 * n2[1] - rhs2 * n1[1]) / det
    y = (n1[0] * rhs2 - n2[0] * rhs1) / det
    dx, dy = x - p2[0], y - p2[1]
    dist = math.hypot(dx, dy)
    cap = 3.0 * max(abs(d1), abs(d2), 0.05)
    if dist > cap:
        sc = cap / dist
        return (p2[0] + dx * sc, p2[1] + dy * sc)
    return (x, y)


def build_offset_ring(edges, inset_interior):
    segs = []
    for ed in edges:
        pts = ed["pts_mm"]
        d = inset_interior if ed["is_interior"] else 0.0
        for i in range(len(pts) - 1):
            a = (float(pts[i][0]), float(pts[i][1]))
            b = (float(pts[i + 1][0]), float(pts[i + 1][1]))
            dx, dy = b[0] - a[0], b[1] - a[1]
            if math.hypot(dx, dy) < 1e-5:
                continue
            tx, ty = vec2_norm((dx, dy))
            n_in = (-ty, tx)
            segs.append((a, b, n_in, d))
    n = len(segs)
    ring = []
    for i in range(n):
        _, _, n_prev, d_prev = segs[(i - 1) % n]
        a_cur, _, n_cur, d_cur = segs[i]
        ring.append(intersect_lines_2d(a_cur, n_prev, d_prev, a_cur, n_cur, d_cur))
    return ring


def subtract_intervals(base_start, base_end, exclusions):
    segs = [(base_start, base_end)]
    for ex0, ex1 in sorted(exclusions):
        nxt = []
        for s0, s1 in segs:
            if ex1 <= s0 + 1e-6 or ex0 >= s1 - 1e-6:
                nxt.append((s0, s1))
            else:
                if s0 < ex0 - 1e-6:
                    nxt.append((s0, ex0))
                if ex1 < s1 - 1e-6:
                    nxt.append((ex1, s1))
        segs = nxt
    return [(a, b) for (a, b) in segs if b - a > 1.5]


def slice_chain_by_arclen(pts, s0, s1):
    arc = [0.0]
    for i in range(len(pts) - 1):
        arc.append(arc[-1] + math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]))
    s0 = max(0.0, s0)
    s1 = min(arc[-1], s1)
    if s1 - s0 < 1e-4:
        return []

    def interp(sv):
        for i in range(len(pts) - 1):
            if arc[i + 1] >= sv - 1e-9:
                dl = arc[i + 1] - arc[i]
                t = 0.0 if dl < 1e-12 else max(0.0, min(1.0, (sv - arc[i]) / dl))
                return (pts[i][0] + t * (pts[i + 1][0] - pts[i][0]), pts[i][1] + t * (pts[i + 1][1] - pts[i][1]))
        return (pts[-1][0], pts[-1][1])

    out = [interp(s0)]
    for i in range(1, len(pts) - 1):
        if s0 + 1e-5 < arc[i] < s1 - 1e-5:
            p = (float(pts[i][0]), float(pts[i][1]))
            if math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) > 1e-5:
                out.append(p)
    pend = interp(s1)
    if math.hypot(pend[0] - out[-1][0], pend[1] - out[-1][1]) > 1e-5:
        out.append(pend)
    return out if len(out) >= 2 else []


def make_swept_profile_obj(name, chain_pts, profile_uz, inset_base, tmp_col, mat_idx=0):
    m = len(chain_pts)
    k_cnt = len(profile_uz)
    seg_nout = []
    for i in range(m - 1):
        dx = chain_pts[i + 1][0] - chain_pts[i][0]
        dy = chain_pts[i + 1][1] - chain_pts[i][1]
        tx, ty = vec2_norm((dx, dy))
        seg_nout.append((ty, -tx))

    def offset_pt(vi, u_from_main):
        d_out = u_from_main - inset_base
        if vi == 0:
            n = seg_nout[0]
            return (chain_pts[0][0] + d_out * n[0], chain_pts[0][1] + d_out * n[1])
        if vi == m - 1:
            n = seg_nout[-1]
            return (chain_pts[-1][0] + d_out * n[0], chain_pts[-1][1] + d_out * n[1])
        n1 = seg_nout[vi - 1]
        n2 = seg_nout[vi]
        p = chain_pts[vi]
        return intersect_lines_2d(p, n1, d_out, p, n2, d_out)

    bm = bmesh.new()
    rings = []
    for vi in range(m):
        ring_v = []
        for u_val, z_val in profile_uz:
            px, py = offset_pt(vi, u_val)
            ring_v.append(bm.verts.new((px, py, z_val)))
        rings.append(ring_v)

    for vi in range(m - 1):
        r0 = rings[vi]
        r1 = rings[vi + 1]
        for ki in range(k_cnt):
            kj = (ki + 1) % k_cnt
            f = bm.faces.new((r0[ki], r1[ki], r1[kj], r0[kj]))
            f.material_index = mat_idx

    f_s = bm.faces.new(list(reversed(rings[0])))
    f_s.material_index = mat_idx
    f_e = bm.faces.new(rings[-1])
    f_e.material_index = mat_idx
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bm.calc_volume(signed=True) < 0.0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    tmp_col.objects.link(obj)
    return obj


def cross2(a, b, c):
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def pt_in_tri(p, a, b, c):
    c1 = cross2(a, b, p)
    c2 = cross2(b, c, p)
    c3 = cross2(c, a, p)
    return c1 >= -1e-9 and c2 >= -1e-9 and c3 >= -1e-9


def triangulate_ccw_ring(ring):
    idx = list(range(len(ring)))
    tris = []
    while len(idx) > 3:
        m = len(idx)
        best_k = -1
        best_score = -1.0
        for k in range(m):
            ia = idx[(k - 1) % m]
            ib = idx[k]
            ic = idx[(k + 1) % m]
            a, b, c = ring[ia], ring[ib], ring[ic]
            area2 = cross2(a, b, c)
            if area2 <= 1e-9:
                continue
            blocked = False
            for j in range(m):
                ij = idx[j]
                if ij == ia or ij == ib or ij == ic:
                    continue
                if pt_in_tri(ring[ij], a, b, c):
                    blocked = True
                    break
            if blocked:
                continue
            d1 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2
            d2 = (c[0] - b[0]) ** 2 + (c[1] - b[1]) ** 2
            d3 = (a[0] - c[0]) ** 2 + (a[1] - c[1]) ** 2
            score = area2 / (d1 + d2 + d3 + 1e-12)
            if score > best_score:
                best_score = score
                best_k = k
        if best_k < 0:
            for k in range(m):
                ia = idx[(k - 1) % m]
                ib = idx[k]
                ic = idx[(k + 1) % m]
                if abs(cross2(ring[ia], ring[ib], ring[ic])) <= 1e-9:
                    best_k = k
                    break
            if best_k < 0:
                raise RuntimeError("Ear clipping failed")
        ia = idx[(best_k - 1) % m]
        ib = idx[best_k]
        ic = idx[(best_k + 1) % m]
        tris.append((ia, ib, ic))
        idx.pop(best_k)
    tris.append((idx[0], idx[1], idx[2]))
    return tris


def build_polygon_prism_obj(name, ring_xy, z0, z1, tmp_col, mat_idx=2):
    bm = bmesh.new()
    vb = [bm.verts.new((x, y, z0)) for (x, y) in ring_xy]
    vt = [bm.verts.new((x, y, z1)) for (x, y) in ring_xy]
    tris = triangulate_ccw_ring(ring_xy)
    for ia, ib, ic in tris:
        fb = bm.faces.new((vb[ia], vb[ic], vb[ib]))
        fb.material_index = mat_idx
        ft = bm.faces.new((vt[ia], vt[ib], vt[ic]))
        ft.material_index = mat_idx
    n = len(ring_xy)
    for i in range(n):
        j = (i + 1) % n
        f = bm.faces.new((vb[i], vb[j], vt[j], vt[i]))
        f.material_index = mat_idx
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    tmp_col.objects.link(obj)
    return obj


def append_mesh_into_bm(dst_bm, src_mesh, mat_idx=2):
    tbm = bmesh.new()
    tbm.from_mesh(src_mesh)
    vmap = {}
    for v in tbm.verts:
        vmap[v] = dst_bm.verts.new(v.co)
    for f in tbm.faces:
        nf = dst_bm.faces.new([vmap[v] for v in f.verts])
        nf.material_index = mat_idx
    tbm.free()


def build_plate_body_mesh(name, plate_info, plate_keystones, mat_art, mat_floor, mat_slab, wall_w, wall_h, tmp_col):
    edges = plate_info["edges"]
    ring_main = build_offset_ring(edges, SEAM_HALF_GAP)
    ring_ef = build_offset_ring(edges, SEAM_HALF_GAP + EF_CHAMFER)
    n = len(ring_main)

    bm = bmesh.new()
    v_z0 = [bm.verts.new((x, y, 0.0)) for (x, y) in ring_ef]
    v_z1 = [bm.verts.new((x, y, Z_EF_TOP)) for (x, y) in ring_main]
    v_z2 = [bm.verts.new((x, y, Z_ART_TOP)) for (x, y) in ring_main]
    v_z3 = [bm.verts.new((x, y, Z_FLOOR_TOP)) for (x, y) in ring_main]

    tris_ef = triangulate_ccw_ring(ring_ef)
    for ia, ib, ic in tris_ef:
        f_front = bm.faces.new((v_z0[ia], v_z0[ic], v_z0[ib]))
        f_front.material_index = 0
    for i in range(n):
        j = (i + 1) % n
        f_ef = bm.faces.new((v_z0[i], v_z0[j], v_z1[j], v_z1[i]))
        f_ef.material_index = 0
        f_a = bm.faces.new((v_z1[i], v_z1[j], v_z2[j], v_z2[i]))
        f_a.material_index = 1
        f_f = bm.faces.new((v_z2[i], v_z2[j], v_z3[j], v_z3[i]))
        f_f.material_index = 1
    tris_main = triangulate_ccw_ring(ring_main)
    for ia, ib, ic in tris_main:
        f_floor_top = bm.faces.new((v_z3[ia], v_z3[ib], v_z3[ic]))
        f_floor_top.material_index = 1
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    uv_layer = bm.loops.layers.uv.new("UVMap")
    for f in bm.faces:
        if f.material_index == 0:
            for loop in f.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (1.0 - (co.x / wall_w), co.y / wall_h)

    slab_obj = build_polygon_prism_obj(name + "_slab", ring_main, Z_FLOOR_TOP, Z_SLAB_TOP, tmp_col, mat_idx=2)
    cut_col = make_collection(name + "_cuts")

    for ks, sign_n in plate_keystones:
        mid = ks["mid_mm"]
        tang = ks["tangent"]
        norm = (sign_n * ks["normal"][0], sign_n * ks["normal"][1])
        tang_adj = (sign_n * tang[0], sign_n * tang[1])
        make_local_box_obj(
            name + "_kscut",
            mid,
            tang_adj,
            norm,
            -TAB_HALF_BOSS_W,
            TAB_HALF_BOSS_W,
            -0.50,
            TAB_BOSS_DEPTH,
            Z_FLOOR_TOP - 0.04,
            Z_SLAB_TOP + 0.12,
            cut_col,
        )

    fem_prof = [
        (0.35, Z_FLOOR_TOP - 0.04),
        (0.35, Z_SLAB_TOP + 0.11),
        (-SHIPLAP_FEM_RECESS - 0.11 * ((SHIPLAP_FEM_RECESS + 0.02) / 0.60), Z_SLAB_TOP + 0.11),
        (0.02 + 0.04 * ((SHIPLAP_FEM_RECESS + 0.02) / 0.60), Z_FLOOR_TOP - 0.04),
    ]
    male_prof = [
        (-0.04, SHIPLAP_Z0),
        (0.00, SHIPLAP_Z0),
        (SHIPLAP_RUN, Z_SLAB_TOP),
        (-0.04, Z_SLAB_TOP),
    ]

    male_objs = []
    for ed in edges:
        if not ed["is_interior"]:
            continue
        pts = ed["pts_mm"]
        L = ed["length_mm"]
        if ed["shiplap_polarity"] == "female":
            ex = []
            for ks_ref in ed["keystone_spans"]:
                sm = 0.5 * (ks_ref["s_start_mm"] + ks_ref["s_end_mm"])
                ex.append((sm - 6.85, sm + 6.85))
            spans = subtract_intervals(SHIPLAP_CORNER_CLR_FEM, L - SHIPLAP_CORNER_CLR_FEM, ex)
            for si, (sa, sb) in enumerate(spans):
                ch = slice_chain_by_arclen(pts, sa, sb)
                if not ch:
                    continue
                make_swept_profile_obj(f"{name}_fcut_{ed['side']}_{si}", ch, fem_prof, SEAM_HALF_GAP, cut_col, mat_idx=2)
        elif ed["shiplap_polarity"] == "male":
            ex = []
            for ks_ref in ed["keystone_spans"]:
                sm = 0.5 * (ks_ref["s_start_mm"] + ks_ref["s_end_mm"])
                ex.append((sm - 7.30, sm + 7.30))
            spans = subtract_intervals(SHIPLAP_CORNER_CLR_MALE, L - SHIPLAP_CORNER_CLR_MALE, ex)
            for si, (sa, sb) in enumerate(spans):
                ch = slice_chain_by_arclen(pts, sa, sb)
                if not ch:
                    continue
                mobj = make_swept_profile_obj(f"{name}_mship_{ed['side']}_{si}", ch, male_prof, SEAM_HALF_GAP, tmp_col, mat_idx=2)
                male_objs.append(mobj)

    if len(cut_col.objects) > 0:
        boolean_apply_collection(slab_obj, cut_col, "DIFFERENCE")
    else:
        bpy.data.collections.remove(cut_col)
    strip_degenerate_shells(slab_obj.data)

    slab_nm, slab_vol = check_manifold_and_volume(slab_obj.data)
    if slab_nm != 0 or slab_vol <= 0.0:
        raise RuntimeError(f"Slab {name} non-manifold nm={slab_nm} vol={slab_vol}")
    append_mesh_into_bm(bm, slab_obj.data, mat_idx=2)
    old_sm = slab_obj.data
    bpy.data.objects.remove(slab_obj, do_unlink=True)
    bpy.data.meshes.remove(old_sm, do_unlink=True)

    for mobj in male_objs:
        mnm, mvol = check_manifold_and_volume(mobj.data)
        if mnm != 0 or mvol <= 0.0:
            raise RuntimeError(f"Shiplap {mobj.name} non-manifold nm={mnm} vol={mvol}")
        append_mesh_into_bm(bm, mobj.data, mat_idx=2)
        om = mobj.data
        bpy.data.objects.remove(mobj, do_unlink=True)
        bpy.data.meshes.remove(om, do_unlink=True)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.clear()
    mesh.materials.append(mat_art)
    mesh.materials.append(mat_floor)
    mesh.materials.append(mat_slab)
    nm, vol = check_manifold_and_volume(mesh)
    if nm != 0 or vol <= 0.0:
        raise RuntimeError(f"Plate {name} invalid nm={nm} vol={vol}")
    return mesh, nm, vol


def make_simple_mat(name, color, roughness=0.38, metallic=0.0, specular=0.45, bevel_radius=0.08, bevel_samples=2):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (550, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (220, 0)
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = specular
    if bevel_radius > 0.0 and bevel_samples > 0:
        bevel = nt.nodes.new("ShaderNodeBevel")
        bevel.location = (-80, -180)
        bevel.samples = bevel_samples
        bevel.inputs["Radius"].default_value = bevel_radius
        nt.links.new(bevel.outputs["Normal"], bsdf.inputs["Normal"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def make_art_mat(image_path):
    mat = bpy.data.materials.new("Mat_Art")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (650, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (300, 0)
    bsdf.inputs["Roughness"].default_value = 0.44
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.34
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.location = (-120, 140)
    img = bpy.data.images.load(image_path, check_existing=True)
    img.colorspace_settings.name = "sRGB"
    tex.image = img
    tex.interpolation = "Linear"
    tex.extension = "EXTEND"
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    tex_coord.location = (-520, -220)
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.location = (-260, -220)
    noise.inputs["Scale"].default_value = 3.5
    noise.inputs["Detail"].default_value = 4.0
    noise.inputs["Roughness"].default_value = 0.55
    bump = nt.nodes.new("ShaderNodeBump")
    bump.location = (30, -220)
    bump.inputs["Strength"].default_value = 0.06
    bump.inputs["Distance"].default_value = 0.015
    nt.links.new(tex_coord.outputs["Object"], noise.inputs["Vector"])
    nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def make_wall_mat():
    mat = bpy.data.materials.new("Mat_Wall")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (580, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (240, 0)
    bsdf.inputs["Base Color"].default_value = (0.83, 0.805, 0.765, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.88
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.22
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    tex_coord.location = (-520, -180)
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.location = (-260, -180)
    noise.inputs["Scale"].default_value = 0.025
    noise.inputs["Detail"].default_value = 5.0
    noise.inputs["Roughness"].default_value = 0.65
    bump = nt.nodes.new("ShaderNodeBump")
    bump.location = (0, -180)
    bump.inputs["Strength"].default_value = 0.05
    bump.inputs["Distance"].default_value = 0.4
    nt.links.new(tex_coord.outputs["Object"], noise.inputs["Vector"])
    nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def extract_single_shells(plate_obj, tmp_col):
    parts = [plate_obj] + list(plate_obj.children)
    shells = []
    for p in parts:
        bm = bmesh.new()
        bm.from_mesh(p.data)
        mat = p.matrix_world.copy()
        for v in bm.verts:
            v.co = mat @ v.co
        bm.faces.ensure_lookup_table()
        seen = set()
        idx = 0
        for f in bm.faces:
            if f in seen:
                continue
            stack = [f]
            seen.add(f)
            comp = []
            while stack:
                cf = stack.pop()
                comp.append(cf)
                for e in cf.edges:
                    for nf in e.link_faces:
                        if nf not in seen:
                            seen.add(nf)
                            stack.append(nf)
            sbm = bmesh.new()
            vmap = {}
            for fa in comp:
                verts = []
                for v in fa.verts:
                    if v not in vmap:
                        vmap[v] = sbm.verts.new(v.co)
                    verts.append(vmap[v])
                sbm.faces.new(verts)
            bmesh.ops.recalc_face_normals(sbm, faces=sbm.faces)
            if sbm.calc_volume(signed=True) < 0.0:
                bmesh.ops.reverse_faces(sbm, faces=sbm.faces)
            xs = [v.co.x for v in sbm.verts]
            ys = [v.co.y for v in sbm.verts]
            zs = [v.co.z for v in sbm.verts]
            bbox = (min(xs), max(xs), min(ys), max(ys), min(zs), max(zs))
            me = bpy.data.meshes.new(f"Sh_{p.name}_{idx}")
            sbm.to_mesh(me)
            sbm.free()
            obj = bpy.data.objects.new(f"Sh_{p.name}_{idx}", me)
            tmp_col.objects.link(obj)
            shells.append((bbox, obj))
            idx += 1
        bm.free()
    return shells


def bboxes_overlap(ba, bb, off_a=(0.0, 0.0, 0.0), eps=1e-5):
    dx, dy, dz = off_a
    if ba[1] + dx <= bb[0] + eps or bb[1] <= ba[0] + dx + eps:
        return False
    if ba[3] + dy <= bb[2] + eps or bb[3] <= ba[2] + dy + eps:
        return False
    if ba[5] + dz <= bb[4] + eps or bb[5] <= ba[4] + dz + eps:
        return False
    return True


def intersect_volume_exact(obj_a, obj_b, offset_a=(0.0, 0.0, 0.0)):
    ca = obj_a.copy()
    ca.data = obj_a.data.copy()
    ca.location = obj_a.location + Vector(offset_a)
    cb = obj_b.copy()
    cb.data = obj_b.data.copy()
    bpy.context.scene.collection.objects.link(ca)
    bpy.context.scene.collection.objects.link(cb)
    bpy.context.view_layer.update()
    mod = ca.modifiers.new("ChkInt", "BOOLEAN")
    mod.operation = "INTERSECT"
    mod.solver = "EXACT"
    mod.object = cb
    deps = bpy.context.evaluated_depsgraph_get()
    eval_obj = ca.evaluated_get(deps)
    mesh = eval_obj.to_mesh()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    vol = abs(bm.calc_volume(signed=True)) if len(bm.faces) >= 4 else 0.0
    vcount = len(bm.verts)
    bm.free()
    eval_obj.to_mesh_clear()
    ca.modifiers.remove(mod)
    bpy.data.meshes.remove(ca.data, do_unlink=True)
    bpy.data.meshes.remove(cb.data, do_unlink=True)
    return vol, vcount


def intersect_shell_lists_exact(shells_a, shells_b, offset_a=(0.0, 0.0, 0.0)):
    total_vol = 0.0
    total_verts = 0
    for ba, oa in shells_a:
        for bb, ob in shells_b:
            if not bboxes_overlap(ba, bb, offset_a):
                continue
            v, vc = intersect_volume_exact(oa, ob, offset_a)
            total_vol += v
            total_verts += vc
    return total_vol, total_verts


def build_single_part_world_copy(obj, tmp_col):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    mat = obj.matrix_world.copy()
    for v in bm.verts:
        v.co = mat @ v.co
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bm.calc_volume(signed=True) < 0.0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    xs = [v.co.x for v in bm.verts]
    ys = [v.co.y for v in bm.verts]
    zs = [v.co.z for v in bm.verts]
    bbox = (min(xs), max(xs), min(ys), max(ys), min(zs), max(zs))
    me = bpy.data.meshes.new("Chk_" + obj.name)
    bm.to_mesh(me)
    bm.free()
    cp = bpy.data.objects.new("Chk_" + obj.name, me)
    tmp_col.objects.link(cp)
    return [(bbox, cp)]


def run_verification(plan, plate_objs, tab_bosses, hook_tabs, lock_wedges, template_stats, plate_stats):
    p_counts = plan["counts"]
    counts = {
        "plates": len(plate_objs),
        "vertical_seam_segments": p_counts["vertical_seam_segments"],
        "horizontal_seam_segments": p_counts["horizontal_seam_segments"],
        "keystones_vertical": p_counts["keystones_vertical"],
        "keystones_horizontal": p_counts["keystones_horizontal"],
        "tab_half_slot_bosses": len(tab_bosses),
        "hook_tabs": len(hook_tabs),
        "lock_wedges": len(lock_wedges),
    }
    assert counts["plates"] == 24, counts
    assert counts["vertical_seam_segments"] == 18, counts
    assert counts["horizontal_seam_segments"] == 20, counts
    assert counts["hook_tabs"] == p_counts["keystones_total"], counts
    assert counts["lock_wedges"] == p_counts["keystones_total"], counts
    assert counts["tab_half_slot_bosses"] == 2 * p_counts["keystones_total"], counts

    corner = plan["closeup_corner"]
    p_info = corner["plates"]
    by_label = {p_obj["label"]: p_obj for p_obj in plate_objs}
    tab_by_id = {o["ks_id"]: o for o in hook_tabs}
    wedge_by_id = {o["ks_id"]: o for o in lock_wedges}

    tmp_col = make_collection("TmpVerify")
    bpy.context.view_layer.update()

    lbl_bl = p_info["back_bottom_left"]["label"]
    lbl_br = p_info["back_bottom_right"]["label"]
    lbl_tl = p_info["back_top_left"]["label"]
    lbl_tr = p_info["back_top_right"]["label"]
    sh_map = {
        lbl_bl: extract_single_shells(by_label[lbl_bl], tmp_col),
        lbl_br: extract_single_shells(by_label[lbl_br], tmp_col),
        lbl_tl: extract_single_shells(by_label[lbl_tl], tmp_col),
        lbl_tr: extract_single_shells(by_label[lbl_tr], tmp_col),
    }
    pairs = [
        (lbl_bl, lbl_br),
        (lbl_bl, lbl_tl),
        (lbl_bl, lbl_tr),
        (lbl_br, lbl_tl),
        (lbl_br, lbl_tr),
        (lbl_tl, lbl_tr),
    ]

    checks = []
    all_ok = True

    def record(name, mode, vol, vc, offset=(0.0, 0.0, 0.0)):
        nonlocal all_ok
        passed = (vol < 1e-4) if mode == "clear" else (vol > 1e-3)
        if not passed:
            all_ok = False
        checks.append({
            "check": name,
            "mode": mode,
            "offset_mm": [round(float(x), 4) for x in offset],
            "volume_mm3": round(vol, 6),
            "verts": vc,
            "pass": passed,
        })
        print(f"{'PASS' if passed else 'FAIL'} {name:46s} mode={mode:7s} vol={vol:.6f} verts={vc}")

    for n1, n2 in pairs:
        v, vc = intersect_shell_lists_exact(sh_map[n1], sh_map[n2], (0.0, 0.0, 0.0))
        record(f"seated_{n1}_vs_{n2}", "clear", v, vc)

    for tag, off in [
        ("drop_z_8_00", (0.0, 0.0, 8.00)),
        ("drop_z_1_50", (0.0, 0.0, 1.50)),
        ("drop_z_0_25", (0.0, 0.0, 0.25)),
    ]:
        for nbr in (lbl_tr, lbl_bl, lbl_br):
            v, vc = intersect_shell_lists_exact(sh_map[lbl_tl], sh_map[nbr], off)
            record(f"path_{lbl_tl}_{tag}_vs_{nbr}", "clear", v, vc, off)

    h_ks = next(
        k for k in plan["keystones"]
        if k["seam_type"] == "horizontal" and {k["owner_pos"], k["owner_neg"]} == {lbl_tl, lbl_bl}
    )
    v_ks = next(
        k for k in plan["keystones"]
        if k["seam_type"] == "vertical" and {k["owner_pos"], k["owner_neg"]} == {lbl_tl, lbl_tr}
    )

    for tag, ks in (("horiz", h_ks), ("vert", v_ks)):
        tobj = tab_by_id[ks["id"]]
        wobj = wedge_by_id[ks["id"]]
        sh_tab = build_single_part_world_copy(tobj, tmp_col)
        sh_wedge = build_single_part_world_copy(wobj, tmp_col)
        pos_lbl = ks["owner_pos"]
        neg_lbl = ks["owner_neg"]
        nx, ny = ks["normal"]
        tx, ty = ks["tangent"]
        v_tw, vc_tw = intersect_shell_lists_exact(sh_tab, sh_wedge, (0.0, 0.0, 0.0))
        record(f"{tag}_tab_vs_wedge_seated", "clear", v_tw, vc_tw)
        for lbl in (pos_lbl, neg_lbl):
            vt, vct = intersect_shell_lists_exact(sh_tab, sh_map[lbl], (0.0, 0.0, 0.0))
            record(f"{tag}_tab_seated_vs_{lbl}", "clear", vt, vct)
            vw, vcw = intersect_shell_lists_exact(sh_wedge, sh_map[lbl], (0.0, 0.0, 0.0))
            record(f"{tag}_wedge_seated_vs_{lbl}", "clear", vw, vcw)
        v_pn, vc_pn = intersect_shell_lists_exact(sh_tab, sh_map[pos_lbl], (nx, ny, 0.0))
        record(f"{tag}_tab_pull_posN_vs_{pos_lbl}", "collide", v_pn, vc_pn, (nx, ny, 0.0))
        v_nn, vc_nn = intersect_shell_lists_exact(sh_tab, sh_map[neg_lbl], (-nx, -ny, 0.0))
        record(f"{tag}_tab_pull_negN_vs_{neg_lbl}", "collide", v_nn, vc_nn, (-nx, -ny, 0.0))
        v_lz, vc_lz = intersect_shell_lists_exact(sh_tab, sh_map[pos_lbl], (0.0, 0.0, 1.0))
        record(f"{tag}_tab_lift_posZ_vs_{pos_lbl}", "collide", v_lz, vc_lz, (0.0, 0.0, 1.0))
        v_wt, vc_wt = intersect_shell_lists_exact(sh_wedge, sh_tab, (0.5 * tx, 0.5 * ty, 0.0))
        record(f"{tag}_wedge_blocks_flex_0_5T", "collide", v_wt, vc_wt, (0.5 * tx, 0.5 * ty, 0.0))

    for o in list(tmp_col.objects):
        me = o.data
        bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.meshes.remove(me, do_unlink=True)
    bpy.data.collections.remove(tmp_col)

    report = {
        "counts": counts,
        "templates": template_stats,
        "all_plates_manifold": all(ps["non_manifold"] == 0 for ps in plate_stats),
        "plate_manifold_stats": plate_stats,
        "closeup_corner": corner,
        "representative_keystones": {"horizontal": h_ks["id"], "vertical": v_ks["id"]},
        "all_passed": all_ok,
        "checks": checks,
    }
    with open(VERIFY_PATH, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    if not all_ok:
        raise RuntimeError("Collision / fit verification failed; inspect verification.json")
    print(f"ALL {len(checks)} VERIFICATION CHECKS PASSED")


def add_area_light(name, location, target_pos, energy, size, size_y, color, col):
    ldata = bpy.data.lights.new(name=name, type="AREA")
    ldata.shape = "RECTANGLE"
    ldata.energy = energy
    ldata.size = size
    ldata.size_y = size_y
    ldata.color = color
    lobj = bpy.data.objects.new(name, ldata)
    lobj.location = Vector(location)
    direction = Vector(target_pos) - lobj.location
    lobj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    col.objects.link(lobj)
    return lobj


def make_aimed_camera_y_up(name, location, target_pos, lens, col, sensor_width=36.0):
    target = bpy.data.objects.new(name + "_Target", None)
    target.location = Vector(target_pos)
    col.objects.link(target)
    cdata = bpy.data.cameras.new(name)
    cdata.lens = lens
    cdata.sensor_width = sensor_width
    cdata.clip_start = 1.0
    cdata.clip_end = 20000.0
    cam = bpy.data.objects.new(name, cdata)
    cam.location = Vector(location)
    forward = (Vector(target_pos) - Vector(location)).normalized()
    world_up = Vector((0.0, 1.0, 0.0))
    right = forward.cross(world_up).normalized()
    up = right.cross(forward).normalized()
    cam.rotation_euler = Matrix((right, up, -forward)).transposed().to_euler()
    col.objects.link(cam)
    return cam, target


def make_aimed_camera(name, location, target_pos, lens, col, sensor_width=36.0):
    target = bpy.data.objects.new(name + "_Target", None)
    target.location = Vector(target_pos)
    col.objects.link(target)
    cdata = bpy.data.cameras.new(name)
    cdata.lens = lens
    cdata.sensor_width = sensor_width
    cdata.clip_start = 1.0
    cdata.clip_end = 20000.0
    cam = bpy.data.objects.new(name, cdata)
    cam.location = Vector(location)
    track = cam.constraints.new("TRACK_TO")
    track.target = target
    track.track_axis = "TRACK_NEGATIVE_Z"
    track.up_axis = "UP_Y"
    col.objects.link(cam)
    return cam, target


def iter_action_fcurves(action):
    if hasattr(action, "fcurves"):
        for fc in action.fcurves:
            yield fc
        return
    if hasattr(action, "layers"):
        for layer in action.layers:
            for strip in layer.strips:
                for cb in getattr(strip, "channelbags", ()):
                    for fc in cb.fcurves:
                        yield fc


def set_interp_mode(obj):
    if not obj.animation_data or not obj.animation_data.action:
        return
    for fc in iter_action_fcurves(obj.animation_data.action):
        is_hide = "hide_" in fc.data_path
        for kp in fc.keyframe_points:
            kp.interpolation = "CONSTANT" if is_hide else "BEZIER"
            if not is_hide:
                kp.handle_left_type = "AUTO_CLAMPED"
                kp.handle_right_type = "AUTO_CLAMPED"


def setup_animation(plan, plate_objs, hook_tabs, lock_wedges):
    scene = bpy.context.scene
    scene.frame_start = 1
    scene.frame_end = TOTAL_FRAMES
    scene.render.fps = FPS

    ordered_plates = sorted(plate_objs, key=lambda o: o["order"])
    for idx, pobj in enumerate(ordered_plates):
        f_start = 2 + idx * 5
        f_drop = f_start + 4
        pobj.location = Vector((0.0, 0.0, 95.0))
        pobj.keyframe_insert(data_path="location", frame=1)
        pobj.keyframe_insert(data_path="location", frame=f_start)
        pobj.location = Vector((0.0, 0.0, 0.0))
        pobj.keyframe_insert(data_path="location", frame=f_drop)
        pobj.keyframe_insert(data_path="location", frame=TOTAL_FRAMES)
        pobj.hide_render = True
        pobj.hide_viewport = True
        pobj.keyframe_insert(data_path="hide_render", frame=1)
        pobj.keyframe_insert(data_path="hide_viewport", frame=1)
        if f_start > 1:
            pobj.keyframe_insert(data_path="hide_render", frame=f_start - 1)
            pobj.keyframe_insert(data_path="hide_viewport", frame=f_start - 1)
        pobj.hide_render = False
        pobj.hide_viewport = False
        pobj.keyframe_insert(data_path="hide_render", frame=f_start)
        pobj.keyframe_insert(data_path="hide_viewport", frame=f_start)
        for child in pobj.children:
            child.hide_render = True
            child.hide_viewport = True
            child.keyframe_insert(data_path="hide_render", frame=1)
            child.keyframe_insert(data_path="hide_viewport", frame=1)
            if f_start > 1:
                child.keyframe_insert(data_path="hide_render", frame=f_start - 1)
                child.keyframe_insert(data_path="hide_viewport", frame=f_start - 1)
            child.hide_render = False
            child.hide_viewport = False
            child.keyframe_insert(data_path="hide_render", frame=f_start)
            child.keyframe_insert(data_path="hide_viewport", frame=f_start)
            set_interp_mode(child)
        set_interp_mode(pobj)

    y_vals = [round(o.location.y, 1) for o in hook_tabs]
    y_min, y_max = min(y_vals), max(y_vals)
    y_span = max(1.0, y_max - y_min)

    for tobj in hook_tabs:
        frac = (tobj.location.y - y_min) / y_span
        t_start = 126 + int(round(frac * 28.0))
        t_end = t_start + 8
        base_pos = tobj.location.copy()
        tobj.location = Vector((base_pos.x, base_pos.y, base_pos.z + 55.0))
        tobj.hide_render = True
        tobj.hide_viewport = True
        tobj.keyframe_insert(data_path="location", frame=1)
        tobj.keyframe_insert(data_path="location", frame=t_start)
        tobj.keyframe_insert(data_path="hide_render", frame=1)
        tobj.keyframe_insert(data_path="hide_viewport", frame=1)
        tobj.keyframe_insert(data_path="hide_render", frame=t_start - 1)
        tobj.keyframe_insert(data_path="hide_viewport", frame=t_start - 1)
        tobj.hide_render = False
        tobj.hide_viewport = False
        tobj.keyframe_insert(data_path="hide_render", frame=t_start)
        tobj.keyframe_insert(data_path="hide_viewport", frame=t_start)
        tobj.location = base_pos
        tobj.keyframe_insert(data_path="location", frame=t_end)
        tobj.keyframe_insert(data_path="location", frame=TOTAL_FRAMES)
        set_interp_mode(tobj)

    for wobj in lock_wedges:
        frac = (wobj.location.y - y_min) / y_span
        w_start = 164 + int(round(frac * 25.0))
        w_end = w_start + 7
        base_pos = wobj.location.copy()
        wobj.location = Vector((base_pos.x, base_pos.y, base_pos.z + 45.0))
        wobj.hide_render = True
        wobj.hide_viewport = True
        wobj.keyframe_insert(data_path="location", frame=1)
        wobj.keyframe_insert(data_path="location", frame=w_start)
        wobj.keyframe_insert(data_path="hide_render", frame=1)
        wobj.keyframe_insert(data_path="hide_viewport", frame=1)
        wobj.keyframe_insert(data_path="hide_render", frame=w_start - 1)
        wobj.keyframe_insert(data_path="hide_viewport", frame=w_start - 1)
        wobj.hide_render = False
        wobj.hide_viewport = False
        wobj.keyframe_insert(data_path="hide_render", frame=w_start)
        wobj.keyframe_insert(data_path="hide_viewport", frame=w_start)
        wobj.location = base_pos
        wobj.keyframe_insert(data_path="location", frame=w_end)
        wobj.keyframe_insert(data_path="location", frame=TOTAL_FRAMES)
        set_interp_mode(wobj)


def export_back_plate_centers(cam_back, plan, plate_objs):
    scene = bpy.context.scene
    scene.camera = cam_back
    scene.render.resolution_x = 2400
    scene.render.resolution_y = 1800
    scene.render.resolution_percentage = 100
    scene.frame_set(TOTAL_FRAMES)
    bpy.context.view_layer.update()
    records = []
    for pobj in sorted(plate_objs, key=lambda o: o["order"]):
        cx = pobj["center_x"]
        cy = pobj["center_y"]
        co = Vector((cx, cy, Z_SLAB_TOP + 0.5))
        ndc = world_to_camera_view(scene, cam_back, co)
        px = ndc.x * 2400.0
        py = (1.0 - ndc.y) * 1800.0
        records.append({
            "order": int(pobj["order"]),
            "label": str(pobj["label"]),
            "col": int(pobj["col"]),
            "row_top": int(pobj["row_top"]),
            "world_mm": [round(cx, 3), round(cy, 3)],
            "px_2400x1800": [round(px, 2), round(py, 2)],
        })
    bounds_corners = [
        Vector((0.0, 0.0, Z_SLAB_TOP)),
        Vector((plan["wall_size_mm"][0], 0.0, Z_SLAB_TOP)),
        Vector((plan["wall_size_mm"][0], plan["wall_size_mm"][1], Z_SLAB_TOP)),
        Vector((0.0, plan["wall_size_mm"][1], Z_SLAB_TOP)),
    ]
    px_corners = []
    for c in bounds_corners:
        ndc = world_to_camera_view(scene, cam_back, c)
        px_corners.append([round(ndc.x * 2400.0, 2), round((1.0 - ndc.y) * 1800.0, 2)])
    data = {
        "image_size": [2400, 1800],
        "artwork_corners_px": px_corners,
        "plates": records,
    }
    with open(CENTERS_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    print(f"Saved {CENTERS_PATH} (artwork corners px={px_corners})")


def export_video_bounds(cam_video, plan):
    scene = bpy.context.scene
    scene.camera = cam_video
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    bpy.context.view_layer.update()
    w, h = plan["wall_size_mm"]
    env_corners = [
        Vector((x, y, z))
        for x in (0.0, w)
        for y in (0.0, h)
        for z in (0.0, 100.0)
    ]
    xs, ys = [], []
    for c in env_corners:
        ndc = world_to_camera_view(scene, cam_video, c)
        xs.append(ndc.x * 1280.0)
        ys.append((1.0 - ndc.y) * 720.0)
    data = {
        "image_size": [1280, 720],
        "min_x": round(min(xs), 2),
        "max_x": round(max(xs), 2),
        "min_y": round(min(ys), 2),
        "max_y": round(max(ys), 2),
    }
    with open(VIDEO_BOUNDS_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    print(f"Saved {VIDEO_BOUNDS_PATH}: {data}")


def main():
    with open(PLAN_PATH, "r", encoding="utf-8") as f:
        plan = json.load(f)
    wall_w, wall_h = plan["wall_size_mm"]

    clear_scene()
    col_plates = make_collection("Plates")
    col_tab_boss = make_collection("Tab_Bosses")
    col_hook_tabs = make_collection("Hook_Tabs")
    col_lock_wedges = make_collection("Lock_Wedges")
    col_env = make_collection("Environment")
    col_lights_front = make_collection("Lights_Front")
    col_lights_back = make_collection("Lights_Back")
    col_cams = make_collection("Cameras")
    tmp_col = make_collection("TmpBuild")

    mat_art = make_art_mat(plan["masked_artwork_path"])
    mat_floor = make_simple_mat("Mat_BlackFloor", (0.014, 0.016, 0.020), roughness=0.50, specular=0.35, bevel_radius=0.0, bevel_samples=0)
    mat_slab = make_simple_mat("Mat_BackSlab", (0.145, 0.165, 0.200), roughness=0.44, specular=0.40, bevel_radius=0.07, bevel_samples=2)
    mat_tab_boss = make_simple_mat("Mat_TabBoss", (0.48, 0.19, 0.022), roughness=0.36, specular=0.45, bevel_radius=0.08, bevel_samples=2)
    mat_hook_tab = make_simple_mat("Mat_HookTab", (0.88, 0.31, 0.008), roughness=0.26, specular=0.55, bevel_radius=0.05, bevel_samples=2)
    mat_lock_wedge = make_simple_mat("Mat_LockWedge", (0.98, 0.62, 0.04), roughness=0.24, specular=0.55, bevel_radius=0.05, bevel_samples=2)
    mat_wall = make_wall_mat()
    mat_back_bg = make_simple_mat("Mat_BackBackdrop", (0.86, 0.88, 0.91), roughness=0.90, specular=0.18, bevel_radius=0.0, bevel_samples=0)

    tb_pos_mesh, tbp_nm, tbp_vol = build_tab_boss_mesh("Template_Tab_Boss_PosY", 1, tmp_col, mat_tab_boss)
    ht_mesh, ht_nm, ht_vol = import_stl_mesh(STL_TAB_HOOK, "Template_Hook_Tab", mat_hook_tab, tmp_col)
    lw_mesh, lw_nm, lw_vol = import_stl_mesh(STL_TAB_WEDGE, "Template_Lock_Wedge", mat_lock_wedge, tmp_col)

    template_stats = {
        "tab_boss_posy": {"non_manifold": tbp_nm, "volume_mm3": round(tbp_vol, 3)},
        "hook_tab_stl": {"non_manifold": ht_nm, "volume_mm3": round(ht_vol, 3)},
        "lock_wedge_stl": {"non_manifold": lw_nm, "volume_mm3": round(lw_vol, 3)},
    }
    print("Templates verified:", json.dumps(template_stats))

    ks_by_plate = {p["label"]: [] for p in plan["plates"]}
    for ks in plan["keystones"]:
        ks_by_plate[ks["owner_pos"]].append((ks, 1.0))
        ks_by_plate[ks["owner_neg"]].append((ks, -1.0))

    plate_objs = []
    plate_by_label = {}
    plate_stats = []
    for p in plan["plates"]:
        order = p["order"]
        label = p["label"]
        pmesh, pnm, pvol = build_plate_body_mesh(
            f"Plate_{order:02d}_{label}",
            p,
            ks_by_plate[label],
            mat_art,
            mat_floor,
            mat_slab,
            wall_w,
            wall_h,
            tmp_col,
        )
        pobj = bpy.data.objects.new(f"Plate_{order:02d}_{label}", pmesh)
        pobj["order"] = order
        pobj["label"] = label
        pobj["col"] = p["col"]
        pobj["row_world"] = p["row_world"]
        pobj["row_top"] = p["row_top"]
        pobj["center_x"] = p["label_center_mm"][0]
        pobj["center_y"] = p["label_center_mm"][1]
        col_plates.objects.link(pobj)
        plate_objs.append(pobj)
        plate_by_label[label] = pobj
        plate_stats.append({"label": label, "non_manifold": pnm, "volume_mm3": round(pvol, 2)})

    bpy.data.collections.remove(tmp_col)
    print(f"Built {len(plate_objs)} manifold plates (max non_manifold={max(s['non_manifold'] for s in plate_stats)})")

    tab_bosses = []
    hook_tabs = []
    lock_wedges = []
    for ks in plan["keystones"]:
        mx, my = ks["mid_mm"]
        theta = ks["theta_rad"]
        kid = ks["id"]
        p_pos = plate_by_label[ks["owner_pos"]]
        p_neg = plate_by_label[ks["owner_neg"]]

        tb_pos = bpy.data.objects.new(f"TabBossP_{kid}", tb_pos_mesh)
        tb_pos.location = Vector((mx, my, 0.0))
        tb_pos.rotation_euler = (0.0, 0.0, theta)
        tb_pos.parent = p_pos
        col_tab_boss.objects.link(tb_pos)
        tab_bosses.append(tb_pos)

        tb_neg = bpy.data.objects.new(f"TabBossN_{kid}", tb_pos_mesh)
        tb_neg.location = Vector((mx, my, 0.0))
        tb_neg.rotation_euler = (0.0, 0.0, theta + math.pi)
        tb_neg.parent = p_neg
        col_tab_boss.objects.link(tb_neg)
        tab_bosses.append(tb_neg)

        ht = bpy.data.objects.new(f"HookTab_{kid}", ht_mesh)
        ht.location = Vector((mx, my, Z_FLOOR_TOP))
        ht.rotation_euler = (0.0, 0.0, theta)
        ht["ks_id"] = kid
        col_hook_tabs.objects.link(ht)
        hook_tabs.append(ht)

        lw = bpy.data.objects.new(f"LockWedge_{kid}", lw_mesh)
        lw.location = Vector((mx, my, Z_TAB_BOSS_TOP))
        lw.rotation_euler = (math.pi, 0.0, theta)
        lw["ks_id"] = kid
        col_lock_wedges.objects.link(lw)
        lock_wedges.append(lw)

    wall = make_box_obj("Gallery_Wall", -2200.0, 3100.0, -1400.0, 2600.0, 7.6, 20.0, col_env)
    wall.data.materials.append(mat_wall)
    back_bg = make_box_obj("Back_Backdrop", -2600.0, 3600.0, -1600.0, 2800.0, -18.0, -12.0, col_env)
    back_bg.data.materials.append(mat_back_bg)
    back_bg.hide_render = True
    back_bg.hide_viewport = True

    add_area_light("FrontKey", (1120.0, 1280.0, -1750.0), (440.0, 520.0, 0.0), 12500000.0, 950.0, 950.0, (1.0, 0.965, 0.92), col_lights_front)
    add_area_light("FrontFill", (-480.0, 520.0, -1950.0), (440.0, 540.0, 0.0), 4200000.0, 1400.0, 1400.0, (0.91, 0.95, 1.0), col_lights_front)
    add_area_light("FrontRim", (440.0, -680.0, -1350.0), (440.0, 520.0, 0.0), 2200000.0, 1200.0, 450.0, (1.0, 0.98, 0.95), col_lights_front)

    add_area_light("BackKey", (-260.0, 1340.0, 1950.0), (440.0, 540.0, 3.0), 19500000.0, 1250.0, 1250.0, (1.0, 0.985, 0.96), col_lights_back)
    add_area_light("BackFill", (1420.0, 340.0, 1850.0), (440.0, 540.0, 3.0), 9500000.0, 1400.0, 1400.0, (0.90, 0.94, 1.0), col_lights_back)
    add_area_light("BackRim", (480.0, -450.0, 1450.0), (440.0, 540.0, 3.0), 6500000.0, 1300.0, 600.0, (0.96, 0.98, 1.0), col_lights_back)
    for lo in col_lights_back.objects:
        lo.hide_render = True
        lo.hide_viewport = True

    corner = plan["closeup_corner"]
    xc, yc = corner["x_mm_back"], corner["y_mm"]
    cam_front, _ = make_aimed_camera_y_up("Cam_Front", (440.0, 540.0, -3120.0), (440.0, 540.0, 0.0), 50.0, col_cams)
    cam_closeup, _ = make_aimed_camera_y_up("Cam_Closeup", (xc - 18.0, yc + 10.0, -335.0), (xc, yc, 0.0), 85.0, col_cams)
    cam_back, _ = make_aimed_camera("Cam_Back", (615.0, 540.0, 3380.0), (615.0, 540.0, 3.0), 80.0, col_cams)
    cam_video, _ = make_aimed_camera_y_up("Cam_Video", (-60.0, 260.0, 2760.0), (190.0, 540.0, 10.0), 36.0, col_cams)

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.render.threads_mode = "AUTO"
    scene.cycles.use_denoising = True
    scene.cycles.denoising_input_passes = "RGB_ALBEDO_NORMAL"
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.03
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 2
    scene.cycles.transmission_bounces = 0
    scene.cycles.volume_bounces = 0
    scene.cycles.caustics_reflective = False
    scene.cycles.caustics_refractive = False
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = 0.0
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.86, 0.88, 0.90, 1.0)
        bg.inputs["Strength"].default_value = 0.32

    scene.camera = cam_front
    run_verification(plan, plate_objs, tab_bosses, hook_tabs, lock_wedges, template_stats, plate_stats)
    setup_animation(plan, plate_objs, hook_tabs, lock_wedges)
    export_back_plate_centers(cam_back, plan, plate_objs)
    export_video_bounds(cam_video, plan)
    scene.frame_set(TOTAL_FRAMES)
    scene.camera = cam_front
    bpy.ops.file.pack_all()
    os.makedirs(OUT_DIR, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)
    print(f"Saved {BLEND_PATH}")


if __name__ == "__main__":
    main()
