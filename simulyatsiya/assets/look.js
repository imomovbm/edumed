/* Colours, materials and light shared by the body and the tissue block. */
import {
  CanvasTexture, Color, DirectionalLight, DoubleSide, FrontSide, HemisphereLight, MathUtils, MeshBasicMaterial,
  MeshStandardMaterial, Texture, Vector3, Vector4,
} from './three/three.module.min.js';

const LOOK = {                                        // kind: [colour, roughness]
  skin: ['#e6b89c', .62], cloth: ['#86b4c9', .95], drape: ['#86b4c9', .95], couch: ['#dbe3ee', .92], band: ['#2a72c4', .55],
  bone: ['#eee5d0', .75], muscle: ['#ad443c', .48], tendon: ['#e8e0cc', .5], organ: ['#d68c7d', .48],
  vein: ['#3b65c8', .38], artery: ['#d2342a', .38], nerve: ['#f2c12c', .45],
};
export const ZONE_COLORS = { hover: '#4e73df', ok: '#139a6b', bad: '#d8362a' };

/* All materials can turn see-through ("ghost" 1 = solid): the rim stays visible, like glass. */
const GHOST = `
  float rim = pow(1. - abs(dot(normalize(vViewPosition), normal)), 2.);
  diffuseColor.a = ghost > .99 ? 1. : min(1., ghost + rim * .5 * smoothstep(0., .1, ghost));`;

/* The skin also carries the zones (red channel: outlines, green: quiet fill, blue: active fill), the
   veins that shine through and swell under the tourniquet, a little natural unevenness, and the fold
   that two fingers pinch at the site: `fold` is the place and the height, long along `crest`. */
const SKIN_SHAPE = `
  vec3 off = position - fold.xyz, side = cross(foldOut, crest);
  float u = dot(off, side) / 12., w = dot(off, crest) / 28., deep = dot(off, foldOut) / 30.;
  float lift = fold.w * exp(-u * u - w * w - deep * deep);
  objectNormal = normalize(objectNormal + 2. * lift * (side * u / 12. + crest * w / 28.));`;
const SKIN_HEAD = `
  uniform sampler2D zoneMap, veinMap;
  uniform vec4 zoneBox, veinBox;
  uniform vec3 zoneColor;
  uniform float swell, zoneFloor;
  uniform mat3 normalMatrix;
  vec3 zone;
  float grain(vec3 p) { p = fract(p * .3183099 + .1) * 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float cloud(vec3 p) {
    vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); vec2 e = vec2(1., 0.);
    return mix(mix(mix(grain(i), grain(i + e.xyy), f.x), mix(grain(i + e.yxy), grain(i + e.xxy), f.x), f.y),
               mix(mix(grain(i + e.yyx), grain(i + e.xyx), f.x), mix(grain(i + e.yxx), grain(i + 1.), f.x), f.y), f.z);
  }
  vec2 within(vec4 box) { return (vSpot.xy - box.xy) / (box.zw - box.xy); }
  float veinAt(vec2 uv) { return texture2D(veinMap, uv).r * step(0., uv.x) * step(uv.x, 1.) * step(0., uv.y) * step(uv.y, 1.); }`;
const SKIN_COLOR = `
  float facing = normalize(vFace).z, seen = smoothstep(.1, .36, facing) * smoothstep(zoneFloor - 6., zoneFloor + 6., vSpot.z);
  zone = texture2D(zoneMap, within(zoneBox)).rgb * seen;
  float uneven = cloud(vSpot * .03) * .6 + cloud(vSpot * .1) * .4;
  diffuseColor.rgb *= mix(vec3(.94, .89, .87), vec3(1.04, 1.05, 1.05), uneven) * (.97 + .06 * cloud(vSpot * 1.3));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.17, .27, .40), veinAt(within(veinBox)) * smoothstep(-.2, .3, facing) * (.14 + .34 * swell));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.12, .15, .28), zone.g * .13);
  diffuseColor.rgb = mix(diffuseColor.rgb, zoneColor, zone.b * .6);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.10, .06, .05), zone.r * .85);`;
const SKIN_NORMAL = `
  vec2 at = within(veinBox), dx = vec2(1. / float(textureSize(veinMap, 0).x), 0.), dy = vec2(0., 1. / float(textureSize(veinMap, 0).y));
  normal = normalize(normal - normalMatrix * vec3(veinAt(at + dx) - veinAt(at - dx), veinAt(at + dy) - veinAt(at - dy), 0.) * swell * 1.5);`;

