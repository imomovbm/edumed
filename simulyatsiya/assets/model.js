/* Unpacks an anatomy model (models/*.js, written by tools/build_models.py). */
import { BufferAttribute, BufferGeometry } from './three/three.module.min.js';

const STEPS = 16383;                                  // positions are stored as 14-bit steps inside each part's box

/** → [{name, kind, geometry}] */
export function unpack(model, data) {
  const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
  return model.parts.map(({ name, kind, box, v, t, at }) => {
    const next = () => {
      let value = 0, shift = 0, byte;
      do { byte = bytes[at++]; value |= (byte & 127) << shift; shift += 7; } while (byte & 128);
      return value;
    };
    const position = new Float32Array(v * 3), index = new Uint32Array(t * 3);
    for (let axis = 0; axis < 3; axis++) {            // each axis: differences between neighbours
      for (let i = 0, sum = 0; i < v; i++) {
        const step = next();
        sum += step & 1 ? -(step + 1) / 2 : step / 2;
        position[i * 3 + axis] = box[axis] + sum / STEPS * box[axis + 3];
      }
    }
    for (let i = 0, newest = 0; i < index.length; i++) {   // triangles: how long ago a corner was first used
      const back = next();
      index[i] = newest - back;
      if (!back) newest++;
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(position, 3));
    geometry.setIndex(new BufferAttribute(index, 1));
    geometry.computeVertexNormals();
    return { name, kind, geometry };
  });
}
