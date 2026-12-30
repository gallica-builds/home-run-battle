# Slugfest Stars model pipeline (Blender -> GLB).
#
#   blender -b --python art/blender/build_models.py -- <out_dir>
#
# Outputs into <out_dir>:
#   player.glb     skinned player body (bat split out) + Bat + Glove props
#   crowd-fan.glb  seated crowd fan, one mesh per instanced part
#
# The player body is the authored CC-BY model in art/source/
# ("Baseball Player" by player.dev, https://player.dev/free-3d-models/).
# The bat is split from that same model so the pitcher doesn't carry
# one and the batter's bat can follow the grip. Glove + crowd fan are
# modelled here in Blender (bevelled forms, smooth shading) and
# exported as real GLB assets — the game loads model files, it does
# not build character/crowd meshes in code.
import bpy
import bmesh
import math
import os
import sys
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0]) if argv else os.path.abspath("client/src/assets")
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SOURCE = os.path.join(ROOT, "art", "source", "player-source.glb")
os.makedirs(OUT, exist_ok=True)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def mat(name, rgb, rough=0.8):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    return m


def finish(obj, material=None, bevel=0.0, smooth=True):
    if material:
        obj.data.materials.clear()
        obj.data.materials.append(material)
    if bevel > 0:
        mod = obj.modifiers.new("bevel", "BEVEL")
        mod.width = bevel
        mod.segments = 2
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=mod.name)
    if smooth:
        for p in obj.data.polygons:
            p.use_smooth = True
    return obj


def box(name, loc, size, material, bevel=0.02, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(location=loc, rotation=rot)
    o = bpy.context.object
    o.name = name
    o.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return finish(o, material, bevel)


def sphere(name, loc, scale, material, rot=(0, 0, 0), seg=12, ring=9):
    bpy.ops.mesh.primitive_uv_sphere_add(
        segments=seg, ring_count=ring, location=loc, rotation=rot)
    o = bpy.context.object
    o.name = name
    o.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return finish(o, material)


def capsule(name, loc, radius, length, material, rot=(0, 0, 0), seg=12, ring=9, verts=10):
    """Cylinder + end spheres along local Z, joined into one mesh."""
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=verts, radius=radius, depth=length, location=loc, rotation=rot)
    cyl = bpy.context.object
    cyl.name = name
    finish(cyl, material)
    parts = [cyl]
    axis = Vector((0, 0, 1))
    axis.rotate(bpy.mathutils_Euler(rot) if hasattr(bpy, "mathutils_Euler")
                else __import__("mathutils").Euler(rot))
    for s in (-1, 1):
        p = Vector(loc) + axis * (s * length / 2)
        parts.append(sphere(name + "_cap", tuple(p),
                            (radius, radius, radius), material, seg=seg, ring=ring))
    return join(parts, name, material)


def join(parts, name, material=None):
    bpy.ops.object.select_all(action="DESELECT")
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    o = bpy.context.object
    o.name = name
    if material:
        # keep per-part materials when material is None; single-mat join
        # only when every part already shares it
        pass
    return o


def bake_location(obj):
    """Move object origin to world origin, geometry stays put."""
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


