"""Builds the 3D anatomy models of the simulations (simulyatsiya/assets/models/*.js).

The site does not need this script: the finished models are in git. Run it only to
change a model or to add a body region. It needs a few packages that are not in
requirements.txt, and the source anatomy (CC BY 4.0, see assets/models/LICENSE.md):

    npm pack abussola-med-models@1.2.0 && tar -xzf abussola-med-models-1.2.0.tgz
    pip install numpy scipy trimesh fast-simplification shapely mapbox-earcut meshoptimizer Pillow networkx
    python simulyatsiya/tools/build_models.py package            # all regions
    python simulyatsiya/tools/build_models.py package qol yelka  # only these

A region is a function decorated with @region. It works in the source's body frame
(metres; x = the body's left, y = up, z = front) and names a local frame for the
page: millimetres, origin at the injection site, x right, y up, z towards the viewer.
"""
import base64
import io
import json
import struct
import sys
from pathlib import Path

import fast_simplification
import mapbox_earcut
import numpy as np
import trimesh
from meshoptimizer import decode_index_buffer, decode_vertex_buffer
from PIL import Image
from scipy.interpolate import CubicSpline
from scipy.ndimage import gaussian_filter
from scipy.spatial import cKDTree
from shapely.geometry import MultiPoint

OUT = Path(__file__).resolve().parent.parent / 'assets' / 'models'
REGIONS = {}


def region(build):
    REGIONS[build.__name__] = build
    return build


# ---------------------------------------------------------------- source files

class Source:
    """The anatomy package: `skin()` and every structure by its English name."""

    def __init__(self, package):
        self.package = Path(package)
        self.cache = {}

    def _glb(self, name):
        if name not in self.cache:
            raw = (self.package / f'{name}.glb').read_bytes()
            size = struct.unpack_from('<I', raw, 12)[0]
            self.cache[name] = json.loads(raw[20:20 + size]), raw[28 + size:]
        return self.cache[name]

    def _accessor(self, name, index):
        doc, blob = self._glb(name)
        acc = doc['accessors'][index]
        key = (name, 'view', acc['bufferView'])
        if key not in self.cache:
            ext = doc['bufferViews'][acc['bufferView']]['extensions']['EXT_meshopt_compression']
            start = ext.get('byteOffset', 0)
            packed = np.frombuffer(blob[start:start + ext['byteLength']], np.uint8)
            decode = decode_index_buffer if ext['mode'] == 'TRIANGLES' else decode_vertex_buffer
            data = np.ascontiguousarray(decode(ext['count'], ext['byteStride'], packed)).view(np.uint8)
            self.cache[key] = data.reshape(-1), ext['byteStride']
        data, stride = self.cache[key]
        kind = {5120: 'i1', 5121: 'u1', 5122: '<i2', 5123: '<u2', 5125: '<u4', 5126: '<f4'}[acc['componentType']]
        width = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[acc['type']]
        count, start = acc['count'], acc.get('byteOffset', 0)
        rows = data[start:start + (count - 1) * stride + width * np.dtype(kind).itemsize]
        table = np.lib.stride_tricks.as_strided(rows, (count, width * np.dtype(kind).itemsize), (stride, 1))
        values = np.ascontiguousarray(table).view(kind).reshape(count, width)
        if acc.get('normalized'):
            values = np.maximum(values / np.iinfo(np.dtype(kind)).max, -1)
        return values

    def _mesh(self, name, node_name):
        """(vertices in metres, faces, part ids or None, extras) of the named node."""
        doc, _ = self._glb(name)

        def find(index, shift, scale):
            node = doc['nodes'][index]
            shift = shift + scale * np.array(node.get('translation', [0, 0, 0]), float)
            scale = scale * np.array(node.get('scale', [1, 1, 1]), float)
            for child in node.get('children', []) if node_name in (node.get('name'), None) else []:
                if 'mesh' in doc['nodes'][child]:
                    return find(child, shift, scale)
            return node, shift, scale

        index = next(i for i, n in enumerate(doc['nodes']) if n.get('name') == node_name)
        node, shift, scale = find(index, np.zeros(3), np.ones(3)) if 'mesh' not in doc['nodes'][index] \
            else (doc['nodes'][index], np.array(doc['nodes'][index].get('translation', [0, 0, 0]), float),
                  np.array(doc['nodes'][index].get('scale', [1, 1, 1]), float))
        prim = doc['meshes'][node['mesh']]['primitives'][0]
        vertices = self._accessor(name, prim['attributes']['POSITION']) * scale + shift
        faces = self._accessor(name, prim['indices']).astype(np.int64).reshape(-1, 3)
        ids = self._accessor(name, prim['attributes']['_PART'])[:, 0] if '_PART' in prim['attributes'] else None
        extras = node.get('extras') or doc['meshes'][node['mesh']].get('extras') or {}
        return vertices, faces, ids, extras

    def group(self, name):
        """A whole group of the simple model, e.g. 'skin' or 'ribs_l'."""
        v, f, _, _ = self._mesh('models/anatomy-male', name)
        return v, f

    def part(self, system, label):
        """One structure of the detailed model, e.g. ('vessels', 'Right cephalic vein')."""
        catalog = json.loads((self.package / 'detail' / f'{system}-catalog.json').read_text())
        catalog = catalog if isinstance(catalog, list) else next(v for v in catalog.values() if isinstance(v, list))
        key = next(item['key'] for item in catalog if item['label'].lower() == label.lower())
        if system == 'skeleton':
            v, f, _, _ = self._mesh('detail/skeleton-male', key)
            return v, f
        v, f, ids, extras = self._mesh(f'detail/{system}-male', system)
        names = [p if isinstance(p, str) else p['key'] for p in extras['parts']]
        return compact(v, f[ids[f[:, 0]] == names.index(key)])


# ------------------------------------------------------------- mesh operations

def compact(v, f):
    used, inverse = np.unique(f, return_inverse=True)
    return v[used], inverse.reshape(-1, 3)


def join(*meshes):
    vs, fs, n = [], [], 0
    for v, f in meshes:
        vs.append(v)
        fs.append(f + n)
        n += len(v)
    return np.concatenate(vs), np.concatenate(fs)


def weld(v, f, digits=6):
    _, first, inverse = np.unique(np.round(v, digits), axis=0, return_index=True, return_inverse=True)
    f = inverse.reshape(-1)[f]
    f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]
    return compact(v[first], f)