export function makeMaterial(kind, extra) {
  const [color, roughness] = LOOK[kind];
  const material = new MeshStandardMaterial({ color, roughness, side: kind === 'cloth' || kind === 'drape' ? DoubleSide : FrontSide });
  const ghost = { value: 1 };
  material.userData.ghost = ghost;
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { ghost }, extra);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSpot, vFace;${extra ? '\nuniform vec4 fold; uniform vec3 foldOut, crest;' : ''}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>${extra ? SKIN_SHAPE : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvSpot = position; vFace = normal;${extra ? 'transformed += foldOut * lift;' : ''}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float ghost;\nvarying vec3 vSpot, vFace;${extra ? SKIN_HEAD : ''}`)
      .replace('#include <color_fragment>', `#include <color_fragment>${extra ? SKIN_COLOR : ''}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>${extra ? SKIN_NORMAL : ''}${GHOST}
        ${extra ? 'diffuseColor.a = max(diffuseColor.a, max(zone.r * .8, zone.b * .45));' : ''}`);
  };
  material.customProgramCacheKey = () => (extra ? 'skin' : 'part');
  return material;
}

/** The skin's extra inputs. The canvas holds the zones, `zoneBox` is its place in mm, and only skin in front of
    `zoneFloor` shows them; `veins`: {box, src} from the model. */
export function skinInputs(canvas, zoneBox, zoneFloor, veins, loaded) {
  const nothing = document.createElement('canvas');
  nothing.width = nothing.height = 2;
  const map = new CanvasTexture(canvas), veinMap = new Texture(nothing);
  map.anisotropy = 4;
  veinMap.needsUpdate = true;
  if (veins) {
    const image = new Image();
    image.onload = () => { veinMap.dispose(); veinMap.image = image; veinMap.needsUpdate = true; loaded(); };
    image.src = veins.src;
  }
  return {
    zoneMap: { value: map }, zoneBox: { value: new Vector4(...zoneBox) }, zoneColor: { value: new Color(ZONE_COLORS.hover) },
    zoneFloor: { value: zoneFloor }, fold: { value: new Vector4() }, foldOut: { value: new Vector3(0, 0, 1) }, crest: { value: new Vector3(1, 0, 0) },
    veinMap: { value: veinMap }, veinBox: { value: new Vector4(...(veins?.box ?? [0, 0, 1, 1])) }, swell: { value: 0 },
  };
}

/** Fills only the depth buffer, so that a see-through part shows its front and not its inside.
    ("transparent" only puts it in the same queue as the see-through parts.) */
export const depthOnly = new MeshBasicMaterial({ colorWrite: false, transparent: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });

/** Light from the upper left, with soft shadows within `reach` mm of the origin. */
export function addLights(scene, reach) {
  scene.add(new HemisphereLight('#ffffff', '#d8c0b4', 1.55));
  const key = new DirectionalLight('#fff8f0', 2.1), { camera } = key.shadow;
  key.position.set(-.5, .8, 1.15).multiplyScalar(reach * 2);
  key.castShadow = true;
  camera.left = camera.bottom = -reach; camera.right = camera.top = reach;
  camera.near = reach * .5; camera.far = reach * 5;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.normalBias = reach / 260;
  key.shadow.bias = -.0004;
  key.shadow.radius = 6;
  key.shadow.intensity = .5;
  const fill = new DirectionalLight('#dbe6ff', .5);
  fill.position.set(1, -.3, .7);
  scene.add(key, fill);
}

/** Places the camera on the side `towards` so that all points fit into the free part of the picture
    (`pad`: left, right, top, bottom, as shares of the picture). Tells what it looks at, and the size of that in mm. */
export function aim(camera, towards, points, pad = [0, 0, 0, 0]) {
  const w = towards.clone().normalize(), u = new Vector3(0, 1, 0).cross(w).normalize(), v = w.clone().cross(u);
  const ty = Math.tan(MathUtils.degToRad(camera.fov / 2)), tx = ty * camera.aspect, [left, right, top, bottom] = pad;
  const spots = points.map(p => [p.dot(u), p.dot(v), p.dot(w)]);
  let a = 0, b = 0, distance = 1000, width, height;
  for (let round = 0; round < 12; round++) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [pa, pb, pc] of spots) {
      const s = 1 / Math.max(1, distance - pc), x = (pa - a) * s / tx, y = (pb - b) * s / ty;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    a += ((x0 + x1) / 2 - (left - right)) * tx * distance;
    b += ((y0 + y1) / 2 - (bottom - top)) * ty * distance;
    const across = (x1 - x0) / (2 - 2 * left - 2 * right), up = (y1 - y0) / (2 - 2 * top - 2 * bottom);
    width = across * 2 * tx * distance; height = up * 2 * ty * distance;
    distance *= Math.max(across, up);
  }
  const center = u.multiplyScalar(a).addScaledVector(v, b);
  camera.position.copy(center).addScaledVector(w, distance);
  camera.lookAt(center);
  return { center, width, height };
}