# ---------------------------------------------------------------- player
def build_player():
    reset()
    bpy.ops.import_scene.gltf(filepath=SOURCE)
    body = bpy.data.objects["Baseball_Player_Body"]
    armature = bpy.data.objects["Armature"]
    # drop stray helper objects if the importer made any
    for o in list(bpy.data.objects):
        if o not in (body, armature):
            bpy.data.objects.remove(o, do_unlink=True)

    # --- split the bat out of the body mesh by material
    bat_slot = next(i for i, s in enumerate(body.material_slots)
                    if s.material and s.material.name == "Bat_Wood")
    bpy.ops.object.select_all(action="DESELECT")
    body.select_set(True)
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.mode_set(mode="EDIT")
    bm = bmesh.from_edit_mesh(body.data)
    for f in bm.faces:
        f.select = f.material_index == bat_slot
    bmesh.update_edit_mesh(body.data)
    bpy.ops.mesh.separate(type="SELECTED")
    bpy.ops.object.mode_set(mode="OBJECT")
    bat = next(o for o in bpy.data.objects if o not in (body, armature))
    bat.name = "Bat"
    # unskin the bat; it becomes a grip-anchored prop
    bat.modifiers.clear()
    bat.vertex_groups.clear()
    bat.parent = None

    # Reorient bat: principal axis -> +Z (Blender up = glTF +Y),
    # knob end at origin, length 0.86 m.
    pts = [bat.matrix_world @ v.co for v in bat.data.vertices]
    centre = sum(pts, Vector()) / len(pts)
    cov = Matrix.Identity(3)
    for i in range(3):
        for j in range(3):
            cov[i][j] = sum((p - centre)[i] * (p - centre)[j] for p in pts)
    # power iteration for the dominant eigenvector
    axis = Vector((1, 0.3, 0.2)).normalized()
    for _ in range(60):
        axis = (cov @ axis).normalized()
    proj = [(p - centre).dot(axis) for p in pts]
    lo, hi = min(proj), max(proj)
    # knob = end whose nearby cross-section is thinner
    def radius_near(t):
        near = [p for p, q in zip(pts, proj) if abs(q - t) < 0.06]
        if not near:
            return 9
        c = sum(near, Vector()) / len(near)
        return max((p - c).length for p in near)
    if radius_near(lo) > radius_near(hi):
        axis = -axis
        lo, hi = -hi, -lo
    length = hi - lo
    rot = axis.rotation_difference(Vector((0, 0, 1))).to_matrix().to_4x4()
    knob = centre + axis * lo
    m = Matrix.Scale(0.86 / length, 4) @ rot @ Matrix.Translation(-knob)
    bat.data.transform(m)
    bat.matrix_world = Matrix.Identity(4)
    for p in bat.data.polygons:
        p.use_smooth = True

    # --- glove prop: wrist at origin, fingers +Z, pocket facing -Y
    # (glTF export: fingers +Y, pocket +Z toward the ball)
    leather = mat("Glove_Leather", (0.42, 0.23, 0.10), 0.72)
    dark = mat("Glove_Dark", (0.25, 0.13, 0.05), 0.8)
    parts = [
        box("glove_palm", (0, 0, 0.115), (0.20, 0.075, 0.25), leather, 0.032),
        sphere("glove_pocket", (0, -0.038, 0.13), (0.085, 0.035, 0.105), dark),
        box("glove_web", (0.105, -0.01, 0.24), (0.055, 0.03, 0.13), dark, 0.012,
            rot=(0, math.radians(-14), 0)),
        capsule("glove_thumb", (0.125, -0.005, 0.13), 0.034, 0.13, leather,
                rot=(0, math.radians(-38), 0)),
    ]
    for i, x in enumerate((-0.072, -0.024, 0.024, 0.072)):
        parts.append(capsule(
            f"glove_finger{i}", (x, -0.004, 0.305), 0.027, 0.15, leather,
            rot=(math.radians(4), math.radians((i - 1.5) * 5), 0)))
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=16, radius=0.078, depth=0.09, location=(0, 0.005, -0.015))
    cuff = bpy.context.object
    cuff.name = "glove_cuff"
    parts.append(finish(cuff, dark, bevel=0.012))
    glove = join(parts, "Glove")
    bake_location(glove)

    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=os.path.join(OUT, "player.glb"),
        export_format="GLB", export_yup=True,
        export_animations=False, export_apply=True)
    print("wrote", os.path.join(OUT, "player.glb"))


# ---------------------------------------------------------------- crowd fan
def build_fan():
    reset()
    white = mat("Fan_White", (1, 1, 1), 0.9)
    # Seated fan, bench-top origin, facing -Y in Blender (+Z in glTF).
    # Seated height ~1.32 m, head Ø~0.31 — true scale next to the
    # 1.88 m player (the old code crowd sat 1.05 m with pinheads).
    torso = join([
        sphere("fan_shoulders", (0, 0, 0.80), (0.21, 0.15, 0.14), white, seg=7, ring=4),
        box("fan_torso", (0, 0, 0.55), (0.38, 0.28, 0.58), white, 0),
        box("fan_belly", (0, -0.02, 0.30), (0.35, 0.28, 0.24), white, 0),
    ], "Torso")
    head = sphere("Head", (0, -0.01, 1.08), (0.165, 0.16, 0.175), white, seg=8, ring=5)
    # nose + ears so the head reads as a person, not a ball
    head = join([head,
                 sphere("fan_nose", (0, -0.155, 1.06), (0.032, 0.03, 0.04), white, seg=6, ring=4),

                 ], "Head")
    cap = join([
        sphere("fan_cap", (0, 0.012, 1.155), (0.168, 0.165, 0.125), white, seg=8, ring=4),
        box("fan_brim", (0, -0.20, 1.13), (0.20, 0.15, 0.01), white, 0,
            rot=(math.radians(-6), 0, 0)),
    ], "Cap")
    lap = join([
        box("fan_lap", (0, -0.14, 0.17), (0.42, 0.42, 0.17), white, 0),
        box("fan_shin_l", (0.115, -0.30, -0.10), (0.14, 0.13, 0.42), white, 0),
        box("fan_shin_r", (-0.115, -0.30, -0.10), (0.14, 0.13, 0.42), white, 0),
        box("fan_shoe_l", (0.115, -0.36, -0.315), (0.15, 0.26, 0.07), white, 0),
        box("fan_shoe_r", (-0.115, -0.36, -0.315), (0.15, 0.26, 0.07), white, 0),
    ], "Lap")
    for o in (torso, head, cap, lap):
        bake_location(o)
    # Arms pivot at the shoulder so the crowd shader can raise them.
    for side, sx in (("ArmL", 1), ("ArmR", -1)):
        arm = join([
            capsule("fan_arm", (0, 0, -0.24), 0.062, 0.40, white, seg=6, ring=3, verts=6),
            sphere("fan_hand", (0, -0.01, -0.50), (0.055, 0.05, 0.075), white, seg=6, ring=3),
        ], side)
        arm.location = (sx * 0.235, 0, 0.80)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=os.path.join(OUT, "crowd-fan.glb"),
        export_format="GLB", export_yup=True,
        export_animations=False, export_apply=True)
    print("wrote", os.path.join(OUT, "crowd-fan.glb"))


build_player()
build_fan()