def component(v, f, point):
    """The connected piece of the mesh that is nearest to the point."""
    labels = trimesh.graph.connected_component_labels(trimesh.graph.face_adjacency(f), node_count=len(f))
    nearest = np.argmin(np.linalg.norm(v[f].mean(1) - point, axis=1))
    return compact(v, f[labels == labels[nearest]])


def cut(v, f, normal, point, cap=False):
    """Keeps the part in front of the plane; cap=True closes the opening."""
    normal = np.array(normal, float) / np.linalg.norm(normal)
    point = np.array(point, float)
    side = (v - point) @ normal
    if side.min() >= 0 or not len(f):
        return v, f
    v, f = trimesh.intersections.slice_faces_plane(v, f, normal, point)[:2]
    if not len(f):
        return v, f
    v, f = weld(v, f, 4)
    return join((v, f), *caps(v, f, normal, point)) if cap else (v, f)


def outlines(v, f, normal, point):
    """The mesh's edges on the plane, chained: [(vertex ids, closed?)]."""
    edges = np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])
    _, first, count = np.unique(np.sort(edges, 1), axis=0, return_index=True, return_counts=True)
    edges = edges[first[count == 1]]
    edges = edges[(np.abs((v - point) @ normal) < 1e-2)[edges].all(1)]
    following = dict(edges.tolist())
    found = []
    for start in [a for a in following if a not in set(following.values())] + list(following):
        chain, at = [start], following.pop(start, None)
        while at is not None and at != start:
            chain.append(at)
            at = following.pop(at, None)
        if len(chain) > 2:
            found.append((chain, at == start))
    return found


def loops(v, f, normal, point):
    return [chain for chain, closed in outlines(v, f, normal, point) if closed]


def caps(v, f, normal, point):
    """Flat lids for the openings the plane left (one mesh per opening)."""
    a = np.cross(normal, [0, 0, 1] if abs(normal[2]) < .9 else [1, 0, 0])
    a /= np.linalg.norm(a)
    b = np.cross(normal, a)
    lids = []
    for loop in loops(v, f, normal, point):
        ring = v[loop]
        flat = np.stack([ring @ a, ring @ b], 1)
        faces = mapbox_earcut.triangulate_float64(flat, np.array([len(flat)], np.uint32)).reshape(-1, 3).astype(int)
        if not len(faces):
            continue
        tri = ring[faces]
        facing = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]).sum(0) @ normal
        lids.append((ring, faces[:, ::-1] if facing > 0 else faces))
    return lids


def normals(v, f):
    return np.asarray(trimesh.Trimesh(v, f, process=False).vertex_normals)


def smooth(v, f, rounds=10):
    mesh = trimesh.Trimesh(v, f, process=False)
    return np.asarray(trimesh.smoothing.filter_taubin(mesh, lamb=.5, nu=.53, iterations=rounds).vertices), f


def refine(v, f, levels=2):
    """Loop subdivision: turns the coarse source skin into a smooth surface."""
    v, f = trimesh.remesh.subdivide_loop(v, f, iterations=levels)
    return np.asarray(v), np.asarray(f)


def simplify(v, f, triangles):
    if len(f) <= triangles:
        return v, f
    v, f = fast_simplification.simplify(v.astype(np.float32), f.astype(np.int32), target_count=int(triangles))
    return weld(v.astype(float), f.astype(np.int64), 3)


def spline(points, step=4.0):
    points = np.array(points, float)
    at = np.r_[0, np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))]
    return CubicSpline(at, points)(np.linspace(0, at[-1], max(3, int(at[-1] / step))))


def tube(path, radius, sides=10, closed=False):
    """A round tube along the path; radius may be a list (one per path point)."""
    path = np.asarray(path, float)
    n = len(path)
    radius = np.broadcast_to(np.asarray(radius, float), (n,))
    ahead = np.roll(path, -1, 0) - np.roll(path, 1, 0) if closed else np.gradient(path, axis=0)
    ahead /= np.linalg.norm(ahead, axis=1, keepdims=True)
    side = np.cross(ahead[0], [0, 0, 1] if abs(ahead[0][2]) < .8 else [1, 0, 0])
    rings = []
    for i in range(n):
        side = side - ahead[i] * (side @ ahead[i])
        side /= np.linalg.norm(side)
        other = np.cross(ahead[i], side)
        turn = np.linspace(0, 2 * np.pi, sides, endpoint=False)[:, None]
        rings.append(path[i] + radius[i] * (np.cos(turn) * side + np.sin(turn) * other))
    v = np.concatenate(rings)
    faces = []
    for i in range(n if closed else n - 1):
        j = (i + 1) % n
        shift = 0
        if closed and j == 0:      # the frame turns along the loop: join the ends at the nearest corner
            shift = int(np.argmin(np.linalg.norm(rings[0] - rings[i][0], axis=1)))
        for k in range(sides):
            a, b = i * sides + k, i * sides + (k + 1) % sides
            c, d = j * sides + (k + shift) % sides, j * sides + (k + 1 + shift) % sides
            faces += [[a, b, c], [b, d, c]]
    if not closed:
        for ring, flip in ((0, True), (n - 1, False)):
            centre = len(v)
            v = np.vstack([v, path[ring]])
            for k in range(sides):
                a, b = ring * sides + k, ring * sides + (k + 1) % sides
                faces.append([centre, b, a] if flip else [centre, a, b])
    f = np.array(faces)
    volume = np.einsum('ij,ij->', v[f[:, 0]], np.cross(v[f[:, 1]], v[f[:, 2]]))
    return v, f if volume > 0 else f[:, ::-1]


def even(path, count, closed=True):
    """The path resampled to `count` evenly spaced points."""
    if closed:
        path = np.vstack([path, path[:1]])
    at = np.r_[0, np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))]
    where = np.linspace(0, at[-1], count, endpoint=not closed)
    return np.stack([np.interp(where, at, path[:, k]) for k in range(3)], 1)


def sheet(rows):
    """A surface through a grid of points (rows of equal length), facing +z."""
    rows = np.array(rows, float)
    r, c = rows.shape[:2]
    k = (np.arange(r - 1)[:, None] * c + np.arange(c - 1)).reshape(-1)
    return rows.reshape(-1, 3), np.concatenate([np.stack([k, k + 1, k + c], 1), np.stack([k + 1, k + c + 1, k + c], 1)])


