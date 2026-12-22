/* The stage: the body with its camera, zones on the skin, name labels and syringe; in step 2 also the
   tissue block beside it. It draws only when something changed.

   Units are millimetres. The origin is on the skin at the exercise site; x points to the viewer's
   right, y towards the head, z towards the viewer. Angles are degrees. */
import {
  Euler, MathUtils, Mesh, PerspectiveCamera, Raycaster, Scene, Vector2, Vector3,
} from './three/three.module.min.js';
import { addLights, aim, depthOnly, makeMaterial, skinInputs, ZONE_COLORS } from './look.js';
import { unpack } from './model.js';
import { NAMES } from './names.js';
import { makeRenderer } from './renderers.js';
import { makeSyringe } from './syringe.js';
import { Tissue } from './tissue.js';

const { clamp, degToRad, lerp, radToDeg } = MathUtils;
const FOV = 26, DOWN = new Vector3(0, -1, 0), HOVER = 4;
const ease = t => (t < .5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2);

/* What each layer button shows: 1 = solid, 0 = hidden, between = see-through. */
const LAYERS = {
  teri: { skin: 1, drape: 1 },
  mushak: { skin: .1, muscle: 1, tendon: 1, organ: 1, vein: 1, artery: 1, nerve: 1, bone: 1 },
  tomir: { skin: .1, muscle: .12, vein: 1, artery: 1, nerve: 1, bone: 1 },
  suyak: { skin: .1, bone: 1 },
};
const OUTER = ['skin', 'drape'], INNER = ['muscle', 'tendon', 'organ', 'vein', 'artery', 'nerve', 'bone'];

export class Stage {
  /** root: the element that holds the canvas and everything drawn over it.
      events: zone(zone), miss(), needle({angle, depth}), layer(name) */
  constructor(root, config, events) {
    Object.assign(this, { root, config, events });
    this.calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.renderer = makeRenderer(root.querySelector('canvas'));
    this.canvas = this.renderer.canvas;
    this.scene = new Scene();
    this.camera = new PerspectiveCamera(FOV, 1, 20, 5000);
    this.ray = new Raycaster();
    this.moves = new Set();                           // running animations
    this.home = { yaw: 0, pitch: 0, zoom: 1, turn: [-75, 75], tilt: [-55, 60], ...config.view, center: new Vector3(...config.view.center) };
    this.view = { ...this.home, center: this.home.center.clone() };
    this.main = { x: 0, y: 0, w: 1, h: 1 };
    this.tags = [];
    addLights(this.scene, 260);
    this.addBody();
    this.addZones();
    this.syringe = makeSyringe(config.syringe);
    this.syringe.visible = false;
    this.scene.add(this.syringe);
    this.show('teri', true);
    this.listen();
    this.canvas.addEventListener('webglcontextrestored', () => this.changed(true));      // a phone may drop the picture of a hidden page
    new ResizeObserver(() => this.layout()).observe(root);
    this.layout();
    if (!this.calm) {                                 // a short turn at the start shows that this is a solid body
      this.view.yaw = this.home.yaw - 34; this.view.pitch = this.home.pitch + 12;
      this.fly(this.home, 1300);
    }
  }

  /* --- the body ------------------------------------------------------------------------------- */

  addBody() {
    const { model, data, zones } = this.config, margin = 8;
    const edges = zones.map(({ at, size, box }) => box ?? [at[0] - size[0], at[1] - size[1], at[0] + size[0], at[1] + size[1]]);
    this.zoneBox = [0, 1, 2, 3].map(k => (k < 2 ? Math.min(...edges.map(e => e[k])) - margin : Math.max(...edges.map(e => e[k])) + margin));
    const [x0, y0, x1, y1] = this.zoneBox, scale = 1024 / Math.max(x1 - x0, y1 - y0), canvas = document.createElement('canvas');
    canvas.width = Math.round((x1 - x0) * scale); canvas.height = Math.round((y1 - y0) * scale);
    this.paper = canvas.getContext('2d');
    this.floor = this.config.floor ?? -80;
    this.inputs = skinInputs(canvas, this.zoneBox, this.floor, model.veins, () => this.changed());

    this.parts = {}; this.kinds = {};
    for (const { name, kind, geometry } of unpack(model, data)) {
      const group = this.kinds[kind] ??= { material: makeMaterial(kind, kind === 'skin' && this.inputs), meshes: [], value: 1 };
      const mesh = new Mesh(geometry, group.material), front = new Mesh(geometry, depthOnly);
      front.renderOrder = OUTER.includes(kind) ? 20 : 10;
      mesh.add(front);
      mesh.receiveShadow = true;
      Object.assign(mesh.userData, { name, kind, front });
      group.meshes.push(mesh);
      this.parts[name] = mesh;
      this.scene.add(mesh);
    }
    for (const kind of Object.keys(this.kinds)) this.fade(kind, 1);
    this.skin = this.parts.teri;
    this.skin.userData.tint = (color, x, y, z) => this.tint(color, x, y, z);
    this.band(false, true);
  }

