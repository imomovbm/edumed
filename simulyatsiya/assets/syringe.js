/* A syringe in millimetres. The tip of the needle is the origin; the needle points down (-y). */
import {
  CanvasTexture, ConeGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial, SRGBColorSpace,
} from './three/three.module.min.js';

const HUB = 9;

function scale(length, radius) {
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
  canvas.width = 512; canvas.height = 512;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 512, 512);
  ctx.fillStyle = '#2b3a55';
  const step = radius > 4 ? 2.4 : 1.2, px = 512 / length;
  for (let k = 1; k * step < length - 6; k++) {
    const wide = k % 5 === 0;
    ctx.fillRect(150, 512 - (k * step + 1) * px, wide ? 130 : 75, wide ? 4 : 2.6);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/** `needle`: length of the needle; `radius`, `barrel`: the glass; `hub`, `fluid`: colours; `full`: 0..1 at the start. */
export function makeSyringe({ needle, radius = 6, barrel = 62, hub = '#3a9a5c', fluid = '#8fd0ee', full = .6 }) {
  const group = new Group();
  const part = (geometry, y, look) => {
    const mesh = new Mesh(geometry, new MeshStandardMaterial(look));
    mesh.position.y = y;
    mesh.castShadow = !look.transparent;
    group.add(mesh);
    return mesh;
  };
  const start = needle + HUB, wide = radius > 4 ? .62 : .42;
  const steel = { color: '#c9d2dc', roughness: .28, metalness: .35 };
  part(new CylinderGeometry(wide, wide, needle - 2.6, 14).translate(0, (needle - 2.6) / 2, 0), 2.6, steel);
  part(new ConeGeometry(wide, 2.6, 14).rotateX(Math.PI), 1.3, steel);
  part(new CylinderGeometry(radius * .52, 1.5, HUB, 24), needle + HUB / 2, { color: hub, roughness: .45 });
  part(new CylinderGeometry(radius, radius * .55, 2.4, 32), start + 1, { color: '#f4f8fc', roughness: .3 });
  const liquid = part(new CylinderGeometry(radius - .8, radius - .8, 1, 32).translate(0, .5, 0), start + 2, { color: fluid, roughness: .25 });
  const stopper = part(new CylinderGeometry(radius - .5, radius - .5, 5, 32), 0, { color: '#30353e', roughness: .7 });
  const rod = part(new CylinderGeometry(radius * .34, radius * .34, barrel, 16).translate(0, barrel / 2, 0), 0, { color: '#f7fafd', roughness: .5 });
  const thumb = part(new CylinderGeometry(radius * 1.05, radius * 1.05, 2, 32), 0, { color: '#f7fafd', roughness: .5 });
  const glass = part(new CylinderGeometry(radius, radius, barrel, 40, 1, true), start + 2 + barrel / 2,
    { color: '#ffffff', roughness: .12, transparent: true, opacity: .34, depthWrite: false, map: scale(barrel, radius) });
  glass.renderOrder = 30;                             // after the see-through skin
  part(new CylinderGeometry(radius * 1.75, radius * 1.75, 1.8, 36), start + 2 + barrel, { color: '#eef4fa', roughness: .3 });

  /** Moves the plunger: 0 = empty, 1 = full. */
  group.fill = (amount, color) => {
    const height = Math.max(.001, amount * (barrel - 9));
    liquid.scale.y = height;
    liquid.visible = amount > .005;
    if (color) liquid.material.color.set(color);
    stopper.position.y = start + 2 + height + 2.5;
    rod.position.y = start + 2 + height + 5;
    thumb.position.y = start + 2 + height + 5 + barrel;
    group.amount = amount;
  };
  group.start = () => group.fill(full, fluid);
  group.long = start + 2 + barrel;                    // from the tip to the end of the glass
  group.start();
  return group;
}
