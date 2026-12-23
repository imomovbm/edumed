/* Two ways to draw a scene, with the same methods. Gpu uses WebGL. Painter is for computers
   without it: a plain 2D canvas, flat shading, no shadows; slower, but the exercise still works. */
import { Color, DoubleSide, Matrix4, PCFShadowMap, Vector3, WebGLRenderer } from './three/three.module.min.js';

export function makeRenderer(canvas) {
  try {
    return new Gpu(canvas);
  } catch (error) {
    const fresh = canvas.cloneNode();                 // a canvas that failed once cannot change its type
    canvas.replaceWith(fresh);
    return new Painter(fresh);
  }
}

const sharpness = most => Math.min(window.devicePixelRatio || 1, most);

class Gpu {
  constructor(canvas) {
    this.canvas = canvas;
    this.three = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.three.setScissorTest(true);
    this.three.shadowMap.enabled = true;
    this.three.shadowMap.type = PCFShadowMap;
    this.three.shadowMap.autoUpdate = false;          // only when something moved, see draw()
  }

  size(width, height) {
    this.height = height;
    this.three.setPixelRatio(sharpness(2));
    this.three.setSize(width, height, false);
  }

  /** Draws into a rectangle of the canvas (CSS pixels, from the top left corner). */
  draw(scene, camera, { x, y, w, h }, shadows) {
    const up = this.height - y - h;
    this.three.setViewport(x, up, w, h);
    this.three.setScissor(x, up, w, h);
    this.three.shadowMap.needsUpdate = shadows;
    this.three.render(scene, camera);
  }
}

class Painter {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.simple = true;
  }

  size(width, height) {
    this.ratio = sharpness(1.5);
    this.canvas.width = Math.round(width * this.ratio);
    this.canvas.height = Math.round(height * this.ratio);
  }

  draw(scene, camera, { x, y, w, h }) {
    const { ctx, ratio } = this, faces = [];
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(x, y, w, h);
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    scene.traverseVisible(mesh => {
      if (mesh.isMesh && mesh.material.colorWrite && mesh.material.opacity > .02) this.collect(mesh, camera, faces);
    });
    faces.sort((a, b) => b.far - a.far);
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    ctx.translate(x + w / 2, y + h / 2); ctx.scale(w / 2, -h / 2);
    ctx.lineWidth = 1.2 / w; ctx.lineJoin = 'round';
    for (const { p, color, alpha } of faces) {
      ctx.fillStyle = ctx.strokeStyle = color;
      ctx.globalAlpha = alpha;
      ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(p[2], p[3]); ctx.lineTo(p[4], p[5]); ctx.closePath();
      ctx.fill();
      if (alpha === 1) ctx.stroke();                  // closes the hairlines between neighbours
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  collect(mesh, camera, faces) {
    const { position } = mesh.geometry.attributes, index = mesh.geometry.index, { material } = mesh;
    const view = new Matrix4().multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld), eye = [];
    for (let i = 0; i < position.count; i++) eye.push(new Vector3().fromBufferAttribute(position, i).applyMatrix4(view));
    const lens = camera.projectionMatrix.elements, see = material.userData.ghost?.value ?? 1;
    const alpha = Math.min(1, material.opacity * see), base = new Color(), edge = new Vector3(), n = new Vector3();
    let nearer = 0;                                   // large triangles are sorted badly: some things say that they are in front
    for (let part = mesh; part; part = part.parent) nearer += part.userData.nearer ?? 0;
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map(k => eye[index.getX(i + k)]);
      n.subVectors(b, a).cross(edge.subVectors(c, a)).normalize();
      const front = n.dot(a) < 0;
      if (!front && material.side !== DoubleSide || a.z > -1 || b.z > -1 || c.z > -1) continue;
      if (!front) n.negate();
      base.set(material.userData.plain ?? material.color);
      if (material.emissive?.getHex()) base.lerp(material.emissive, .5 * material.emissiveIntensity);
      const middle = [0, 1, 2].map(k => index.getX(i + k));
      mesh.userData.tint?.(base, middle.reduce((s, k) => s + position.getX(k), 0) / 3,
        middle.reduce((s, k) => s + position.getY(k), 0) / 3, middle.reduce((s, k) => s + position.getZ(k), 0) / 3);
      base.multiplyScalar(.55 + .5 * Math.max(0, n.x * -.35 + n.y * .5 + n.z * .79));
      const p = [];
      for (const v of [a, b, c]) p.push(v.x * lens[0] / -v.z, v.y * lens[5] / -v.z);
      faces.push({ p, alpha, far: -(a.z + b.z + c.z) - nearer, color: `#${base.getHexString()}` });
    }
  }
}