def front_of(meshes, x, y):
    """How far forward (z) the surfaces reach at each point (x, y); nan where there is nothing."""
    tri = np.concatenate([v[f] for v, f in meshes])
    a, b, c = tri[:, 0], tri[:, 1], tri[:, 2]
    area = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
    a, b, c, area = (part[area > 1e-6] for part in (a, b, c, area))         # only what faces the viewer
    height = np.full(len(x), np.nan)
    for i, (px, py) in enumerate(zip(x, y)):
        u = ((b[:, 0] - px) * (c[:, 1] - py) - (b[:, 1] - py) * (c[:, 0] - px)) / area
        v = ((c[:, 0] - px) * (a[:, 1] - py) - (c[:, 1] - py) * (a[:, 0] - px)) / area
        over = (u > -1e-6) & (v > -1e-6) & (u + v < 1 + 1e-6)
        if over.any():
            height[i] = (u * a[:, 2] + v * b[:, 2] + (1 - u - v) * c[:, 2])[over].max()
    return height


def ribbon(meshes, path, width, above=.5, columns=5):
    """A flat strip of tendon on the front of the meshes, along a path [(x, y), ...]; `width`: mm, or one for each point."""
    path = np.array(path, float)
    along = np.gradient(path, axis=0)
    aside = np.stack([-along[:, 1], along[:, 0]], 1) / np.linalg.norm(along, axis=1)[:, None]
    share = np.linspace(.5, -.5, columns)
    spots = path[:, None] + aside[:, None] * share[None, :, None] * np.broadcast_to(width, len(path))[:, None, None]
    height = front_of(meshes, *spots.reshape(-1, 2).T).reshape(spots.shape[:2])
    for row in height:                                  # bridge the gaps (between the two sides, at the edges)
        known = ~np.isnan(row)
        row[~known] = np.interp(share[~known][::-1], share[known][::-1], row[known][::-1])[::-1] if known.any() else np.nan
    empty = np.isnan(height[:, 0])
    spots, height = spots[~empty], height[~empty]
    height = np.maximum(gaussian_filter(height, (1.5, .7), mode='nearest'), height - .2) + above
    v, f = sheet(np.dstack([spots, height]))
    facing = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])[:, 2].sum()
    return v, f if facing > 0 else f[:, ::-1]


def folds(v, size=2.0, seed=0):
    """A soft, cloth-like height for every point."""
    rng = np.random.default_rng(seed)
    height = np.zeros(len(v))
    for length, weight in ((46, .55), (27, .3), (15, .15)):
        for _ in range(3):
            wave = rng.normal(size=3)
            wave *= 2 * np.pi / length / np.linalg.norm(wave)
            height += weight * np.sin(v @ wave + rng.uniform(0, 6.28))
    return size * height / 3 ** .5


def garment(v, f, planes, offset=5.0, wrinkles=1.6, hem=2.8, triangles=5000, seed=1, snug=1):
    """Cloth over the skin in front of all planes [(normal, point)]; hemmed along the first one, close to the skin along the first `snug`."""
    planes = [(np.array(n, float) / np.linalg.norm(n), np.array(p, float)) for n, p in planes]
    loose = np.clip(np.min([(v - p) @ n for n, p in planes[:snug]], axis=0) / 35, 0, 1)
    cloth = v + normals(v, f) * (1.6 + loose * (offset - 1.6 + folds(v, wrinkles, seed)))[:, None], f
    pieces = []
    for k, (normal, point) in enumerate(planes):
        cloth = cut(*cloth, normal, point, cap=k > 0)
        if k == 0:
            for chain, closed in outlines(*cloth, normal, point):
                path = cloth[0][chain]
                path = path[np.all([(path - q) @ n > 0 for n, q in planes[1:]], axis=0)]
                if len(path) > 20:
                    pieces.append(tube(even(path, 90, closed), hem, 8, closed=closed))
    return [simplify(*cloth, triangles), *pieces]


def section(v, f, normal, point):
    """The longest outline of the mesh on the plane, as a closed ring of points."""
    normal = np.array(normal, float) / np.linalg.norm(normal)
    v, f = cut(v, f, normal, point)
    return max((v[loop] for loop in loops(v, f, normal, np.array(point, float))), key=len)


def hull(ring):
    """The ring's convex outline seen along y (cloth does not follow hollows)."""
    flat = np.array(MultiPoint(ring[:, [0, 2]]).convex_hull.buffer(1, 24).exterior.coords)[:-1]
    return np.stack([flat[:, 0], np.full(len(flat), ring[:, 1].mean()), flat[:, 1]], 1)


def drape(ring, axis, length, offset=5.0, spread=5.0, hem=3.4, wrinkles=2.4, rows=12, columns=96, seed=1):
    """Cloth that starts at the ring and runs along the axis: a sleeve, a gown or a sheet over a cut end."""
    axis = np.array(axis, float) / np.linalg.norm(axis)
    ring = even(ring, columns)
    out = ring - ring.mean(0)
    out -= np.outer(out @ axis, axis)
    out /= np.linalg.norm(out, axis=1, keepdims=True)
    layers = []
    for r in range(rows):
        t = r / (rows - 1)
        base = ring + axis * length * t
        height = folds(base * (1 - .7 * np.abs(axis)), wrinkles, seed) * min(1, .35 + 2 * t)
        layers.append(base + out * (offset + spread * t + height)[:, None])
    layers.append(layers[-1] * .985 + layers[-1].mean(0) * .015 + axis * 3)       # a soft edge before the lid
    v = np.vstack([*layers, layers[-1].mean(0)])
    k = np.arange(columns)
    k1 = (k + 1) % columns
    faces = [np.stack([r * columns + k, r * columns + k1, (r + 1) * columns + k], 1) for r in range(rows)]
    faces += [np.stack([r * columns + k1, (r + 1) * columns + k1, (r + 1) * columns + k], 1) for r in range(rows)]
    faces.append(np.stack([rows * columns + k, rows * columns + k1, np.full(columns, len(v) - 1)], 1))
    f = np.concatenate(faces)
    if (normals(v, f)[:columns * rows] * np.tile(out, (rows, 1))).sum() < 0:
        f = f[:, ::-1]
    return join((v, f), tube(ring + out * hem * .8, hem, 8, closed=True))


