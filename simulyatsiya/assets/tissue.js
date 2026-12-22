/* The close-up of step 2: a block of tissue cut open along the needle. Thicknesses and depths are to
   scale (millimetres, given by the exercise); the patterns are schematic. The puncture is the origin,
   the needle moves towards +x and down; `before` is the share of the block on the other side of it. */
import {
  BufferGeometry, CanvasTexture, CircleGeometry, DoubleSide, Float32BufferAttribute, Group, Line, LineBasicMaterial,
  MathUtils, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, RingGeometry, Scene, SphereGeometry,
  SRGBColorSpace, Vector3,
} from './three/three.module.min.js';
import { addLights, aim } from './look.js';
import { makeSyringe } from './syringe.js';

const DOWN = new Vector3(0, -1, 0), COLUMNS = 56, HOVER = 2.5;
const LAYERS = {                                      // colour, name on the label
  teri: ['#e2a684', 'Teri'], yog: ['#efc65f', "Yog' qavati"], mushak: ['#a8433b', 'Mushak'], suyak: ['#ebe2cd', 'Suyak'],
};
const TUBES = {                                       // colour inside, colour of the wall, name
  vena: ['#7c1b2e', '#4a72d2', 'Vena'], arteriya: ['#c9252b', '#f08a80', 'Arteriya'],
};

/* Patterns, drawn in millimetres on a w × h sheet. */
const PATTERNS = {
  teri(c, w, h) {
    c.fillStyle = 'rgba(140, 70, 45, .16)';
    for (let i = 0; i < w * h / 3; i++) { c.beginPath(); c.arc(Math.random() * w, Math.random() * h, .12 + Math.random() * .2, 0, 7); c.fill(); }
  },
  yog(c, w, h) {
    c.lineWidth = .28;
    for (let row = 0, y = 0; y < h + 3; row++, y += 2.5) for (let x = row % 2 * 1.5; x < w + 3; x += 3) {
      const cx = x + (Math.random() - .5), cy = y + (Math.random() - .5) * .8, r = 1.35 + Math.random() * .4;
      c.fillStyle = Math.random() < .5 ? '#f8dc8d' : '#f5d277'; c.strokeStyle = '#d39f35';
      c.beginPath(); c.ellipse(cx, cy, r, r * .85, Math.random() * 3, 0, 7); c.fill(); c.stroke();
    }
  },
  mushak(c, w, h) {
    for (let y = 0; y < h; y += .55) {
      c.strokeStyle = ['rgba(90, 20, 20, .42)', 'rgba(235, 140, 120, .35)', 'rgba(120, 30, 28, .3)'][Math.floor(Math.random() * 3)];
      c.lineWidth = .16 + Math.random() * .3;
      const swing = () => y + (Math.random() - .5) * 1.1;
      c.beginPath(); c.moveTo(0, swing()); c.bezierCurveTo(w * .3, swing(), w * .6, swing(), w, swing()); c.stroke();
    }
  },
  suyak(c, w, h) {
    c.fillStyle = 'rgba(150, 120, 80, .35)';
    for (let i = 0; i < w * h / 2.2; i++) { c.beginPath(); c.ellipse(Math.random() * w, Math.random() * h, .3 + Math.random() * .5, .2 + Math.random() * .3, Math.random() * 3, 0, 7); c.fill(); }
  },
};