  /** How solid a kind of parts is, 0..1. */
  fade(kind, value) {
    const group = this.kinds[kind];
    if (!group) return;
    const ghost = value < .995, { material, meshes } = group;
    group.value = value;
    material.userData.ghost.value = value;
    if (material.transparent !== ghost) { material.transparent = ghost; material.needsUpdate = true; }
    for (const mesh of meshes) {
      const hot = this.hot?.includes(mesh);
      mesh.visible = hot || value > .005;
      mesh.castShadow = hot || !ghost && (kind !== 'cloth' || this.layer === 'teri');       // clothes do not darken what is under the skin
      mesh.renderOrder = hot || !ghost ? 0 : mesh.userData.front.renderOrder + 1;
      mesh.userData.front.visible = !hot && ghost;
    }
  }

  /** Switches to a layer: teri, mushak, tomir or suyak. */
  show(layer, atOnce) {
    this.layer = layer;
    this.fade('cloth', 1);
    const goal = LAYERS[layer], kinds = [...OUTER, ...INNER].filter(kind => this.kinds[kind]);
    const from = kinds.map(kind => (!OUTER.includes(kind) && goal[kind] > .5 ? 1 : this.kinds[kind].value));   // what appears is there at once, under the fading skin
    this.moves.delete(this.fading);
    this.animate(atOnce ? 0 : 350, t => {
      kinds.forEach((kind, i) => this.fade(kind, lerp(from[i], goal[kind] ?? 0, t)));
      this.changed(true);
    }, 'fading');
    this.label(this.technique && layer === 'teri' ? {} : this.config.labels?.[layer] ?? {});
    this.events.layer(layer);
  }

  /** Puts the tourniquet on or takes it off; the veins fill or empty. */
  band(on, atOnce) {
    if (!this.kinds.band) return;
    for (const mesh of this.kinds.band.meshes) mesh.visible = on;
    const { swell } = this.inputs, from = swell.value;
    this.moves.delete(this.swelling);
    this.animate(atOnce ? 0 : 900, t => { swell.value = lerp(from, on ? 1 : 0, t); this.changed(true); }, 'swelling');
  }

  /** Makes parts glow, solid whatever the layer is. */
  glow(names) {
    const before = this.hot ?? [];
    this.moves.delete(this.glowing);
    this.hot = names.map(name => this.parts[name]).filter(Boolean);
    for (const mesh of before) { mesh.material.dispose(); mesh.material = this.kinds[mesh.userData.kind].material; }
    for (const mesh of this.hot) {
      mesh.material = makeMaterial(mesh.userData.kind);
      mesh.material.emissive.set('#ff5a2a');
    }
    for (const kind of Object.keys(this.kinds)) if (kind !== 'band') this.fade(kind, this.kinds[kind].value);
    if (this.hot.length) {
      this.animate(2600, t => { for (const { material } of this.hot) material.emissiveIntensity = .42 - .4 * Math.cos(t * Math.PI * 7) * (1 - t); }, 'glowing', x => x);
    }
    this.changed(true);
  }

  /* --- zones ------------------------------------------------------------------------------------ */

  addZones() {
    this.zones = this.config.zones.map(zone => {
      const path = new Path2D(), badge = document.createElement('button');
      if (zone.box) path.rect(zone.box[0], zone.box[1], zone.box[2] - zone.box[0], zone.box[3] - zone.box[1]);
      else path.ellipse(...zone.at, ...zone.size, 0, 0, 2 * Math.PI);
      badge.type = 'button';
      badge.className = 'zone';
      badge.setAttribute('aria-label', `${zone.id} zona`);
      badge.append(Object.assign(document.createElement('span'), { textContent: zone.id }));
      this.root.append(badge);
      const all = { ...zone, path, badge, spot: this.surface(...(zone.letter ?? zone.at)) };
      badge.addEventListener('focus', () => badge.matches(':focus-visible') && all.away && this.fly({ yaw: this.home.yaw, pitch: this.home.pitch }));
      return all;
    });
    this.mark(null);
  }