def pad(width, low, high, level, middle=0.0, depth=46.0, round_=15.0):
    """A padded support under the patient; level(y) is the height of its top."""
    def grid(a, b):
        edge = round_ * (1 - np.cos(np.linspace(0, np.pi / 2, 7)))
        return np.r_[a, a + edge, np.linspace(a + round_, b - round_, 24)[1:-1], b - edge[::-1], b]

    def fall(at, a, b):
        near = np.clip(round_ - np.minimum(at - a, b - at), 0, round_)
        return round_ - np.sqrt(round_ ** 2 - near ** 2)

    xs, ys = grid(middle - width / 2, middle + width / 2), grid(low, high)
    x, y = np.meshgrid(xs, ys)
    z = level(y) - np.hypot(fall(x, xs[0], xs[-1]), fall(y, ys[0], ys[-1])).clip(0, round_)
    z[[0, -1]] -= depth
    z[:, [0, -1]] = np.minimum(z[:, [0, -1]], (level(y) - round_ - depth)[:, [0, -1]])
    return sheet(np.stack([x, y, z], 2))


def strap(v, f, axis, point, width=24.0, thickness=2.6, offset=.6, columns=96, rows=7):
    """A band that follows the skin around a limb (the tourniquet)."""
    axis, point = np.array(axis, float) / np.linalg.norm(axis), np.array(point, float)
    side = np.cross(axis, [0, 0, 1])
    front = np.cross(side, axis)
    turn = np.linspace(0, 2 * np.pi, columns, endpoint=False)
    layers = []
    for shift in np.linspace(-width / 2, width / 2, rows):
        ring = section(v, f, axis, point + axis * shift)
        middle = ring.mean(0)
        angle = np.arctan2((ring - middle) @ front, (ring - middle) @ side)
        order = np.argsort(angle)
        reach = np.linalg.norm(ring - middle, axis=1)[order]
        reach = np.interp(turn, angle[order], reach, period=2 * np.pi)
        ray = np.outer(np.cos(turn), side) + np.outer(np.sin(turn), front)
        layers.append((middle, reach, ray))
    profile = [(k, offset) for k in range(rows)]
    profile = [(0, offset)] + [(k, offset + thickness) for k in range(rows)] + [(rows - 1, offset)]
    rings = [layers[k][0] + layers[k][2] * (layers[k][1] + lift)[:, None] for k, lift in profile]
    v = np.concatenate(rings)
    k, n = np.arange(columns), len(rings)
    k1 = (k + 1) % columns
    f = np.concatenate([x for r in range(n) for x in (
        np.stack([r * columns + k, r * columns + k1, (r + 1) % n * columns + k], 1),
        np.stack([r * columns + k1, (r + 1) % n * columns + k1, (r + 1) % n * columns + k], 1))])
    volume = np.einsum('ij,ij->', v[f[:, 0]], np.cross(v[f[:, 1]], v[f[:, 2]]))
    return v, f if volume > 0 else f[:, ::-1]


# --------------------------------------------------------------------- a region

