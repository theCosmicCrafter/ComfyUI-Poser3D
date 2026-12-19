#!/usr/bin/env python3
# ruff: noqa: E701,E702
"""Build Poser3D's bundled CC0 body GLBs from pinned MakeHuman source files.

This is an offline development utility. It is not used at runtime and is not a
ComfyUI dependency. Expect a source directory containing these files, using
either their upstream names or the flattened names shown in parentheses:

- base.obj
- default.mhskel
- default_weights.mhw
- caucasian/asian/african female/male young macrodetail targets
- caucasian/asian/african female/male child macrodetail targets
- nipple-size-decr.target (or breast__nipple-size-decr.target)
- bulge-decr.target (or pelvis__bulge-decr.target)

Pin the inputs to MakeHuman commit
a8bc2d54ff0ac92e78ff71431b1023eda42bf482 and verify them against
assets/characters/README.md before rebuilding. NumPy is required only for the
stylized surface-fitting step.
"""

import argparse
import hashlib
import json
import math
import os
import struct
from collections import defaultdict
from pathlib import Path

CORE = [
    ('root', 'hips'), ('spine03', 'spine'), ('spine01', 'chest'),
    ('neck01', 'neck'), ('head', 'head'),
    ('clavicle.L', 'shoulder_l'), ('clavicle.R', 'shoulder_r'),
    ('upperarm01.L', 'upperarm_l'), ('upperarm01.R', 'upperarm_r'),
    ('lowerarm01.L', 'forearm_l'), ('lowerarm01.R', 'forearm_r'),
    ('wrist.L', 'hand_l'), ('wrist.R', 'hand_r'),
    ('upperleg01.L', 'thigh_l'), ('upperleg01.R', 'thigh_r'),
    ('lowerleg01.L', 'shin_l'), ('lowerleg01.R', 'shin_r'),
    ('foot.L', 'foot_l'), ('foot.R', 'foot_r'),
]
RETAINED = list(CORE)
for side, label in [('L', 'left'), ('R', 'right')]:
    for finger, number in [('thumb', 1), ('index', 2), ('middle', 3), ('ring', 4), ('pinky', 5)]:
        for joint in (1, 2, 3):
            RETAINED.append((f'finger{number}-{joint}.{side}', f'{label}hand{finger}{joint}'))



def require_source(source_dir, filename):
    """Find an upstream filename, also accepting the flattened archive names."""
    source_dir = Path(source_dir)
    aliases = {
        'nipple-size-decr.target': ['nipple-size-decr.target', 'breast__nipple-size-decr.target'],
        'bulge-decr.target': ['bulge-decr.target', 'pelvis__bulge-decr.target'],
    }
    names = aliases.get(filename, [filename, 'macrodetails__' + filename])
    for name in names:
        for path in (source_dir / name, source_dir / 'targets' / name, source_dir / 'macrodetails' / name):
            if path.exists():
                return str(path)
    raise SystemExit(f'missing required MakeHuman source file: {filename}')


def fail(msg):
    raise SystemExit('asset assumption failed: ' + msg)

def read_obj(path):
    verts, body_faces, group = [], [], None
    with open(path, 'r', encoding='utf-8') as f:
        for line in f:
            if line.startswith('v '):
                p = line.split()
                verts.append((float(p[1]), float(p[2]), float(p[3])))
            elif line.startswith('g '):
                group = line.split(None, 1)[1].strip()
            elif line.startswith('f ') and group == 'body':
                face = [int(x.split('/')[0]) - 1 for x in line.split()[1:]]
                if len(face) < 3: fail('degenerate face in g body')
                body_faces.append(face)
    if not verts or not body_faces: fail('missing vertices or g body faces')
    return verts, body_faces

def triangulate(face):
    return [(face[0], face[i], face[i + 1]) for i in range(1, len(face) - 1)]

def read_target(path, strength=1.0):
    rows=[]
    with open(path,'r',encoding='utf-8') as f:
        for line in f:
            if not line.strip() or line.startswith('#'): continue
            parts=line.split()
            if len(parts) >= 4:
                rows.append((int(parts[0]), float(parts[1])*strength, float(parts[2])*strength, float(parts[3])*strength))
    return rows

def apply_targets(verts, specs):
    out=[list(p) for p in verts]
    for path,strength in specs:
        for vi,dx,dy,dz in read_target(path,strength):
            if 0 <= vi < len(out):
                out[vi][0]+=dx; out[vi][1]+=dy; out[vi][2]+=dz
    return [tuple(p) for p in out]


def target_indices(path):
    return {vi for vi,_,_,_ in read_target(path,1.0)}