function sheet(kind, w, h) {
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d'), scale = 1024 / w;
  canvas.width = 1024; canvas.height = Math.round(h * scale);
  ctx.fillStyle = LAYERS[kind][0]; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  PATTERNS[kind](ctx, w, h);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** A strip between two rows of points; it faces the side from which upper → lower → right turns left. */
function strip(upper, lower, uv) {
  const geometry = new BufferGeometry(), points = [...upper, ...lower], n = upper.length, index = [];
  for (let i = 0; i < n - 1; i++) index.push(i, n + i, n + i + 1, i, n + i + 1, i + 1);
  geometry.setAttribute('position', new Float32BufferAttribute(points.flat(), 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(points.flatMap(uv), 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

export class Tissue {
  /** spec: {width, before, layers: [[kind, thickness], ...] from the skin down, tubes: [{kind, at, r}]}; needle: see syringe.js;
      highest: the fold that the picture must have room for (mm) */
  constructor(spec, needle, highest = 0) {
    this.spec = spec;
    this.highest = highest;
    this.width = spec.width;
    this.left = -spec.width * (spec.before ?? .5);
    this.right = this.left + spec.width;
    this.thick = spec.width * .32;
    this.height = spec.layers.reduce((sum, [, t]) => sum + t, 0);
    this.fold = 0;
    this.scene = new Scene();
    this.camera = new PerspectiveCamera(24, 1, 5, 3000);
    addLights(this.scene, this.width * 1.4);
    this.looks = {};
    for (const [kind] of spec.layers) {
      this.looks[kind] = new MeshStandardMaterial({ color: '#fff', map: sheet(kind, this.width, this.height + 16), roughness: .75 });
      this.looks[kind].userData.plain = LAYERS[kind][0];
    }
    this.syringe = makeSyringe(needle);
    this.arc = new Group();
    this.blob = new Mesh(new SphereGeometry(1, 28, 18), new MeshStandardMaterial({ transparent: true, opacity: .8, roughness: .3 }));
    for (const part of [this.syringe, this.arc, this.blob]) { part.userData.nearer = 200; this.scene.add(part); }
    this.build();
    this.set({ angle: 90, depth: 0 });
    this.spill(0);
  }

  /** Height of the border number k (0 = the surface) at x. A pinched fold lifts the skin and the fat. */
  border(k, x) {
    const lift = k < 2 ? this.fold * Math.exp(-((x / 12) ** 2)) : 0;
    const deep = this.spec.layers.slice(0, k).reduce((sum, [, t]) => sum + t, 0);
    const wave = k && k < this.spec.layers.length ? Math.sin(x * .16 + k * 2) * .45 + Math.sin(x * .37 + k) * .2 : 0;
    return lift - deep + (k > 1 ? wave : wave * .3);
  }

  build() {
    this.block?.removeFromParent();
    this.block?.traverse(part => part.geometry?.dispose());
    this.block = new Group();
    this.scene.add(this.block);
    const { width, thick, height, left, right } = this;
    const xs = Array.from({ length: COLUMNS + 1 }, (_, i) => left + i / COLUMNS * width);
    const front = ([x, y]) => [(x - left) / width, (y + height) / (height + 16)];
    const side = ([, y, z]) => [.5 + z / width, (y + height) / (height + 16)];
    const top = ([x, , z]) => [(x - left) / width, (z + thick) / (height + 16)];
    const add = (geometry, look) => {
      const mesh = new Mesh(geometry, look);
      mesh.castShadow = mesh.receiveShadow = true;
      this.block.add(mesh);
    };
    const flat = color => new MeshStandardMaterial({ color, roughness: .5, side: DoubleSide });
    const line = (points, color, opacity) => this.block.add(new Line(new BufferGeometry().setFromPoints(points.map(p => new Vector3(...p))),
      new LineBasicMaterial({ color, transparent: true, opacity })));

    this.spec.layers.forEach(([kind], k) => {
      const look = this.looks[kind], y = (n, x) => this.border(n, x), depth = [0, -thick / 2, -thick];
      let upper = xs.map(x => [x, y(k, x), 0]);
      const lower = xs.map(x => [x, y(k + 1, x), 0]);
      for (const { at, r } of this.tubesIn(k)) {      // leave room for a vessel that is cut open lengthwise
        add(strip(upper, xs.map(x => [x, r - at, 0]), front), look);
        upper = xs.map(x => [x, -r - at, 0]);
      }
      add(strip(upper, lower, front), look);
      add(strip(depth.map(z => [right, y(k, right), z]), depth.map(z => [right, y(k + 1, right), z]), side), look);
      if (!k) add(strip(xs.map(x => [x, y(0, x), -thick]), xs.map(x => [x, y(0, x), 0]), top), look);
      else line([...xs.map(x => [x, y(k, x), .08]), [right + .08, y(k, right), 0], [right + .08, y(k, right), -thick]], '#6b3a25', .55);
    });
    line(xs.map(x => [x, this.border(0, x), .08]), '#8a4d33', .9);

    for (const { kind, at, r } of this.spec.tubes ?? []) {
      const [inside, wall] = TUBES[kind], bend = Array.from({ length: 15 }, (_, i) => i / 14 * Math.PI);
      const hollow = strip(bend.map(b => [left, r * Math.cos(b) - at, -r * Math.sin(b)]), bend.map(b => [right, r * Math.cos(b) - at, -r * Math.sin(b)]), front);
      add(hollow, flat(inside));
      for (const edge of [r - at, -r - at]) add(strip(xs.map(x => [x, edge + .25, .06]), xs.map(x => [x, edge - .25, .06]), front), flat(wall));
      add(new CircleGeometry(r, 24, -Math.PI / 2, Math.PI).rotateY(Math.PI / 2).translate(right + .05, -at, 0), flat(inside));
      add(new RingGeometry(r - .2, r + .3, 24, 1, -Math.PI / 2, Math.PI).rotateY(Math.PI / 2).translate(right + .1, -at, 0), flat(wall));
    }
  }

  tubesIn(k) {
    const upper = -this.border(k, 0), lower = -this.border(k + 1, 0);
    return (this.spec.tubes ?? []).filter(({ at }) => k && at > upper && at < lower).sort((a, b) => a.at - b.at);
  }

  get way() {
    const a = MathUtils.degToRad(this.angle);
    return new Vector3(Math.cos(a), -Math.sin(a), 0);
  }

  set({ angle = this.angle, depth = this.depth }) {
    Object.assign(this, { angle, depth });
    this.syringe.position.set(0, this.border(0, 0), 0).addScaledVector(this.way, depth > 0 ? depth : -HOVER);
    this.syringe.quaternion.setFromUnitVectors(DOWN, this.way);
    this.arc.clear();
    const turn = MathUtils.degToRad(angle), r = this.width * .2, look = { color: '#2e59d9', transparent: true, side: DoubleSide };
    this.arc.add(new Mesh(new CircleGeometry(r, 40, Math.PI - turn, turn), new MeshBasicMaterial({ ...look, opacity: .16 })),
      new Mesh(new RingGeometry(r - .35, r + .35, 40, 1, Math.PI - turn, turn), new MeshBasicMaterial(look)));
    this.arc.position.set(0, this.border(0, 0), .4);
    this.blob.position.copy(this.tip.point);
  }

  /** Where the tip is: the point, how deep below the skin (mm), and what it is in. */
  get tip() {
    const start = this.border(0, 0), point = new Vector3(0, start, 0).addScaledVector(this.way, this.depth);
    const deep = start - point.y, tube = (this.spec.tubes ?? []).find(({ at, r }) => Math.abs(deep - at) <= r);
    let k = 0;
    while (k < this.spec.layers.length - 1 && point.y <= this.border(k + 1, point.x)) k++;
    return { point, deep, place: tube ? tube.kind : this.spec.layers[k][0] };
  }

  /** How far the needle can go at this angle: bone stops it. */
  limit(angle) {
    const k = this.spec.layers.findIndex(([kind]) => kind === 'suyak');
    return k < 0 ? Infinity : (this.border(0, 0) - this.border(k, 0) + .8) / Math.sin(MathUtils.degToRad(angle));
  }

  /** The medicine (or blood, after a mistake) that spreads around the tip. */
  spill(radius, color = '#8fd0ee') {
    this.blob.visible = radius > .05;
    this.blob.scale.set(radius * 1.25, radius * .85, radius);
    this.blob.material.color.set(color);
  }

  /** Fits the block into a picture of this size (CSS pixels), with room for the names on the right. */
  frame(wide, high) {
    const { left, right, height: h, thick: t } = this, rise = Math.max(this.width * .4, h * .55) + this.highest;
    this.camera.aspect = wide / high;
    aim(this.camera, new Vector3(.42, .3, 1), [[left, 0, 0], [left, -h, 0], [right, -h, 0], [right, -h, -t], [right, 0, -t], [left, 0, -t],
      [left * .8, rise, 0], [0, rise, 0]].map(p => new Vector3(...p)), [.03, Math.min(.34, 88 / wide), .04, .06]);
    this.camera.updateProjectionMatrix();
  }

  get labels() {
    const { right } = this, { layers, tubes = [] } = this.spec;
    return [...layers.map(([kind], k) => [LAYERS[kind][1], (this.border(k, right) + this.border(k + 1, right)) / 2, -this.thick]),
      ...tubes.map(({ kind, at }) => [TUBES[kind][2], -at, 0])].map(([text, y, z]) => ({ text, at: new Vector3(right, y, z) }));
  }

  get angleLabel() {
    const middle = Math.PI - MathUtils.degToRad(this.angle) / 2, r = this.width * .2 + this.height * .1 + 2;
    return new Vector3(Math.cos(middle) * r, this.border(0, 0) + Math.sin(middle) * r, 0);
  }
}