class Model:
    """Collects the parts of one region in its local frame (mm)."""

    def __init__(self, source, origin, axes):
        self.source = source
        self.origin = np.array(origin, float)
        self.axes = np.array(axes, float)          # rows: local x, y, z in the body frame
        self.parts, self.extra, self.skin_tree = [], {}, None

    def local(self, points):
        return (np.atleast_2d(np.asarray(points, float)) - self.origin) @ self.axes.T * 1000

    def body_skin(self, planes, seed, levels=2, rounds=12):
        """The smooth, closed skin in front of the planes (body frame, metres), as one piece near the seed."""
        v, f = self.source.group('skin')
        v, f = weld(self.local(v), f, 3)
        for normal, point in planes:
            v, f = cut(v, f, self.axes @ np.array(normal, float), self.local(point)[0], cap=True)
        v, f = refine(*component(v, f, self.local(seed)[0]), levels)
        return smooth(v, f, rounds)

    def rest_on_skin(self, v):
        """Moves the local origin to the skin surface in front of it; returns the shifted skin."""
        near = v[np.hypot(v[:, 0], v[:, 1]) < 5]
        height = near[near[:, 2] > near[:, 2].max() - 15][:, 2].mean()
        self.origin = self.origin + self.axes[2] * height / 1000
        return v - [0, 0, height]

    def set_skin(self, v, f, triangles, name='teri'):
        self.skin_tree = cKDTree(v), v, normals(v, f)
        self.add(name, 'skin', v, f, triangles)

    def add(self, name, kind, v, f, triangles=None, **info):
        if triangles:
            v, f = simplify(v, f, triangles)
        if len(f):
            self.parts.append({'name': name, 'kind': kind, 'v': v, 'f': f, **info})

    def under_skin(self, v, depth):
        """Pushes points that are closer to the skin than `depth` (or outside it) inwards."""
        tree, skin, up = self.skin_tree
        _, near = tree.query(v)
        away = skin[near] - v
        gap = np.einsum('ij,ij->i', away, up[near])
        aside = np.linalg.norm(away - gap[:, None] * up[near], axis=1)      # large beyond the skin's cut edge
        return v - up[near] * (np.clip(depth - gap, 0, 12) * np.clip(1.5 - aside / 6, 0, 1))[:, None]

    def lift(self, v, depth):
        """Brings a superficial vein up to `depth` under the skin, keeping its round shape."""
        tree, skin, up = self.skin_tree
        _, near = tree.query(v)
        shift = up[near] * (np.einsum('ij,ij->i', skin[near] - v, up[near]) - depth)[:, None]
        for reach in (6, 12):
            around = cKDTree(v).query_ball_point(v, reach)
            shift = np.array([shift[k].mean(0) for k in around])
        return v + shift

    def structure(self, name, kind, items, triangles, planes=(), depth=2.0, blur=0, crumbs=0.0, lift=None):
        """Adds one or more source structures as a single named part, cut by local planes.

        `lift`: the depth of a superficial vein's middle. `crumbs`: drops pieces smaller than this share of a structure (left over from a cut)."""
        meshes = []
        for item in items:
            v, f = self.source.group(item) if isinstance(item, str) else self.source.part(*item)
            v, f = weld(self.local(v), f, 3)
            for normal, point in planes:
                v, f = cut(v, f, normal, point, cap=True)
                if not len(f):
                    break
            if len(f) and crumbs:
                label = trimesh.graph.connected_component_labels(trimesh.graph.face_adjacency(f), node_count=len(f))
                v, f = compact(v, f[np.bincount(label)[label] > crumbs * len(f)])
            if len(f):
                meshes.append((v, f))
        if not meshes:
            return
        total = sum(len(f) for _, f in meshes)
        meshes = [simplify(v, f, max(60, triangles * len(f) / total)) for v, f in meshes]
        v, f = join(*meshes)
        if blur:
            v, f = smooth(v, f, blur)
        if lift:
            v = self.lift(v, lift)
        self.add(name, kind, self.under_skin(v, depth) if self.skin_tree else v, f)

    def nerve(self, name, points, radius, planes=(), sides=9):
        """A nerve modelled along its landmarks (the source has no limb nerves). Points: body frame."""
        path = spline(self.local(points))
        v, f = tube(path, radius, sides)
        for normal, point in planes:
            v, f = cut(v, f, normal, point, cap=True)
        self.add(name, 'nerve', v, f)

    def vein_map(self, names, box, pixel=.5, deepest=10.0, blur=1.1):
        """Where veins shine through the skin, seen from the front: a small grey image."""
        x0, y0, x1, y1 = box
        shape = int((y1 - y0) / pixel), int((x1 - x0) / pixel)

        def height(v, f, count):
            points, _ = trimesh.sample.sample_surface(trimesh.Trimesh(v, f, process=False), count, seed=1)
            grid = np.full(shape, -1e3)
            row, column = ((y1 - points[:, 1]) / pixel).astype(int), ((points[:, 0] - x0) / pixel).astype(int)
            ok = (row >= 0) & (row < shape[0]) & (column >= 0) & (column < shape[1])
            np.maximum.at(grid, (row[ok], column[ok]), points[ok, 2])
            return grid

        veins = join(*[(p['v'], p['f']) for p in self.parts if p['name'] in names])
        skin = next(p for p in self.parts if p['kind'] == 'skin')
        front, vein = height(skin['v'], skin['f'], 1_500_000), height(*veins, 900_000)
        seen = np.where(vein > -900, np.clip((deepest - (front - vein)) / (deepest - 2), 0, 1), 0)
        image = gaussian_filter(seen, blur / pixel)
        image = Image.fromarray((np.clip(image / max(image.max(), 1e-6), 0, 1) * 255).astype(np.uint8), 'L')
        data = io.BytesIO()
        image.save(data, 'WEBP', quality=70)
        self.extra['veins'] = {'box': [x0, y0, x1, y1],
                               'src': 'data:image/webp;base64,' + base64.b64encode(data.getvalue()).decode()}

    def save(self, name):
        blob, table = bytearray(), []
        for part in self.parts:
            v, f = part['v'], part['f'].astype(np.int64)
            low, size = v.min(0), np.maximum(np.ptp(v, axis=0), 1e-6)
            grid = np.round((v - low) / size * 16383).astype(np.int64)
            f, order = by_first_use(f, len(grid))
            grid = grid[order]
            entry = {k: part[k] for k in part if k not in 'vf'}
            entry.update(box=[round(float(x), 3) for x in (*low, *size)], v=len(grid), t=len(f), at=len(blob))
            blob += varints(zigzag(np.diff(grid, axis=0, prepend=np.zeros((1, 3), int)).T.reshape(-1)))
            blob += varints(high_water(f.reshape(-1)))
            table.append(entry)
        body = {'parts': table, **self.extra}
        OUT.mkdir(parents=True, exist_ok=True)
        text = ('// Generated by simulyatsiya/tools/build_models.py. Anatomy: BodyParts3D (c) DBCLS, CC BY 4.0; see LICENSE.md.\n'
                f'export default {json.dumps(body, separators=(",", ":"))};\n'
                f'export const data = "{base64.b64encode(bytes(blob)).decode()}";\n')
        (OUT / f'{name}.js').write_text(text)
        print(f'{name}: {sum(p["t"] for p in table):,} triangles, {len(text) / 1024:.0f} KB', flush=True)


def by_first_use(f, count):
    """Renumbers vertices in the order the triangles use them (packs better)."""
    flat = f.reshape(-1)
    _, first = np.unique(flat, return_index=True)
    order = flat[np.sort(first)]
    new = np.empty(count, np.int64)
    new[order] = np.arange(len(order))
    return new[f], order


def zigzag(x):
    return np.where(x < 0, -2 * x - 1, 2 * x)


def high_water(indices):
    """Index coding: distance back from the next unused vertex (0 = the next new one)."""
    out, top = np.empty(len(indices), np.int64), 0
    for i, index in enumerate(indices.tolist()):
        out[i] = top - index
        if index == top:
            top += 1
    return out


def varints(values):
    out = bytearray()
    for value in values.tolist():
        while value > 127:
            out.append(value & 127 | 128)
            value >>= 7
        out.append(value)
    return out


# ----------------------------------------------------------------- the regions

DOWN, UP = (0, -1, 0), (0, 1, 0)