def mesh_adjacency(tris, count):
    adj=[set() for _ in range(count)]
    for a,b,c in tris:
        adj[a].update((b,c)); adj[b].update((a,c)); adj[c].update((a,b))
    return adj

def expand_mask(mask, adj, rings):
    mask=set(mask)
    for _ in range(rings):
        add=set()
        for vi in mask: add.update(adj[vi])
        mask.update(add)
    return mask

def smooth_positions(positions, tris, mask, iterations, strength):
    if not mask or iterations <= 0 or strength <= 0: return positions
    adj=mesh_adjacency(tris,len(positions))
    mask=set(mask)
    boundary=set()
    for vi in mask:
        if any(nb not in mask for nb in adj[vi]): boundary.add(vi)
    movable=mask-boundary
    pts=[list(p) for p in positions]
    for _ in range(iterations):
        new=[p[:] for p in pts]
        for vi in movable:
            ns=list(adj[vi])
            if not ns: continue
            avg=[sum(pts[nb][axis] for nb in ns)/len(ns) for axis in range(3)]
            for axis in range(3): new[vi][axis]=pts[vi][axis]*(1-strength)+avg[axis]*strength
        pts=new
    return [tuple(p) for p in pts]

def spatial_mask(positions, predicate):
    return {i for i,p in enumerate(positions) if predicate(*p)}

def suppress_surface_detail(positions, mask, keep=0.18, tris=None, blend=4):
    import numpy as np
    mask_set=set(mask)
    mask=sorted(mask_set)
    if len(mask) < 12: return positions
    pts=np.array([positions[i] for i in mask], dtype=float)
    x,y,z=pts[:,0],pts[:,1],pts[:,2]
    design=np.column_stack([np.ones_like(x),x,y,x*x,x*y,y*y])
    # Two-pass robust fit: low-order surface first, then downweight the sharpest
    # positive/negative detail so localized anatomy does not dominate the fit.
    coef=np.linalg.lstsq(design,z,rcond=None)[0]
    resid=z-design@coef
    scale=max(float(np.std(resid)),1e-5)
    weights=1.0/(1.0+(resid/(1.8*scale))**2)
    weighted=design*weights[:,None]
    coef=np.linalg.lstsq(weighted,z*weights,rcond=None)[0]
    resid=z-design@coef
    newz=design@coef+resid*keep
    # Fade the correction in over several mesh rings so the modified patch meets
    # the untouched surrounding mesh without a visible contour seam.
    fade=np.ones(len(mask))
    if tris is not None and blend > 0:
        adj=mesh_adjacency(tris,len(positions))
        boundary=[vi for vi in mask if any(nb not in mask_set for nb in adj[vi])]
        dist={vi:0 for vi in boundary}
        frontier=list(boundary)
        while frontier:
            nxt=[]
            for vi in frontier:
                if dist[vi] >= blend: continue
                for nb in adj[vi]:
                    if nb in mask_set and nb not in dist:
                        dist[nb]=dist[vi]+1; nxt.append(nb)
            frontier=nxt
        lookup={vi:i for i,vi in enumerate(mask)}
        for vi,d in dist.items():
            fade[lookup[vi]]=min(1.0,(d/blend)**0.75)
    out=[list(p) for p in positions]
    for row,vi in enumerate(mask):
        out[vi][2]=float(z[row]+(newz[row]-z[row])*fade[row])
    return [tuple(p) for p in out]


def inpaint_laplacian_z(positions, tris, core_mask, domain_rings=2, iterations=160):
    """Solve a smooth z-only membrane over a small patch while keeping x/y and
    the patch boundary fixed. This removes local relief without pinching the
    patch inward or changing its silhouette."""
    if not core_mask: return positions
    adj=mesh_adjacency(tris,len(positions))
    domain=expand_mask(set(core_mask),adj,domain_rings)
    boundary={vi for vi in domain if any(nb not in domain for nb in adj[vi])}
    movable=sorted(domain-boundary)
    if not movable: return positions
    pts=[list(p) for p in positions]
    for _ in range(iterations):
        oldz=[p[2] for p in pts]
        for vi in movable:
            ns=list(adj[vi])
            if ns: pts[vi][2]=sum(oldz[nb] for nb in ns)/len(ns)
    return [tuple(p) for p in pts]
def sub(a,b): return (a[0]-b[0],a[1]-b[1],a[2]-b[2])
def cross(a,b): return (a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0])
def norm(a):
    length = math.sqrt(a[0]*a[0]+a[1]*a[1]+a[2]*a[2])
    return (a[0]/length,a[1]/length,a[2]/length) if length else (0.0,1.0,0.0)



