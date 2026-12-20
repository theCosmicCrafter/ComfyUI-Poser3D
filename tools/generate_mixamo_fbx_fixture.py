import bpy
import sys

out = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else 'mixamo_fixture.fbx'
bpy.ops.wm.read_factory_settings(use_empty=True)

# Armature with Mixamo-style core chain names.
arm_data = bpy.data.armatures.new('FixtureArmature')
arm = bpy.data.objects.new('FixtureArmature', arm_data)
bpy.context.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
arm.select_set(True)
bpy.ops.object.mode_set(mode='EDIT')

spec = {
    'mixamorig:Hips': ((0, 0, 1.0), (0, 0, 1.12), None),
    'mixamorig:Spine': ((0, 0, 1.12), (0, 0, 1.28), 'mixamorig:Hips'),
    'mixamorig:Chest': ((0, 0, 1.28), (0, 0, 1.43), 'mixamorig:Spine'),
    'mixamorig:Neck': ((0, 0, 1.43), (0, 0, 1.53), 'mixamorig:Chest'),
    'mixamorig:Head': ((0, 0, 1.53), (0, 0, 1.72), 'mixamorig:Neck'),
    'mixamorig:LeftShoulder': ((-0.10, 0, 1.40), (-0.20, 0, 1.40), 'mixamorig:Chest'),
    'mixamorig:LeftArm': ((-0.20, 0, 1.40), (-0.43, 0, 1.30), 'mixamorig:LeftShoulder'),
    'mixamorig:LeftForeArm': ((-0.43, 0, 1.30), (-0.64, 0, 1.16), 'mixamorig:LeftArm'),
    'mixamorig:LeftHand': ((-0.64, 0, 1.16), (-0.76, 0, 1.08), 'mixamorig:LeftForeArm'),
    'mixamorig:RightShoulder': ((0.10, 0, 1.40), (0.20, 0, 1.40), 'mixamorig:Chest'),
    'mixamorig:RightArm': ((0.20, 0, 1.40), (0.43, 0, 1.30), 'mixamorig:RightShoulder'),
    'mixamorig:RightForeArm': ((0.43, 0, 1.30), (0.64, 0, 1.16), 'mixamorig:RightArm'),
    'mixamorig:RightHand': ((0.64, 0, 1.16), (0.76, 0, 1.08), 'mixamorig:RightForeArm'),
    'mixamorig:LeftUpLeg': ((-0.10, 0, 0.96), (-0.12, 0, 0.55), 'mixamorig:Hips'),
    'mixamorig:LeftLeg': ((-0.12, 0, 0.55), (-0.13, 0, 0.15), 'mixamorig:LeftUpLeg'),
    'mixamorig:LeftFoot': ((-0.13, 0, 0.15), (-0.13, -0.18, 0.04), 'mixamorig:LeftLeg'),
    'mixamorig:RightUpLeg': ((0.10, 0, 0.96), (0.12, 0, 0.55), 'mixamorig:Hips'),
    'mixamorig:RightLeg': ((0.12, 0, 0.55), (0.13, 0, 0.15), 'mixamorig:RightUpLeg'),
    'mixamorig:RightFoot': ((0.13, 0, 0.15), (0.13, -0.18, 0.04), 'mixamorig:RightLeg'),
}
edit_bones = {}
for name, (head, tail, parent) in spec.items():
    bone = arm_data.edit_bones.new(name)
    bone.head = head
    bone.tail = tail
    edit_bones[name] = bone
for name, (_, _, parent) in spec.items():
    if parent:
        edit_bones[name].parent = edit_bones[parent]
bpy.ops.object.mode_set(mode='OBJECT')
arm.select_set(False)

# Simple humanoid-prism mesh, explicitly weighted to Hips so it always imports as skinned.
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.9))
mesh_obj = bpy.context.object
mesh_obj.name = 'FixtureBody'
mesh_obj.scale = (0.42, 0.22, 0.9)
bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
group = mesh_obj.vertex_groups.new(name='mixamorig:Hips')
group.add(list(range(len(mesh_obj.data.vertices))), 1.0, 'REPLACE')
mod = mesh_obj.modifiers.new('Armature', 'ARMATURE')
mod.object = arm
mesh_obj.parent = arm

mat = bpy.data.materials.new('fixture_blue')
mat.diffuse_color = (0.1, 0.25, 1.0, 1.0)
mesh_obj.data.materials.append(mat)

# Tiny hip motion so animation clip preservation is observable.
bpy.context.scene.frame_start = 1
bpy.context.scene.frame_end = 20
hips = arm.pose.bones.get('mixamorig:Hips')
if hips:
    bpy.context.scene.frame_set(1)
    hips.location = (0, 0, 0)
    hips.keyframe_insert(data_path='location')
    bpy.context.scene.frame_set(20)
    hips.location = (0, 0, 0.05)
    hips.keyframe_insert(data_path='location')
    bpy.context.scene.frame_set(1)

bpy.ops.object.select_all(action='SELECT')
if out.lower().endswith('.glb'):
    try:
        bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_animation=True, export_apply=False)
    except TypeError:
        bpy.ops.export_scene.gltf(filepath=out, export_format='GLB')
else:
    try:
        bpy.ops.export_scene.fbx(filepath=out, add_leaf_bones=False, bake_anim=True, use_mesh_modifiers=False, use_custom_normals=False)
    except TypeError:
        bpy.ops.export_scene.fbx(filepath=out, add_leaf_bones=False, bake_anim=True)
print('fixture_written=' + out)