@region
def qol(source):
    """Right arm, palm up: the cubital fossa (blood sampling). Origin: middle of v. mediana cubiti."""
    tilt = np.radians(8)
    up = np.array([np.sin(tilt), np.cos(tilt), 0])
    m = Model(source, (-.207, 1.114, -.003), [np.cross(up, [0, 0, 1]), up, [0, 0, 1]])
    v, f = m.body_skin([(DOWN, (0, 1.194, 0)), ((-1, 0, 0), (-.13, 0, 0))], seed=(-.4, 1.1, 0))
    v = m.rest_on_skin(v)
    m.set_skin(*cut(v, f, DOWN, (0, 74, 0)), 15000)
    inside = [(DOWN, (0, 112, 0))]

    m.structure('humerus', 'bone', [('skeleton', 'Right humerus')], 1400, inside)
    m.structure('radius', 'bone', [('skeleton', 'Right radius')], 900)
    m.structure('ulna', 'bone', [('skeleton', 'Right ulna')], 900)
    m.structure('manus', 'bone', ['hand_r'], 3200)
    m.structure('m_biceps', 'muscle', [('muscles', 'Long head of right biceps brachii'),
                                       ('muscles', 'Short head of right biceps brachii')], 1500, inside, 5.5)
    for name, labels, triangles in (
            ('m_brachialis', ['Right brachialis'], 900),
            ('m_triceps', ['Long head of right triceps brachii', 'Medial head of right triceps brachii',
                           'Lateral head of right triceps brachii'], 1300),
            ('m_brachioradialis', ['Right brachioradialis'], 800),
            ('m_pronator', ['Humeral head of right pronator teres', 'Ulnar head of right pronator teres'], 700),
            ('m_flexores', ['Right flexor carpi radialis', 'Right palmaris longus',
                            'Humeral head of right flexor carpi ulnaris', 'Ulnar head of right flexor carpi ulnaris'], 2000),
            ('m_extensores', ['Right extensor carpi radialis longus', 'Right extensor carpi radialis brevis',
                              'Right extensor digitorum', 'Right extensor carpi ulnaris', 'Right anconeus'], 2200)):
        m.structure(name, 'muscle', [('muscles', label) for label in labels], triangles, inside, 5.5)
    for name, label, triangles in (('v_mediana_cubiti', 'Right median cubital vein', 550),
                                   ('v_cephalica', 'Right cephalic vein', 1700), ('v_basilica', 'Right basilic vein', 1700),
                                   ('v_antebrachii', 'Right median antebrachial vein', 900)):
        m.structure(name, 'vein', [('vessels', label)], triangles, inside, 2.4, lift=5)
    for name, label, triangles in (('a_brachialis', 'Right brachial artery', 684), ('a_radialis', 'Right radial artery', 900),
                                   ('a_ulnaris', 'Right ulnar artery', 900)):
        m.structure(name, 'artery', [('vessels', label)], triangles, inside, 4)
    m.nerve('n_medianus', [(-.178, 1.265, -.018), (-.179, 1.23, -.016), (-.181, 1.193, -.011), (-.186, 1.16, -.009),
                           (-.192, 1.133, -.011), (-.201, 1.10, -.013), (-.213, 1.06, -.010), (-.222, 1.02, -.001),
                           (-.231, .98, .008), (-.241, .93, .020), (-.249, .885, .031)], 1.9, inside)

    axis = (-.02, 1, -.05)
    m.add('jgut', 'band', *strap(v, f, axis, (0, 53, 0), width=22))
    m.add('yeng', 'cloth', *drape(section(v, f, axis, (0, 70, 0)), axis, 64, offset=3, spread=5, wrinkles=3))
    heights = np.arange(-300, 140, 20)                      # an arm rest that follows the back of the arm
    under = [v[(np.abs(v[:, 1] - y) < 12) & (np.abs(v[:, 0] + 6) < 26)][:, 2] for y in heights]
    known = np.array([len(z) > 0 for z in under])
    level = np.interp(heights, heights[known], [z.min() for z in under if len(z)])
    level = gaussian_filter(level, 3, mode='nearest') + 7
    m.add('tayanch', 'couch', *pad(170, -205, 128, lambda y: np.interp(y, heights, level), middle=-6, depth=30))
    m.vein_map(['v_mediana_cubiti', 'v_cephalica', 'v_basilica', 'v_antebrachii'], (-70, -230, 70, 90))
    return m


@region
def yelka(source):
    """Left shoulder from the side: the deltoid. Origin: middle of the muscle."""
    m = Model(source, (.20, 1.345, -.024), [(0, 0, -1), (0, 1, 0), (1, 0, 0)])
    v, f = m.body_skin([(UP, (0, 1.05, 0)), (DOWN, (0, 1.53, 0)), ((1, 0, 0), (0, 0, 0))], seed=(.5, 1.3, 0))
    v = m.rest_on_skin(v)
    shirt = np.array([0, -.07, -.23]), m.local((.155, 1.235, 0))[0]         # from the neck to the armpit
    beside = np.array([-.19, .098, -1.]), m.local((.1707, 1.345, -.024))[0]  # between the arm and the chest
    ends = [(UP, m.local((0, 1.075, 0))[0]), (DOWN, m.local((0, 1.505, 0))[0]), ((0, 0, 1), m.local((.012, 0, 0))[0])]
    under = shirt[1] + shirt[0] / np.linalg.norm(shirt[0]) * 14
    shoulder = cut(v, f, -shirt[0], under)
    armpit = m.local((0, 1.205, 0))[0]                                     # below it only the arm is bare
    shoulder = weld(*join(cut(*shoulder, UP, armpit), cut(*cut(*shoulder, DOWN, armpit), -beside[0], beside[1])), 3)
    arm = cut(*cut(v, f, shirt[0], under), -beside[0], beside[1])
    whole = weld(*join(shoulder, arm), 3)
    for end in ends:
        whole = cut(*whole, *end, cap=True)
    m.set_skin(*component(*whole, m.local((.3, 1.3, 0))[0]), 15000)
    chest = cut(v, f, *beside, cap=True)
    for part in garment(*chest, [shirt, *ends], offset=4.5, wrinkles=1.8, triangles=5000):
        m.add('koylak', 'cloth', *part)

    inside = [(UP, ends[0][1] + [0, 1.5, 0]), ((0, 0, 1), m.local((.02, 0, 0))[0])]
    m.structure('humerus', 'bone', [('skeleton', 'Left humerus')], 1070, inside)
    m.structure('scapula', 'bone', [('skeleton', 'Left scapula')], 3200, inside)
    m.structure('clavicula', 'bone', [('skeleton', 'Left clavicle')], 900, inside)
    m.structure('costae', 'bone', ['ribs_l'], 3200, inside)
    m.structure('m_deltoideus', 'muscle', [('muscles', f'{part} part of left deltoid') for part in ('Acromial', 'Clavicular', 'Spinal')],
                3200, inside, 3.2)
    for name, labels, triangles in (
            ('m_biceps', ['Long head of left biceps brachii', 'Short head of left biceps brachii'], 1200),
            ('m_brachialis', ['Left brachialis'], 700),
            ('m_triceps', ['Lateral head of left triceps brachii', 'Long head of left triceps brachii',
                           'Medial head of left triceps brachii'], 1500),
            ('m_scapulae', ['Left infraspinatus muscle', 'Left teres minor', 'Left teres major', 'Left supraspinatus'], 1800),
            ('m_pectoralis', ['Clavicular part of left pectoralis major', 'Sternocostal part of left pectoralis major'], 1400),
            ('m_trapezius', ['Descending part of left trapezius', 'Transverse part of left trapezius'], 1200)):
        m.structure(name, 'muscle', [('muscles', label) for label in labels], triangles, inside, 3.2)
    m.structure('v_cephalica', 'vein', [('vessels', 'Left cephalic vein')], 1300, inside, 2.6)
    m.structure('v_axillaris', 'vein', [('vessels', 'Left axillary vein'), ('vessels', 'Left basilic vein')], 1000, inside, 4)
    m.structure('a_brachialis', 'artery', [('vessels', 'Left axillary artery'), ('vessels', 'Left brachial artery')], 900, inside, 4)
    m.structure('a_circumflexa', 'artery', [('vessels', 'Left posterior circumflex humeral artery'),
                                            ('vessels', 'Left deep brachial artery')], 700, inside, 4)
    m.nerve('n_axillaris', [(.139, 1.358, -.010), (.147, 1.361, -.030), (.160, 1.364, -.046), (.178, 1.366, -.050),
                            (.194, 1.368, -.041), (.202, 1.369, -.026), (.202, 1.370, -.012)], 1.9, inside)
    m.nerve('n_radialis', [(.158, 1.335, -.024), (.168, 1.29, -.028), (.175, 1.258, -.037), (.184, 1.236, -.049),
                           (.196, 1.213, -.056), (.209, 1.191, -.056), (.221, 1.171, -.053), (.232, 1.151, -.043),
                           (.237, 1.133, -.028), (.238, 1.113, -.014), (.236, 1.07, -.008)], 2.1, inside)
    return m


