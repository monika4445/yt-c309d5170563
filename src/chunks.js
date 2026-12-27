import { Group } from 'three';

function freeze(object) {
  object.updateMatrix();
  object.updateMatrixWorld(true);
  object.matrixAutoUpdate = false;
  object.traverse((node) => {
    node.matrixAutoUpdate = false;
    node.matrixWorldAutoUpdate = false;
  });
}

export class ChunkRegistry {
  constructor(root, layers) {
    this.root = root;
    this.layers = layers;
    this.groups = new Map();
    this.list = [];
  }

  defineLayer(name, config) {
    if (!this.layers[name]) {
      this.layers[name] = config;
    }
    return this.layers[name];
  }

  group(layer, cx, cz) {
    const key = `${layer}|${cx}|${cz}`;
    let entry = this.groups.get(key);
    if (!entry) {
      const config = this.layers[layer];
      if (!config) {
        throw new Error(`ChunkRegistry has no layer "${layer}"`);
      }
      const group = new Group();
      group.name = key;
      const originX = config.originX + (cx + 0.5) * config.size;
      const originZ = config.originZ + (cz + 0.5) * config.size;
      group.userData = { x: originX, z: originZ, limit: config.limit, layer };
      this.root.add(group);
      freeze(group);
      entry = group;
      this.groups.set(key, entry);
      this.list.push(entry);
    }
    return entry;
  }

  add(layer, cx, cz, object) {
    const group = this.group(layer, cx, cz);
    group.add(object);
    freeze(object);
  }

  update(cameraX, cameraZ) {
    let visible = 0;
    for (const group of this.list) {
      const { x, z, limit } = group.userData;
      const dx = x - cameraX;
      const dz = z - cameraZ;
      group.visible = dx * dx + dz * dz <= limit * limit;
      if (group.visible) {
        visible++;
      }
    }
    return visible;
  }

  count() {
    return this.list.length;
  }
}