  /** Colours a zone (hover, ok or bad); null clears it. */
  mark(zone, look = 'hover') {
    this.marked = zone;
    this.inputs.zoneColor.value.set(ZONE_COLORS[look]);
    const c = this.paper, [x0, , x1, y1] = this.zoneBox, scale = c.canvas.width / (x1 - x0);
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalCompositeOperation = 'source-over';
    c.fillStyle = '#000'; c.fillRect(0, 0, c.canvas.width, c.canvas.height);
    c.setTransform(scale, 0, 0, -scale, -x0 * scale, y1 * scale);
    c.globalCompositeOperation = 'lighter';           // the three channels are painted independently
    for (const one of this.technique ? [] : this.zones) {
      c.fillStyle = one === zone ? '#00f' : '#0f0'; c.fill(one.path);
      c.strokeStyle = '#f00'; c.lineWidth = .9; c.setLineDash([3.4, 2.3]); c.stroke(one.path);
      one.badge.dataset.look = one === zone ? look : '';
    }
    c.setLineDash([]);
    if (!this.technique) this.config.marks?.(c);
    this.inputs.zoneMap.value.needsUpdate = true;
    this.changed();
  }

  zoneAt(x, y) {
    this.paper.setTransform(1, 0, 0, 1, 0, 0);
    return this.zones.find(({ path }) => this.paper.isPointInPath(path, x, y));
  }

  /** The zones for the renderer without shaders. */
  tint(color, x, y, z) {
    const zone = z > this.floor && !this.technique && this.zoneAt(x, y);
    if (zone) color.lerp(zone === this.marked ? this.inputs.zoneColor.value : color.clone().multiplyScalar(.55), .5);
  }

  /** The point of the skin at (x, y) and the direction out of the body there. */
  surface(x, y) {
    this.ray.set(new Vector3(x, y, 900), new Vector3(0, 0, -1));
    const point = this.ray.intersectObject(this.skin, false)[0]?.point ?? new Vector3(x, y, 0);
    const { position, normal } = this.skin.geometry.attributes, spot = new Vector3(), out = new Vector3();
    for (let i = 0; i < position.count; i++) {
      if (spot.fromBufferAttribute(position, i).distanceToSquared(point) < 150) out.add(spot.fromBufferAttribute(normal, i));
    }
    return { point, out: out.lengthSq() ? out.normalize() : new Vector3(0, 0, 1) };
  }

  /* --- camera ----------------------------------------------------------------------------------- */

  layout() {
    const w = this.root.clientWidth, h = this.root.clientHeight;
    if (!w || !h) return;
    this.renderer.size(w, h);
    this.side = null;
    this.main = { x: 0, y: 0, w, h };
    const wide = w >= 500 || w > h * 1.15;            // step 2: body and tissue side by side, otherwise one above the other
    this.root.classList.toggle('wide', wide);
    const { offsetLeft: x, offsetTop: y, offsetWidth, offsetHeight } = this.root.querySelector('.tools');
    this.tray = { x0: x - 4, x1: x + offsetWidth + 4, y0: y - 4, y1: y + offsetHeight + 4 };
    if (this.technique) {
      const share = Math.round(wide ? w * .46 : h * .5);
      this.main = wide ? { x: 0, y: 0, w: w - share, h } : { x: 0, y: 0, w, h: h - share };
      this.side = wide ? { x: w - share, y: 0, w: share, h } : { x: 0, y: h - share, w, h: share };
      this.tissue.frame(this.side.w, this.side.h);
    }
    this.render(performance.now());                   // at once, because a new size clears the canvas
  }