@region
def dumba(source):
    """Lower back and buttocks from behind, lying face down. Origin: crossing of the left buttock's quadrants."""
    m = Model(source, (.083, .925, -.10), [(-1, 0, 0), (0, 1, 0), (0, 0, -1)])
    v, f = m.body_skin([(UP, (0, .77, 0)), (DOWN, (0, 1.12, 0))], seed=(0, 1.0, -.5))
    v = m.rest_on_skin(v)
    couch = m.local((0, 0, .002))[0]
    skin = cut(v, f, (0, 0, 1), couch)
    top, bottom = m.local((0, 1.068, 0))[0], m.local((0, .803, 0))[0]
    m.set_skin(*cut(*cut(*skin, DOWN, top + [0, 8, 0]), UP, bottom - [0, 8, 0]), 15000)

    inside = [(DOWN, top + [0, 45, 0]), (UP, bottom - [0, 50, 0]), ((0, 0, 1), couch + [0, 0, 1])]
    m.structure('os_coxae', 'bone', [('skeleton', 'Left hip bone'), ('skeleton', 'Right hip bone')], 4600, inside)
    m.structure('sacrum', 'bone', [('skeleton', 'Sacrum')], 2400, inside)
    m.structure('vertebrae', 'bone', [('skeleton', f'{n} lumbar vertebra') for n in ('Third', 'Fourth', 'Fifth')], 3000, inside)
    m.structure('femur', 'bone', [('skeleton', 'Left femur'), ('skeleton', 'Right femur')], 1500, inside)
    for name, label, triangles in (('m_gluteus_maximus', 'gluteus maximus', 2600), ('m_gluteus_medius', 'gluteus medius', 1500),
                                   ('m_gluteus_minimus', 'gluteus minimus', 700), ('m_piriformis', 'piriformis', 800),
                                   ('m_quadratus', 'quadratus femoris', 500), ('m_gemelli', 'gemellus inferior', 400),
                                   ('m_obturator', 'obturator internus', 700)):
        m.structure(name, 'muscle', [('muscles', f'{side} {label}') for side in ('Left', 'Right')], triangles, inside, 5)
    m.structure('m_hamstrings', 'muscle', [('muscles', x) for side in ('left', 'right') for x in (
        f'Long head of {side} biceps femoris', f'{side} semitendinosus', f'{side} semimembranosus')], 1600, inside, 5)
    for name, label, triangles in (('v_glutea_superior', 'superior gluteal vein', 900), ('v_glutea_inferior', 'inferior gluteal vein', 900)):
        m.structure(name, 'vein', [('vessels', f'{side} {label}') for side in ('Left', 'Right')], triangles,
                    [*inside, ((0, 0, -1), m.local((0, 0, -.098))[0])], 6, crumbs=.2)
    path = [(.040, .930, -.052), (.050, .912, -.062), (.060, .897, -.0715), (.071, .880, -.0785), (.080, .860, -.0765),
            (.086, .840, -.064), (.088, .820, -.056), (.089, .800, -.044), (.090, .775, -.038), (.091, .745, -.033)]
    m.nerve('n_ischiadicus', path, 5.2, inside, 12)
    m.nerve('n_ischiadicus_dex', [(-x, y, z) for x, y, z in path], 5.2, inside, 12)

    for name, ring, axis, length in (('kiyim', section(v, f, UP, top), UP, 46), ('choyshab', hull(section(v, f, DOWN, bottom)), DOWN, 50)):
        m.add(name, 'cloth', *cut(*drape(ring, axis, length, offset=3.5, spread=6), (0, 0, 1), couch))
    # only one side is uncovered: a sheet, tucked in under both hems, that disappears in the anatomy layers
    for part in garment(v, f, [((1, 0, 0), (97, 0, 0)), (DOWN, top + [0, 6, 0]), (UP, bottom - [0, 6, 0]), ((0, 0, 1), couch)],
                        offset=6, wrinkles=2.6, triangles=3000, seed=4, snug=3):
        m.add('parda', 'drape', *part)
    edge = hull(section(v, f, DOWN, bottom)) - [0, 3, 0]                    # closes the gap between the legs under the hem
    k = np.arange(len(edge))
    m.add('parda', 'drape', np.vstack([edge, edge.mean(0)]), np.stack([k, np.roll(k, -1), np.full(len(k), len(k))], 1))
    m.add('kushetka', 'couch', *pad(470, -215, 235, lambda y: np.full_like(y, couch[2] + 2), middle=m.local((0, 0, 0))[0][0]))
    return m