def build_one(sex, finish, source_dir, out_path):
    mesh_name = f"{finish}_{sex}"
    OUT = str(out_path)
    verts, body_faces = read_obj(require_source(source_dir, 'base.obj'))
    if sex == 'child':
        target_specs = [
            (require_source(source_dir, race + '-' + binary_sex + '-child.target'), 1.0/6.0)
            for race in ('caucasian', 'asian', 'african')
            for binary_sex in ('female', 'male')
        ]
    else:
        target_specs = [(require_source(source_dir, race + '-' + sex + '-young.target'), 1.0/3.0) for race in ('caucasian', 'asian', 'african')]
    verts = apply_targets(verts, target_specs)
    used = sorted({i for face in body_faces for i in face})
    if max(used) >= len(verts) or min(used) < 0: fail('face vertex index outside vertex array')
    remap = {old:i for i,old in enumerate(used)}

    bx = [verts[i][0] for i in used]; by = [verts[i][1] for i in used]; bz = [verts[i][2] for i in used]
    minx,maxx,miny,maxy,minz,maxz = min(bx),max(bx),min(by),max(by),min(bz),max(bz)
    centerx, centerz = (minx+maxx)/2.0, (minz+maxz)/2.0
    scale = 1.75/(maxy-miny)
    if not (0.08 < scale < 0.2): fail('unexpected MakeHuman height/scale')

    def xform(p):
        return ((p[0]-centerx)*scale, (p[1]-miny)*scale, (p[2]-centerz)*scale)

    positions = [xform(verts[i]) for i in used]
    tris = []
    for face in body_faces:
        tris.extend(tuple(remap[i] for i in t) for t in triangulate(face))
    if len(tris) < 20000: fail('unexpectedly low triangle count')

    if finish == "stylized":
        # Stylized mannequin finish: keep the accurate CC0 body proportions, but soften
        # facial/sexual surface detail so the default release figures read as pose
        # mannequins rather than nude anatomical models.
        nipple_source = target_indices(require_source(source_dir, 'nipple-size-decr.target'))
        bulge_source = target_indices(require_source(source_dir, 'bulge-decr.target'))
        nipple_core = {remap[i] for i in nipple_source if i in remap}
        bulge_core = {remap[i] for i in bulge_source if i in remap}
        nipple_mask = set(nipple_core)
        bulge_mask = set(bulge_core)
        adj_for_expansion = mesh_adjacency(tris, len(positions))
        nipple_mask = expand_mask(nipple_mask, adj_for_expansion, 5)
        bulge_mask = expand_mask(bulge_mask, adj_for_expansion, 4)
        face_mask = spatial_mask(positions, lambda x,y,z: y > 1.43 and z > -0.005 and abs(x) < 0.24)
        pelvis_mask = spatial_mask(positions, lambda x,y,z: 0.76 < y < 0.98 and z > -0.035 and abs(x) < 0.105)
        positions = smooth_positions(positions, tris, nipple_mask, 20, 0.85)
        positions = smooth_positions(positions, tris, bulge_mask | pelvis_mask, 18, 0.80)
        positions = smooth_positions(positions, tris, face_mask, 9, 0.50)

        # Inpaint the exact morph-target patches using the surrounding chest/pelvis
        # surface. The target files are used here only as precise vertex-location
        # masks; their translations are not applied. Laplacian inpainting removes
        # localized relief without flattening the breast or lower-torso silhouette.
        left_nipple={vi for vi in nipple_core if positions[vi][0] < 0}
        right_nipple={vi for vi in nipple_core if positions[vi][0] >= 0}
        positions = inpaint_laplacian_z(positions, tris, left_nipple, 2, 180)
        positions = inpaint_laplacian_z(positions, tris, right_nipple, 2, 180)
        positions = inpaint_laplacian_z(positions, tris, bulge_core, 2, 180)

        # Project only the fine local detail onto smooth low-order body surfaces. This
        # preserves the forehead/nose/chest/pelvis silhouette while removing nipples,
        # eyes/lips, and sexual surface definition for the mannequin variant.
        chest_detail_mask = spatial_mask(positions, lambda x,y,z: 1.18 < y < 1.43 and z > -0.015 and 0.025 < abs(x) < 0.23)
        face_detail_mask = spatial_mask(positions, lambda x,y,z: y > 1.40 and z > -0.005 and abs(x) < 0.22)
        pelvis_detail_mask = spatial_mask(positions, lambda x,y,z: 0.77 < y < 1.01 and z > -0.035 and abs(x) < 0.13)
        positions = suppress_surface_detail(positions, chest_detail_mask, 0.18, tris, 6)
        positions = suppress_surface_detail(positions, face_detail_mask, 0.08, tris, 5)
        positions = suppress_surface_detail(positions, pelvis_detail_mask, 0.18, tris, 6)
        positions = smooth_positions(positions, tris, set(range(len(positions))), 1, 0.055)


    nacc = [[0.0,0.0,0.0] for _ in positions]
    for a,b,c in tris:
        pa,pb,pc = positions[a],positions[b],positions[c]
        n = cross(sub(pb,pa), sub(pc,pa))
        for idx in (a,b,c):
            nacc[idx][0] += n[0]; nacc[idx][1] += n[1]; nacc[idx][2] += n[2]
    normals = [norm(tuple(n)) for n in nacc]

    rig = json.load(open(require_source(source_dir, 'default.mhskel'), 'r', encoding='utf-8'))
    weights_data = json.load(open(require_source(source_dir, 'default_weights.mhw'), 'r', encoding='utf-8'))['weights']
    bones = rig['bones']
    for src,_ in RETAINED:
        if src not in bones: fail('missing retained bone '+src)
        if src not in weights_data: fail('missing weights for retained bone '+src)

    retained_sources = {src for src,_ in RETAINED}
    def nearest_retained(bone):
        cur, seen = bone, set()
        while cur is not None and cur not in seen:
            if cur in retained_sources: return cur
            seen.add(cur)
            cur = bones.get(cur, {}).get('parent')
        return 'root'

    parent_src = {}
    for src,_ in RETAINED:
        if src == 'root': parent_src[src] = None
        else:
            p = bones[src]['parent']
            while p is not None and p not in retained_sources:
                p = bones.get(p, {}).get('parent')
            if p is None: fail('no retained ancestor for '+src)
            parent_src[src] = p

    pivots = {}
    for src,_ in RETAINED:
        joint_name = bones[src]['head']
        ids = rig['joints'].get(joint_name)
        if not ids: fail('missing joint vertices for '+joint_name)
        raw = [verts[i] for i in ids]
        mp = [sum(p[j] for p in raw)/len(raw) for j in range(3)]
        pivots[src] = xform(mp)

    vcount = len(positions)
    acc = [defaultdict(float) for _ in range(vcount)]
    for src, entries in weights_data.items():
        if src not in bones: fail('weight bone missing from rig: '+src)
        dst = nearest_retained(src)
        for vi,w in entries:
            if vi in remap: acc[remap[vi]][dst] += float(w)

    joint_order = [src for src,_ in RETAINED]
    joint_index = {src:i for i,src in enumerate(joint_order)}
    joints_arr = bytearray(); weights_arr = bytearray(); unweighted = 0
    for vi in range(vcount):
        strongest = sorted(acc[vi].items(), key=lambda kv: kv[1], reverse=True)[:4]
        strongest = [(j,w) for j,w in strongest if w > 0]
        total = sum(w for _,w in strongest)
        if total <= 1e-8:
            unweighted += 1
            strongest, total = [('root',1.0)], 1.0
        strongest += [('root',0.0)] * (4-len(strongest))
        for j,w in strongest: joints_arr.append(joint_index[j])
        for j,w in strongest: weights_arr += struct.pack('<f', w/total)
    if unweighted: fail('%d body vertices have no skin weights' % unweighted)
    if pivots['head'][1] < 1.25 or pivots['foot.L'][1] > 0.35: fail('implausible head/foot pivot heights')
    if not (pivots['upperarm01.L'][0] > 0 and pivots['upperarm01.R'][0] < 0): fail('left/right arm pivots do not straddle the spine')

    binbuf = bytearray(); views = []; accessors = []
    def add_view(data, target=None):
        while len(binbuf) % 4: binbuf.append(0)
        start = len(binbuf); binbuf.extend(data)
        view = {'buffer':0,'byteOffset':start,'byteLength':len(data)}
        if target: view['target'] = target
        views.append(view)
        return len(views)-1

    def add_accessor(data, comp, count, type_, target, minv=None, maxv=None):
        a = {'bufferView':add_view(data, target),'byteOffset':0,'componentType':comp,'count':count,'type':type_}
        if minv is not None: a['min']=minv
        if maxv is not None: a['max']=maxv
        accessors.append(a)
        return len(accessors)-1

    def pack_floats(vals): return b''.join(struct.pack('<f', x) for x in vals)

    pos_flat = [x for p in positions for x in p]
    nor_flat = [x for n in normals for x in n]
    idx_flat = [i for t in tris for i in t]
    pos_acc = add_accessor(pack_floats(pos_flat), 5126, vcount, 'VEC3', 34962,
                           [min(p[j] for p in positions) for j in range(3)],
                           [max(p[j] for p in positions) for j in range(3)])
    nor_acc = add_accessor(pack_floats(nor_flat), 5126, vcount, 'VEC3', 34962)
    joint_acc = add_accessor(bytes(joints_arr), 5121, vcount, 'VEC4', 34962)
    weight_acc = add_accessor(bytes(weights_arr), 5126, vcount, 'VEC4', 34962)
    idx_acc = add_accessor(b''.join(struct.pack('<H', i) for i in idx_flat), 5123, len(idx_flat), 'SCALAR', 34963)

    ibm_floats = []
    for src in joint_order:
        px,py,pz = pivots[src]
        ibm_floats.extend([1,0,0,0, 0,1,0,0, 0,0,1,0, -px,-py,-pz,1])
    ibm_acc = add_accessor(pack_floats(ibm_floats), 5126, len(joint_order), 'MAT4', None)

    node_indices = {src:i+1 for i,src in enumerate(joint_order)}
    nodes = [{'name':'figure_mesh','mesh':0,'skin':0}]
    children_of = defaultdict(list)
    for src in joint_order:
        p = parent_src[src]
        if p is not None: children_of[p].append(node_indices[src])
    for src,friendly in RETAINED:
        node = {'name':friendly}
        p = parent_src[src]
        if p is None:
            node['translation'] = list(pivots[src])
        else:
            node['translation'] = [pivots[src][0]-pivots[p][0], pivots[src][1]-pivots[p][1], pivots[src][2]-pivots[p][2]]
        if children_of[src]: node['children'] = sorted(children_of[src])
        nodes.append(node)

    gltf = {
        'asset': {'version':'2.0', 'generator':'Poser3D MakeHuman CC0 offline asset builder', 'copyright':'MakeHuman base mesh, rig and weights CC0'},
        'scene':0,
        'scenes':[{'nodes':[0,node_indices['root']]}],
        'nodes':nodes,
        'meshes':[{'name':mesh_name,'primitives':[{
            'attributes':{'POSITION':pos_acc,'NORMAL':nor_acc,'JOINTS_0':joint_acc,'WEIGHTS_0':weight_acc},
            'indices':idx_acc,'material':0,'mode':4}]}],
        'skins':[{'name':'figure_skeleton','inverseBindMatrices':ibm_acc,'skeleton':node_indices['root'],
                  'joints':[node_indices[src] for src in joint_order]}],
        'materials':[{'name':'matte_warm_grey','pbrMetallicRoughness':{
            'baseColorFactor':[0.58,0.54,0.50,1.0],'metallicFactor':0.0,'roughnessFactor':0.82},'doubleSided':False}],
        'accessors':accessors,
        'bufferViews':views,
        'buffers':[{'byteLength':len(binbuf)}]
    }

    js = json.dumps(gltf, separators=(',',':')).encode('utf-8')
    while len(js)%4: js += b' '
    while len(binbuf)%4: binbuf.append(0)
    total = 12 + 8+len(js) + 8+len(binbuf)
    with open(OUT,'wb') as f:
        f.write(struct.pack('<III',0x46546C67,2,total))
        f.write(struct.pack('<II',len(js),0x4E4F534A)); f.write(js)
        f.write(struct.pack('<II',len(binbuf),0x004E4942)); f.write(binbuf)

    return {
            'out': OUT,
            'bytes': os.path.getsize(OUT),
            'vertices': vcount,
            'triangles': len(tris),
            'joints': len(joint_order),
            'scale': scale,
            'source_height': maxy-miny,
            'sha256': hashlib.sha256(open(OUT,'rb').read()).hexdigest(),
        }

def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-dir', required=True, help='Directory containing pinned MakeHuman source files')
    parser.add_argument('--output-dir', default=str(Path(__file__).resolve().parents[1] / 'assets' / 'characters'))
    return parser.parse_args()


def main():
    args = parse_args()
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    results = []
    for sex in ('female', 'male'):
        for finish in ('stylized', 'realistic'):
            name = 'body_' + sex + ('' if finish == 'stylized' else '_realistic') + '.glb'
            results.append(build_one(sex, finish, args.source_dir, output_dir / name))
    results.append(build_one('child', 'stylized', args.source_dir, output_dir / 'body_child.glb'))
    print(json.dumps({'built': results}, indent=2))


if __name__ == '__main__':
    main()
