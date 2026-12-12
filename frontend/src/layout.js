import { graphIndex, ordered } from './model.js';

const rowGap = 40;
const columnGap = 184;

// Place variable-height cards as close as possible to their requested port
// centres. Subtracting the packed offsets reduces this to isotonic regression.
function pack(rows) {
  const pools = [];
  let offset = 0;
  for (const item of rows) {
    item.offset = offset;
    const value = item.ideal - offset - item.out;
    let group = { count: 1, mean: value };
    while (pools.length && pools.at(-1).mean > group.mean) {
      const prev = pools.pop();
      const count = prev.count + group.count;
      group = { count, mean: (prev.mean * prev.count + group.mean * group.count) / count };
    }
    pools.push(group);
    offset += item.height + rowGap;
  }
  let i = 0;
  for (const pool of pools) {
    for (let j = 0; j < pool.count; j++, i++) rows[i].y = pool.mean + rows[i].offset;
  }
}

// Work backwards from actual input rows, not source creation order. Neither
// the edge list nor the order used to assemble the document may be permuted.
export function arrange(sheet, docs, measures = new Map()) {
  const index = graphIndex(sheet);
  const items = new Map();
  for (const n of [...sheet.nodes, { id: 'output', kind: 'output' }]) {
    const m = measures.get(n.id);
    const output = n.id === 'output';
    const parents = output ? ordered(sheet, docs, index) : index.inputs.get(n.id) || [];
    const transform = n.kind === 'transform';
    const width = m?.width || (transform || output ? 326 : 275);
    const height =
      m?.height || (output ? 220 + 40 * parents.length : transform ? 380 + 54 * parents.length : 220);
    items.set(n.id, {
      id: n.id,
      parents,
      width,
      height,
      out: m?.out ?? height / 2,
      depth: output ? 0 : 1,
      remaining: 0,
      wants: [],
      ports: parents.map((e, i) => m?.ports?.get(e.id) ?? (transform ? 110 + 54 * i : 145 + 40 * i)),
    });
  }
  for (const edge of sheet.edges) items.get(edge.source).remaining++;
  const queue = [...items.values()].filter((v) => !v.remaining);
  const layers = [];
  for (let i = 0; i < queue.length; i++) {
    const target = queue[i];
    (layers[target.depth] ||= []).push(target);
    for (const e of target.parents) {
      const src = items.get(e.source);
      src.depth = Math.max(src.depth, target.depth + 1);
      if (--src.remaining === 0) queue.push(src);
    }
  }
  if (queue.length !== items.size) throw Error('Нельзя выровнять схему с циклом');
  let right = 0;
  let bottom = 0;
  for (const layer of layers) {
    const linked = [],
      loose = [];
    let width = 0;
    for (const v of layer) {
      width = Math.max(width, v.width);
      if (v.wants.length) {
        v.wants.sort((a, b) => a - b);
        const mid = Math.floor(v.wants.length / 2);
        v.ideal = (v.wants[mid] + v.wants[v.wants.length - 1 - mid]) / 2;
        linked.push(v);
      } else loose.push(v);
    }
    linked.sort((a, b) => a.ideal - b.ideal || a.wants[0] - b.wants[0]);
    pack(linked);
    // Detached work stays below connected branches and never interleaves them.
    const extra = Math.min(196, Math.max(0, linked.length - 2) * 22);
    right -= layer === layers[0] ? 0 : columnGap + extra;
    for (const v of [...linked, ...loose]) {
      v.x = right - v.width;
      if (!v.wants.length) v.y = bottom;
      bottom = Math.max(bottom, v.y + v.height + rowGap);
      v.parents.forEach((e, i) => items.get(e.source).wants.push(v.y + v.ports[i]));
    }
    right -= width;
  }
  let top = 0;
  for (const v of items.values()) top = Math.min(top, v.y);
  return new Map(
    [...items].map(([id, v]) => [
      id,
      {
        x: Math.round(v.x - right + 40),
        y: Math.round(v.y - top + 40),
      },
    ]),
  );
}

// Intermediate columns may contain cards when a source feeds both Output
// and a transform. Cross each such column in a free horizontal lane.
export function corridors(boxes, sx, sy, tx, ty, target, edge) {
  const spans = [];
  const inputs = boxes.find((b) => b.id === target)?.inputs || [];
  const row = inputs.findIndex((e) => e.id === edge);
  const above = new Set(),
    below = new Set();
  // Follow the neighbouring rows back through all skipped columns. A direct
  // wire to row 2 should always pass below the transform feeding row 1.
  if (row >= 0) {
    inputs.forEach((e, i) => {
      if (i < row) above.add(e.source);
      if (i > row) below.add(e.source);
    });
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      if (b.x <= sx) break;
      for (const side of [above, below]) {
        if (side.has(b.id)) for (const e of b.inputs) side.add(e.source);
      }
    }
  }
  for (const b of boxes) {
    if (b.x < sx + 24 || b.x + b.width > tx - 24) continue;
    const prev = spans.at(-1);
    if (prev && prev.right + 36 >= b.x) {
      prev.right = Math.max(prev.right, b.x + b.width);
      prev.obstacles.push(b);
    } else spans.push({ left: b.x, right: b.x + b.width, obstacles: [b] });
  }
  return spans.map(({ left, right, obstacles }) => {
    let goal = sy + ((ty - sy) * ((left + right) / 2 - sx)) / (tx - sx);
    let floor = -Infinity,
      ceiling = Infinity;
    const intervals = [];
    for (const b of obstacles.sort((a, b) => a.y - b.y)) {
      const low = b.y - 16,
        high = b.y + b.height + 16;
      if (above.has(b.id)) floor = Math.max(floor, high);
      if (below.has(b.id)) ceiling = Math.min(ceiling, low);
      const prev = intervals.at(-1);
      if (prev && prev.high >= low) prev.high = Math.max(prev.high, high);
      else intervals.push({ low, high });
    }
    if (floor <= ceiling) goal = Math.max(floor, Math.min(ceiling, goal));
    const hit = intervals.find((r) => goal > r.low && goal < r.high);
    const y = !hit ? goal : goal - hit.low <= hit.high - goal ? hit.low : hit.high;
    return { left: left - 10, right: right + 10, y };
  });
}

export function cable(sx, sy, tx, ty, lanes = []) {
  let x = sx,
    y = sy;
  let path = 'M ' + x + ' ' + y;
  const segments = [];
  function curve(u, v) {
    const dx = u - x;
    const stub = Math.max(0, Math.min(14, dx / 8));
    const bend = Math.max(46, (dx - 2 * stub) * 0.46);
    if (Math.abs(y - v) < 0.1 && dx >= 0) path += ` L ${u} ${v}`;
    else {
      const start = x + stub,
        end = u - stub;
      path += ` H ${start} C ${start + bend} ${y} ${end - bend} ${v} ${end} ${v} H ${u}`;
    }
    segments.push({ x: (x + u) / 2, y: (y + v) / 2, width: dx });
    x = u;
    y = v;
  }
  for (const lane of lanes) {
    curve(lane.left, lane.y);
    path += ' H ' + lane.right;
    x = lane.right;
  }
  curve(tx, ty);
  const label = segments.reduce((a, b) => (a.width >= b.width ? a : b));
  return { path, labelX: label.x, labelY: label.y };
}
