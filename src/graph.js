import { toPoints } from './polygon.js';

const NON_VEHICLE = new Set(['footway', 'steps', 'path', 'pedestrian', 'track', 'corridor', 'construction', 'raceway', 'ladder', 'bus_stop']);
const ONEWAY_JUNCTIONS = new Set(['roundabout', 'circular']);
const ROUNDABOUT_CLASSES = new Set(['trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);
const ROUNDABOUT_MAX_RADIUS = 40;
const ROUNDABOUT_MAX_SPREAD = 0.12;
const ROUNDABOUT_MIN_ROUNDNESS = 0.9;
const directionCache = new WeakMap();

export function isVehicleWay(way) {
  return !NON_VEHICLE.has(way.cls) && Array.isArray(way.pts) && way.pts.length >= 2;
}

function looksLikeRoundabout(way) {
  const pts = way.pts;
  const count = pts.length - 1;
  if (!ROUNDABOUT_CLASSES.has(way.cls) || count < 6) {
    return false;
  }
  const first = pts[0];
  const last = pts[count];
  if (Math.abs(first[0] - last[0]) > 1e-3 || Math.abs(first[1] - last[1]) > 1e-3) {
    return false;
  }
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < count; i++) {
    cx += pts[i][0];
    cz += pts[i][1];
  }
  cx /= count;
  cz /= count;
  let mean = 0;
  for (let i = 0; i < count; i++) {
    mean += Math.hypot(pts[i][0] - cx, pts[i][1] - cz);
  }
  mean /= count;
  let spread = 0;
  let area = 0;
  let perimeter = 0;
  for (let i = 0; i < count; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    spread += (Math.hypot(a[0] - cx, a[1] - cz) - mean) ** 2;
    area += a[0] * b[1] - b[0] * a[1];
    perimeter += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  spread = Math.sqrt(spread / count) / (mean || 1);
  area *= 0.5;
  const roundness = (4 * Math.PI * Math.abs(area)) / (perimeter * perimeter || 1);
  return mean <= ROUNDABOUT_MAX_RADIUS && spread <= ROUNDABOUT_MAX_SPREAD && roundness >= ROUNDABOUT_MIN_ROUNDNESS && area < 0;
}

export function wayDirection(way) {
  let direction = directionCache.get(way);
  if (direction !== undefined) {
    return direction;
  }
  if (way.oneway === true) {
    direction = 1;
  } else if (way.oneway === -1) {
    direction = -1;
  } else if (way.oneway === false) {
    direction = 0;
  } else if (ONEWAY_JUNCTIONS.has(way.junction) || looksLikeRoundabout(way)) {
    direction = 1;
  } else {
    direction = 0;
  }
  directionCache.set(way, direction);
  return direction;
}

function laneValue(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

export function directionalLanes(way) {
  const total = laneValue(way.lanes);
  const forwardTag = laneValue(way.lanesFwd);
  const backwardTag = laneValue(way.lanesBwd);
  const direction = wayDirection(way);
  if (direction !== 0) {
    const travel = (direction > 0 ? forwardTag : backwardTag) ?? total;
    if (travel === null) {
      return { total: null, forward: null, backward: null };
    }
    return { total: total ?? travel, forward: travel, backward: 0 };
  }
  if (forwardTag !== null || backwardTag !== null) {
    const forward = forwardTag ?? (total !== null && backwardTag !== null ? Math.max(1, total - backwardTag) : null);
    const backward = backwardTag ?? (total !== null && forwardTag !== null ? Math.max(1, total - forwardTag) : null);
    const sum = forward !== null && backward !== null ? (total ?? forward + backward) : null;
    return { total: sum, forward, backward };
  }
  if (total === null) {
    return { total: null, forward: null, backward: null };
  }
  return { total, forward: Math.max(1, Math.ceil(total / 2)), backward: Math.max(1, Math.floor(total / 2)) };
}

function nodeKey(p) {
  return `${p.x.toFixed(1)},${p.z.toFixed(1)}`;
}

function pointNode(graph, p) {
  const key = nodeKey(p);
  let id = graph.index.get(key);
  if (id === undefined) {
    id = graph.nodes.length;
    graph.index.set(key, id);
    graph.nodes.push({ id, x: p.x, z: p.z, edges: [], component: -1 });
  }
  return id;
}

function segmentLength(a, b) {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

function finishOrder(graph) {
  const count = graph.nodes.length;
  const seen = new Uint8Array(count);
  const order = [];
  const stack = [];
  const cursor = new Int32Array(count);
  for (let root = 0; root < count; root++) {
    if (seen[root]) {
      continue;
    }
    seen[root] = 1;
    stack.push(root);
    while (stack.length > 0) {
      const node = stack[stack.length - 1];
      const edges = graph.nodes[node].edges;
      if (cursor[node] < edges.length) {
        const next = graph.edges[edges[cursor[node]++]].to;
        if (!seen[next]) {
          seen[next] = 1;
          stack.push(next);
        }
      } else {
        stack.pop();
        order.push(node);
      }
    }
  }
  return order;
}

function labelComponents(graph) {
  const count = graph.nodes.length;
  const incoming = Array.from({ length: count }, () => []);
  for (const edge of graph.edges) {
    incoming[edge.to].push(edge.from);
  }
  const order = finishOrder(graph);
  const sizes = [];
  const stack = [];
  for (let i = order.length - 1; i >= 0; i--) {
    const root = order[i];
    if (graph.nodes[root].component >= 0) {
      continue;
    }
    const label = sizes.length;
    let size = 0;
    graph.nodes[root].component = label;
    stack.push(root);
    while (stack.length > 0) {
      const node = stack.pop();
      size++;
      for (const prev of incoming[node]) {
        if (graph.nodes[prev].component < 0) {
          graph.nodes[prev].component = label;
          stack.push(prev);
        }
      }
    }
    sizes.push(size);
  }
  let main = -1;
  for (let c = 0; c < sizes.length; c++) {
    if (main < 0 || sizes[c] > sizes[main]) {
      main = c;
    }
  }
  graph.components = sizes.length;
  graph.mainComponent = main;
  for (const node of graph.nodes) {
    node.routable = node.component === main;
  }
  for (const edge of graph.edges) {
    edge.routable = graph.nodes[edge.from].routable && graph.nodes[edge.to].routable;
  }
}

export function buildRoadGraph(roads, options = {}) {
  const contains = typeof options.contains === 'function' ? options.contains : null;
  const graph = { nodes: [], edges: [], index: new Map(), components: 0, mainComponent: -1 };
  for (const way of roads) {
    if (!isVehicleWay(way)) {
      continue;
    }
    const pts = toPoints(way.pts);
    const direction = wayDirection(way);
    const oneway = direction !== 0;
    const ordered = direction === -1 ? pts.slice().reverse() : pts;
    const lanes = directionalLanes(way);
    const forwardLanes = lanes.forward;
    const backwardLanes = oneway ? null : lanes.backward;
    for (let i = 1; i < ordered.length; i++) {
      const a = ordered[i - 1];
      const b = ordered[i];
      if (contains && (!contains(a.x, a.z) || !contains(b.x, b.z))) {
        continue;
      }
      const from = pointNode(graph, a);
      const to = pointNode(graph, b);
      if (to === from) {
        continue;
      }
      const edge = {
        id: graph.edges.length,
        from,
        to,
        length: segmentLength(a, b),
        cls: way.cls,
        wayId: way.id,
        lanes: forwardLanes,
        lanesTotal: lanes.total,
        maxspeed: way.maxspeed ?? null,
        oneway,
        routable: true
      };
      graph.edges.push(edge);
      graph.nodes[from].edges.push(edge.id);
      if (!oneway) {
        const back = { ...edge, id: graph.edges.length, from: to, to: from, lanes: backwardLanes };
        graph.edges.push(back);
        graph.nodes[to].edges.push(back.id);
      }
    }
  }
  labelComponents(graph);
  return graph;
}