  aimCamera() {
    const { yaw, pitch, zoom, center, width, height } = this.view, { w, h } = this.main, { camera } = this;
    const half = Math.tan(degToRad(FOV / 2)), distance = Math.max(height / 2 / half, width / 2 / (half * w / h)) * zoom;
    const y = degToRad(yaw), p = degToRad(pitch);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    camera.position.set(Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p)).multiplyScalar(distance).add(center);
    camera.lookAt(center);
    camera.updateMatrixWorld();
    this.pixels = h / (2 * half * distance);          // per millimetre, at the centre
  }

  /** Moves the camera to other angles, zoom, centre or framing. */
  fly(to, ms = 650) {
    const { view } = this, from = { ...view, center: view.center.clone() };
    this.moves.delete(this.flying);
    return this.animate(ms, t => {
      for (const key of ['yaw', 'pitch', 'zoom', 'width', 'height']) if (key in to) view[key] = lerp(from[key], to[key], t);
      if (to.center) view.center.lerpVectors(from.center, to.center, t);
      this.changed();
    }, 'flying');
  }

  turn(yaw, pitch) {
    const { view, home } = this;
    view.yaw = clamp(view.yaw + yaw, ...home.turn);
    view.pitch = clamp(view.pitch + pitch, ...home.tilt);
    this.changed();
  }

  zoom(factor) {
    this.view.zoom = clamp(this.view.zoom * factor, .35, 1.6);
    this.changed();
  }

  pan(dx, dy) {
    const across = new Vector3(), up = new Vector3(), { center } = this.view, base = this.technique ? this.site.point : this.home.center;
    this.camera.matrixWorld.extractBasis(across, up, new Vector3());
    center.addScaledVector(across, -dx / this.pixels).addScaledVector(up, dy / this.pixels).sub(base).clampLength(0, 130).add(base);
    this.changed();
  }

  back() { this.fly(this.technique ? this.closeup : this.home); }

  /* --- drawing ---------------------------------------------------------------------------------- */

  /** After a movement: names of parts that are behind something else now disappear. */
  uncover() {
    const seen = this.layer === 'teri' ? ['cloth', 'drape'] : [...INNER.filter(kind => this.kinds[kind]?.value > .5), 'cloth'];
    const solid = seen.flatMap(kind => this.kinds[kind]?.meshes ?? []), from = this.camera.position, way = new Vector3();
    let news = false;
    for (const tag of this.tags) {
      const far = way.subVectors(tag.at, from).length();
      this.ray.set(from, way.normalize());
      this.ray.far = far - 4;
      const covered = !tag.sure && this.ray.intersectObjects(solid, false).length > 0;
      news ||= covered !== !!tag.covered;
      tag.covered = covered;
    }
    this.ray.far = Infinity;
    if (news) this.annotate();
  }

  changed(shadows) {
    this.shadows ||= shadows;
    this.waiting ||= requestAnimationFrame(now => this.render(now));
  }

  render(now) {
    cancelAnimationFrame(this.waiting);
    this.waiting = 0;
    for (const move of this.moves) move(now);
    this.aimCamera();
    this.renderer.draw(this.scene, this.camera, this.main, !!this.shadows);
    if (this.side) this.renderer.draw(this.tissue.scene, this.tissue.camera, this.side, true);
    this.shadows = false;
    this.annotate();
    clearTimeout(this.resting);
    if (this.moves.size) this.changed(); else this.resting = setTimeout(() => this.uncover(), 120);
  }

  /** Calls step(0..1) until the time is over. `slot`: a newer animation of the same kind replaces this one. */
  animate(ms, step, slot, curve = ease) {
    return new Promise(done => {
      if (!ms || this.calm) { step(1); this.changed(true); done(); return; }
      let start;
      const move = now => {
        start ??= now;
        const t = Math.min(1, (now - start) / ms);
        step(curve(t));
        if (t === 1) { this.moves.delete(move); done(); }
      };
      if (slot) this[slot] = move;
      this.moves.add(move);
      this.changed();
    });
  }

  /** Where a point appears on the stage, in CSS pixels. */
  project(point, camera = this.camera, { x, y, w, h } = this.main) {
    const p = point.clone().project(camera);
    return { x: x + (p.x + 1) / 2 * w, y: y + (1 - p.y) / 2 * h };
  }

  /* --- letters and labels ----------------------------------------------------------------------- */

  annotate() {
    const look = new Vector3(), away = ({ point, out }) => look.subVectors(this.camera.position, point).normalize().dot(out) < .12;
    for (const zone of this.zones) {
      const { x, y } = zone.seen = this.project(zone.spot.point);
      zone.away = away(zone.spot);
      zone.badge.classList.toggle('away', zone.away);
      zone.badge.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    }
    const taken = this.technique ? [] : this.zones.filter(zone => !zone.away).map(({ seen: { x, y } }) => ({ x0: x - 15, x1: x + 15, y0: y - 15, y1: y + 15 }));
    this.placeTags(this.tags, this.main, tag => ({ ...this.project(tag.at), away: tag.covered || tag.out && away({ point: tag.at, out: tag.out }) }), [...taken, this.tray]);
    if (this.side) {
      const { camera } = this.tissue, { side } = this;
      this.tissueTags.forEach((tag, i) => { tag.at = this.tissue.labels[i].at; });
      this.placeTags(this.tissueTags, side, tag => ({ ...this.project(tag.at, camera, side), right: true }));
      const at = this.project(this.tissue.angleLabel, camera, side);
      this.angleTag.textContent = `${Math.round(this.needle.angle)}°`;
      this.angleTag.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, -50%)`;
    }
  }

  /** Like an anatomy atlas: names in a column on each side, joined to the parts by thin lines. A name moves
      up, down or aside to keep clear of what is `taken` (letters, buttons) and of the other names. */
  placeTags(tags, area, where, taken = []) {
    const spots = [...taken], x1 = area.x + area.w, y1 = area.y + area.h;
    for (const tag of tags) {
      const { x, y, right, away } = where(tag);
      tag.right = right ?? x > area.x + area.w / 2 + (tag.right ? -30 : 30);
      tag.on = !away && x > area.x && x < x1 && y > area.y && y < y1;
      tag.element.hidden = !tag.on;
      tag.path.style.display = tag.on ? '' : 'none';
      Object.assign(tag, { x, y });
    }
    for (const right of [false, true]) {
      const column = tags.filter(tag => tag.on && tag.right === right).sort((a, b) => a.y - b.y);
      if (!column.length) continue;
      const wide = Math.max(...column.map(tag => tag.width)), xs = column.map(tag => tag.x);
      const inner = right ? Math.min(Math.max(...xs) + 34, x1 - 6 - wide) : Math.max(Math.min(...xs) - 34, area.x + 6 + wide);
      for (const tag of column) {
        const { element, path, x, y, width } = tag, home = right ? inner : inner - width;
        const free = (left, top) => left > area.x + 3 && left + width < x1 - 3 && top > area.y + 13 && top < y1 - 12
          && !spots.some(spot => left < spot.x1 && left + width > spot.x0 && top + 10 > spot.y0 && top - 10 < spot.y1);
        let best = { left: home, top: y, shift: 0, cost: Infinity };
        for (const left of [home, ...taken.flatMap(spot => [spot.x1 + 4, spot.x0 - 4 - width])]) {
          for (let shift = -84; shift <= 84; shift += 7) {
            const cost = Math.abs(shift) + .4 * Math.abs(left - home) - (shift === tag.shift ? 9 : 0);      // and it does not jump about
            if (cost < best.cost && free(left, y + shift)) best = { left, top: y + shift, shift, cost };
          }
        }
        const { left, top } = best;
        tag.shift = best.shift;
        spots.push({ x0: left - 4, x1: left + width + 4, y0: top - 11, y1: top + 11 });
        element.style.transform = `translate(${left.toFixed(1)}px, ${(top - 10.5).toFixed(1)}px)`;
        path.setAttribute('d', `M${x.toFixed(1)} ${y.toFixed(1)}L${(x < left + width / 2 ? left - 3 : left + width + 3).toFixed(1)} ${top.toFixed(1)}`);
      }
    }
  }

  makeTag(text, small, at, look = '') {
    const element = document.createElement('span'), path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    element.className = `tag ${look}`;
    element.append(text);
    if (small) element.append(' ', Object.assign(document.createElement('small'), { textContent: small }));
    this.root.querySelector('.tags').append(element);
    this.root.querySelector('.lines').append(path);
    return { element, path, at, width: element.offsetWidth, remove() { element.remove(); path.remove(); } };
  }

  /** Names for parts: {part: [x, y] of the point to show, or [x, y, name of a landmark there]}. */
  label(parts, look) {
    for (const tag of this.tags) tag.remove();
    this.tags = Object.entries(parts).filter(([part]) => this.parts[part]).map(([part, [x, y, name = part]]) => {
      const tag = this.makeTag(NAMES[name][0], this.root.clientWidth > 700 && !this.technique ? NAMES[name][1] : '', this.nearest(part, x, y), look);
      if (part === 'teri') tag.out = this.surface(x, y).out;
      tag.sure = !!look;                              // what a wrong needle would hurt is always named
      return tag;
    });
    this.changed();
  }

  /** The front of a part at (x, y), or its nearest corner. */
  nearest(name, x, y) {
    const mesh = this.parts[name], { position } = mesh.geometry.attributes, best = new Vector3(), spot = new Vector3();
    this.ray.set(new Vector3(x, y, 900), new Vector3(0, 0, -1));
    const hit = this.ray.intersectObject(mesh, false)[0];
    if (hit) return hit.point;
    for (let i = 0, least = Infinity; i < position.count; i++) {
      const far = Math.hypot(spot.fromBufferAttribute(position, i).x - x, spot.y - y) - spot.z * .02;
      if (far < least) { least = far; best.copy(spot); }
    }
    return best;
  }

  /* --- mouse, touch and keyboard ---------------------------------------------------------------- */

  listen() {
    const { root, canvas } = this, fingers = new Map();
    let dragged = false, travel = 0, before;
    root.addEventListener('pointerdown', event => {
      if (event.target.closest('.tools')) return;
      this.moves.delete(this.flying);
      if (!fingers.size) {
        dragged = false; travel = 0;
        this.grip = this.grab(event);
        before = { yaw: this.view.yaw, pitch: this.view.pitch };
      }
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    });
    root.addEventListener('pointermove', event => {
      const last = fingers.get(event.pointerId), { clientX: x, clientY: y } = event;
      if (!last) { if (event.pointerType === 'mouse') this.hover(event); return; }
      const dx = x - last.x, dy = y - last.y;
      travel += Math.abs(dx) + Math.abs(dy);
      if (!dragged && travel < (event.pointerType === 'mouse' ? 5 : 9)) return;
      if (!dragged) { dragged = true; root.classList.add('dragging'); }
      root.setPointerCapture(event.pointerId);
      const other = [...fingers].find(([id]) => id !== event.pointerId)?.[1];
      if (other) {
        this.zoom(Math.hypot(last.x - other.x, last.y - other.y) / Math.max(20, Math.hypot(x - other.x, y - other.y)));
        this.pan(dx / 2, dy / 2);
      } else if (this.grip !== null) this.pull(dx, dy);
      else if (event.shiftKey || event.buttons & 2) this.pan(dx, dy);
      else this.turn(-dx * .45, dy * .45);
      Object.assign(last, { x, y });
    });
    const end = event => { fingers.delete(event.pointerId); if (!fingers.size) root.classList.remove('dragging'); };
    root.addEventListener('pointerup', end);
    root.addEventListener('pointercancel', event => {     // the browser has made a page scroll of it: undo the first bit of turning
      end(event);
      Object.assign(this.view, before);
      this.changed();
    });
    root.addEventListener('pointerleave', () => this.hover(null));
    root.addEventListener('contextmenu', event => event.preventDefault());
    // The syringe follows the finger in every direction; elsewhere a vertical swipe still scrolls the page.
    root.addEventListener('touchstart', event => { if (event.touches.length === 1 && this.grab(event.touches[0]) !== null) event.preventDefault(); }, { passive: false });
    root.addEventListener('click', event => {
      if (event.target.closest('.tools')) return;
      if (dragged) { dragged = false; return; }
      const zone = this.zones.find(({ badge }) => badge.contains(event.target));
      if (zone) this.events.zone(zone); else this.tap(event);
    });
    canvas.addEventListener('wheel', event => {
      if (document.activeElement !== canvas && !event.ctrlKey) return;      // do not steal the page's scrolling
      event.preventDefault();
      this.zoom(Math.exp(event.deltaY * (event.deltaMode ? .04 : .0014)));
    }, { passive: false });
    canvas.addEventListener('keydown', event => {
      const act = { ArrowLeft: () => this.turn(-8, 0), ArrowRight: () => this.turn(8, 0), ArrowUp: () => this.turn(0, 8), ArrowDown: () => this.turn(0, -8),
        '+': () => this.zoom(.88), '=': () => this.zoom(.88), '-': () => this.zoom(1.14), Home: () => this.back() }[event.key];
      if (act) { event.preventDefault(); act(); }
    });
    root.querySelector('.tools').addEventListener('click', event => {
      const tool = event.target.closest('button')?.dataset.tool;
      if (tool === 'in') this.zoom(.8); else if (tool === 'out') this.zoom(1.25); else if (tool) this.back();
    });
  }

  /** Points the ray from the camera through a place on the screen; false when it is outside the body view. */
  point({ clientX, clientY }) {
    const { left, top } = this.root.getBoundingClientRect(), { x, y, w, h } = this.main;
    const u = (clientX - left - x) / w, v = (clientY - top - y) / h;
    if (u < 0 || u > 1 || v < 0 || v > 1) return false;
    this.ray.setFromCamera(new Vector2(u * 2 - 1, 1 - v * 2), this.camera);
    return true;
  }

  skinZone(event) {
    const hit = this.point(event) && this.ray.intersectObject(this.skin, false)[0];
    return hit && hit.face.normal.z > .05 && hit.point.z > this.floor ? this.zoneAt(hit.point.x, hit.point.y) : undefined;
  }

  hover(event) {
    if (this.locked || this.technique) {
      this.root.style.cursor = event && this.grab(event) !== null ? 'grab' : '';
      return;
    }
    const zone = event && (this.zones.find(({ badge }) => badge.contains(event.target)) ?? (this.layer === 'teri' ? this.skinZone(event) : null)) || null;
    this.root.style.cursor = zone ? 'pointer' : '';
    if (zone !== this.marked) this.mark(zone);
  }

  tap(event) {
    if (this.layer === 'teri') {
      if (this.locked || this.technique) return;
      const zone = this.skinZone(event);
      if (zone) this.events.zone(zone); else this.events.miss();
      return;
    }
    // Under the skin a tap asks for the name of a part.
    if (!this.point(event)) return;
    const solid = INNER.filter(kind => this.kinds[kind]?.value > .5).flatMap(kind => this.kinds[kind].meshes);
    const hit = this.ray.intersectObjects([...solid, ...this.kinds.cloth.meshes], false)[0], name = hit?.object.userData.name;
    this.asked?.remove();
    this.tags = this.tags.filter(tag => tag !== this.asked);
    this.asked = null;
    if (NAMES[name]) {
      this.asked = this.makeTag(NAMES[name][0], NAMES[name][1], hit.point, 'asked');
      this.tags.push(this.asked);
    }
    if (!this.locked) this.glow(NAMES[name] ? [name] : []);
    this.changed();
  }

  /* --- the syringe ------------------------------------------------------------------------------ */

  /** Direction in which the needle advances at this angle to the skin. */
  way(angle) {
    const { out } = this.site, a = degToRad(angle), along = new Vector3(...(this.config.technique?.toward ?? [0, 1]), 0);
    along.addScaledVector(out, -along.dot(out)).normalize();
    return along.multiplyScalar(Math.cos(a)).addScaledVector(out, -Math.sin(a));
  }

  /** The point where the needle enters the skin. */
  get entry() { return this.site.point.clone().addScaledVector(this.site.out, this.inputs.fold.value.w); }

  /** Pinches the skin at the site into a fold of this height (mm). */
  pinch(height) {
    const { point, out } = this.site, { fold, foldOut, crest } = this.inputs;
    fold.value.set(point.x, point.y, point.z, this.renderer.simple ? 0 : height);
    foldOut.value.copy(out);
    crest.value.copy(out).cross(this.way(0));
    this.tissue.fold = height;
    this.tissue.build();
    this.changed(true);
  }

  /** Puts the syringe on the site: angle to the skin, depth = length of the needle inside. */
  pose({ angle, depth }) {
    this.needle = { angle, depth };
    const way = this.way(angle);
    this.syringe.visible = true;
    this.syringe.position.copy(this.entry).addScaledVector(way, depth || -HOVER);
    this.syringe.quaternion.setFromUnitVectors(DOWN, way);
    this.tissue?.set({ angle, depth });
    this.changed(true);
  }

  /** After an answer the zones do not react any more. */
  lock(on) {
    this.locked = on;
    this.root.classList.toggle('locked', on);
  }

  /** Step 1, after an answer: the needle comes to the chosen zone, and into it when the zone is wrong. */
  approach(zone, ok) {
    this.lock(true);
    this.site = zone.spot;
    this.mark(zone, ok ? 'ok' : 'bad');
    this.syringe.start();
    const depth = ok ? -HOVER : zone.reach ?? 14, danger = zone.danger ?? {};
    this.animate(700, t => this.pose({ angle: 90, depth: lerp(-60, depth, t) }), 'needling');
    if (ok) { this.label({}); return; }
    this.show('tomir');
    this.glow(Object.keys(danger));
    this.label(danger, 'danger');
  }

  /** Step 2 begins: the camera comes closer, the tissue block opens. */
  enter(start) {
    const { technique, syringe } = this.config, { out, point } = this.site;
    this.tissue ??= new Tissue(technique.tissue, syringe, technique.fold);
    this.technique = technique;
    this.root.classList.add('two');
    this.mark(null);
    this.tissueTags ??= this.tissue.labels.map(({ text, at }) => this.makeTag(text, '', at, 'tissue'));
    this.angleTag ??= this.root.querySelector('.angle');
    this.moves.delete(this.needling);
    this.restart(start);
    this.show('teri');
    this.layout();
    // The camera looks from the side, so that the angle to the skin is seen well, and from the front half
    // of the room. The syringe fits into the picture, below the row of buttons, from its first angle to the right one.
    const along = this.way(0), across = along.clone().cross(out), slant = degToRad(56);
    if (across.z < 0) across.negate();
    const from = out.clone().multiplyScalar(Math.cos(slant)).addScaledVector(across, Math.sin(slant));
    const yaw = clamp(radToDeg(Math.atan2(from.x, from.z)), ...this.home.turn), pitch = clamp(radToDeg(Math.asin(from.y)), ...this.home.tilt);
    const spots = [-30, 30].flatMap(mm => [along, across].map(way => point.clone().addScaledVector(way, mm)));
    for (const angle of [start.angle, technique.draw ? 20 : 90]) spots.push(point.clone().addScaledVector(this.way(angle), -this.syringe.long));
    const camera = new PerspectiveCamera(FOV, this.main.w / this.main.h), direction = new Vector3(0, 0, 1).applyEuler(new Euler(-degToRad(pitch), degToRad(yaw), 0, 'YXZ'));
    this.closeup = { yaw, pitch, zoom: 1, ...aim(camera, direction, spots, [.03, .03, 54 / this.main.h, .03]) };
    this.fly(this.closeup, 900);
  }

  /** The syringe is as it was at the start of step 2. */
  restart(start) {
    this.moves.delete(this.acting);
    this.held = false;
    this.syringe.start(); this.tissue.syringe.start(); this.tissue.spill(0);
    this.glow([]);
    this.pose(start);
  }

  /** Back to step 1. */
  leave() {
    for (const move of [this.needling, this.acting]) this.moves.delete(move);
    if (this.technique) this.pinch(0);
    this.technique = null;
    this.lock(false);
    this.syringe.visible = false;
    this.root.classList.remove('two');
    this.tissueTags?.forEach(tag => tag.remove());
    this.tissueTags = null;
    this.glow([]);
    this.mark(null);
    this.show('teri');
    this.layout();
    this.fly(this.home);
  }

  /** The plunger moves: the syringe goes from `from` to `to` (0..1), and a drop grows at the tip. */
  act({ from, to, color, spill = 0, drop }) {
    this.held = true;
    return this.animate(1600, t => {
      for (const syringe of [this.syringe, this.tissue.syringe]) syringe.fill(lerp(from, to, t), color);
      this.tissue.spill(spill * Math.cbrt(t), drop);
      this.changed(true);
    }, 'acting');
  }

  /** Where the syringe is held (mm from the tip), or null when it was not touched. */
  grab(event) {
    if (!this.technique || this.held || !this.point(event)) return null;
    const hit = this.ray.intersectObject(this.syringe, true)[0];
    return hit ? hit.point.distanceTo(this.syringe.position) : null;
  }

  /** The held point follows the finger: sideways changes the angle, along the needle changes the depth. */
  pull(dx, dy) {
    const at = (angle, depth) => this.project(this.entry.addScaledVector(this.way(angle), depth - this.grip));
    const { angle, depth } = this.needle, here = at(angle, depth), turned = at(angle + 1, depth), pushed = at(angle, depth + 1);
    const a = turned.x - here.x, b = pushed.x - here.x, c = turned.y - here.y, d = pushed.y - here.y, size = a * d - b * c;
    if (Math.abs(size) > .05) this.events.needle({ angle: angle + (dx * d - dy * b) / size, depth: depth + (dy * a - dx * c) / size });
  }
}
