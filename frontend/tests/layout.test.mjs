import test from 'node:test';
import assert from 'node:assert/strict';
import { arrange, corridors } from '../src/layout.js';

test('alignment follows template section and source order without changing a sheet', () => {
  const docs = [{ id: 'first' }, { id: 'second' }];
  const sheet = {
    mode: 'template',
    nodes: ['a', 'b', 'c', 'd'].map((id, i) => ({
      id,
      kind: 'block',
      doc: i % 2 ? 'first' : 'second',
      block: 3 - i,
    })),
    edges: ['a', 'b', 'c', 'd'].map((source, i) => ({
      id: String(i),
      source,
      target: 'output',
      section: i === 2 ? 0 : 1,
    })),
  };
  const initial = structuredClone(sheet);
  const sizes = new Map(sheet.nodes.map(({ id }, i) => [id, { height: 120 + i * 65, width: 275 }]));
  const pos = arrange(sheet, docs, sizes);
  assert.deepEqual(sheet, initial);
  const order = ['c', 'd', 'b', 'a'];
  for (const [i, id] of order.entries()) {
    if (i > 0) {
      const prev = order[i - 1];
      assert.ok(pos.get(prev).y + sizes.get(prev).height < pos.get(id).y);
    }
  }
  for (const node of sheet.nodes) Object.assign(node, pos.get(node.id));
  assert.deepEqual(arrange(sheet, docs, sizes), pos);
});

test('direct wire skirts two consecutive transforms on the side of its output row', () => {
  const boxes = [
    { id: 't1', x: 200, y: 40, width: 320, height: 400, inputs: [{ source: 's' }] },
    { id: 't2', x: 710, y: 40, width: 320, height: 400, inputs: [{ source: 't1' }] },
    {
      id: 'output',
      x: 1230,
      y: 0,
      width: 326,
      height: 400,
      inputs: [
        { id: 'via', source: 't2' },
        { id: 'direct', source: 's' },
      ],
    },
  ];
  const route = () => corridors(boxes, 0, 120, 1230, 170, 'output', 'direct');
  const lower = route();
  assert.equal(lower.length, 2);
  assert.ok(lower.every((lane) => lane.y > 440));
  boxes[2].inputs.reverse();
  assert.ok(route().every((lane) => lane.y < 40));
});