@region
def qorin(source):
    """Abdomen from the front, lying on the back. Origin: the navel."""
    m = Model(source, (0, 1.031, .11), [(1, 0, 0), (0, 1, 0), (0, 0, 1)])
    v, f = m.body_skin([(UP, (0, .90, 0)), (DOWN, (0, 1.194, 0))], seed=(0, 1.05, .5))
    v = m.rest_on_skin(v)
    couch = m.local((0, 0, -.035))[0]
    skin = cut(v, f, (0, 0, 1), couch)
    top, bottom = m.local((0, 1.178, 0))[0], m.local((0, .936, 0))[0]
    m.set_skin(*cut(*cut(*skin, DOWN, top + [0, 8, 0]), UP, bottom - [0, 8, 0]), 15000)

    inside = [(DOWN, top + [0, 38, 0]), (UP, bottom - [0, 30, 0]), ((0, 0, 1), couch + [0, 0, 1])]
    m.structure('costae', 'bone', ['ribs_l', 'ribs_r'], 4200, inside)
    m.structure('os_coxae', 'bone', [('skeleton', 'Left hip bone'), ('skeleton', 'Right hip bone')], 2600, inside)
    spine = ['First lumbar', 'Second lumbar', 'Third lumbar', 'Fourth lumbar', 'Fifth lumbar']
    m.structure('vertebrae', 'bone', [('skeleton', f'{name} vertebra') for name in spine], 3200, inside)
    m.structure('disci', 'bone', [('skeleton', f'Intervertebral disk of {name.lower()} vertebra') for name in spine], 900, inside)
    m.structure('sacrum', 'bone', [('skeleton', 'Sacrum')], 1000, inside, crumbs=.3)
    m.structure('wall', 'muscle', ['abdominal_muscles'], 14000, inside, 10.5)
    wall = m.parts.pop()                                # one sheet in the source: it is divided along the usual borders
    edge = lambda y: np.interp(y, [-120, -60, 0, 80, 190], [38, 56, 69, 77, 74])        # the outer edge of m. rectus abdominis
    bands = [2, 52, 104]                                # its tendons across, from the navel up
    slant = lambda y, share: y + 6 * (share - .5) + 1.6 * np.sin(share * 9 + y)
    straight, oblique = [], []
    for side in (1, -1):
        v1, f1 = compact(wall['v'], wall['f'][(wall['v'][wall['f']][:, :, 0] * side > 1.5).all(1)])
        flat = v1 * [side, 1, 1] - np.stack([edge(v1[:, 1]), 0 * v1[:, 1], 0 * v1[:, 1]], 1)     # the edge becomes the plane x = 0
        for keep, pieces in ((-1, straight), (1, oblique)):
            v2, f2 = cut(flat, f1, (keep, 0, 0), (0, 0, 0))
            pieces.append(((v2 + np.stack([edge(v2[:, 1]), 0 * v2[:, 1], 0 * v2[:, 1]], 1)) * [side, 1, 1], f2))
    for i, (v1, f1) in enumerate(straight):             # the bellies between the tendons
        v1, f1 = trimesh.remesh.subdivide_to_size(v1, f1, 4)
        v1, f1 = weld(v1, f1, 3)
        front = np.clip(normals(v1, f1)[:, 2] * 2, 0, 1)
        around = [k[front[k] > .5] for k in map(np.array, cKDTree(v1).query_ball_point(v1, 11))]        # a calm surface first
        level = np.array([v1[k, 2].mean() if len(k) else z for k, z in zip(around, v1[:, 2])])
        share = np.clip((np.abs(v1[:, 0]) - 5) / (edge(v1[:, 1]) - 5), 0, 1)
        between = np.prod([1 - np.exp(-((v1[:, 1] - slant(y, share)) / 9) ** 2) for y in bands], axis=0)
        belly = 4.2 * np.sin(np.pi * share) ** .6 * between * np.interp(v1[:, 1], [-60, 0], [.3, 1])
        v1[:, 2] += front * (level + belly - v1[:, 2])
        straight[i] = simplify(v1, f1, 3000)
    oblique = simplify(*join(*oblique), 3400)
    m.add('m_rectus_abdominis', 'muscle', *join(*straight))
    m.add('m_obliquus', 'muscle', *oblique)
    heights, muscles = np.arange(bottom[1] - 24, top[1] + 36, 5), [*straight, oblique]
    m.add('linea_alba', 'tendon', *ribbon(muscles, [(0, y) for y in heights], np.interp(heights, [-110, -40, -14, 4, 22, 60], [9, 12, 20, 25, 20, 18]), .8, 9))
    m.add('linea_semilunaris', 'tendon', *join(*[ribbon(muscles, [(side * edge(y), y) for y in heights], 4.2, .9) for side in (1, -1)]))
    shares = np.linspace(.04, 1, 24)
    m.add('intersectiones', 'tendon', *join(*[ribbon(muscles, [(side * (5 + s * (edge(y) - 5)), slant(y, s)) for s in shares], 3.6, .8)
                                              for side in (1, -1) for y in bands]))
    m.structure('intestinum_tenue', 'organ', ['small_intestine'], 8000, inside, 17, blur=4)
    m.structure('colon', 'organ', ['colon'], 4000, inside, 17, blur=4)
    for side, label in (('sin', 'Left'), ('dex', 'Right')):
        m.structure(f'v_epigastrica_{side}', 'vein', [('vessels', f'{label} inferior epigastric vein'), ('vessels', f'{label} superior epigastric vein'),
                                                      ('vessels', f'{label} superficial epigastric vein')], 1300, inside, 6)
        m.structure(f'a_epigastrica_{side}', 'artery', [('vessels', f'{label} inferior epigastric artery'), ('vessels', f'{label} superior epigastric artery'),
                                                        ('vessels', f'{label} superficial epigastric artery')], 1300, inside, 6)
    for name, ring, axis, length in (('kiyim', section(v, f, UP, top), UP, 44), ('shim', hull(section(v, f, DOWN, bottom)), DOWN, 34)):
        m.add(name, 'cloth', *cut(*drape(ring, axis, length, offset=3.5, spread=6), (0, 0, 1), couch))
    m.add('kushetka', 'couch', *pad(470, -185, 235, lambda y: np.full_like(y, couch[2] + 2)))
    return m


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    anatomy = Source(sys.argv[1])
    for name in sys.argv[2:] or REGIONS:
        REGIONS[name](anatomy).save(name)
