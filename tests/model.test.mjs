import test from 'node:test';
import assert from 'node:assert/strict';
import { serialize, restore, mergeText, editText, ordered, connect } from '../ui/model.js';
test('parallel text editing', () => {
  const init = editText(null, 'Идея');
  const a = editText(init, 'Идея!');
  const b = editText(init, 'Моя Идея');
  assert.equal(mergeText(a, b).instruction, 'Моя Идея!');
});
test('links and reference matching', () => {
  const doc = {
    id: 'a',
    name: 'A',
    blocks: [
      { number: '1', title: 'Тема' },
      { number: '2', title: 'Тема' },
    ],
  };
  const s = {
    name: 'Моя',
    mode: 'new',
    nodes: [
      { id: 'a', kind: 'block', doc: 'a', block: 1 },
      { id: 'b', kind: 'transform', rule: 'short' },
    ],
    edges: [],
  };
  connect(s, 'a', 'b');
  assert.throws(() => connect(s, 'b', 'b'));
  connect(s, 'b', 'output', 1);
  connect(s, 'a', 'output', 0);
  assert.deepEqual(
    ordered(s, [doc]).map((x) => x.source),
    ['b', 'a'],
  );
  const file = serialize(s, [doc]);
  const { sheet } = restore(file, [{ ...doc, id: 'changed', blocks: doc.blocks.slice().reverse() }]);
  assert.equal(sheet.nodes[0].block, 0);
  assert.equal(sheet.nodes[0].doc, 'changed');
  assert.equal(sheet.edges.length, 3);
});
test('source references wait for missing files and template', () => {
  const old = {
    version: 1,
    count: 1,
    flows: [
      {
        rule: 'short',
        inputs: [{ source: 1, title: 'Пункт', number: '1', index: 0, tables: false }],
        target: { title: 'Раздел', index: 0 },
      },
    ],
  };
  const doc = { id: 'a', blocks: [{ title: 'Пункт', number: '1' }] };
  assert.equal(restore(old, []).waiting, true);
  assert.equal(restore(old, [doc]).waiting, true);
  const { sheet } = restore(old, [doc], { id: 'b', blocks: [{ title: 'Раздел' }] });
  assert.equal(sheet.edges[0].section, 0);
  assert.equal(sheet.edges[0].rule, 'short');
  assert.equal(sheet.nodes[0].tables, false);
});
test('new graphs reject directional cycles and keep disconnects independent', () => {
  const s = {
    nodes: [
      { id: 'x', kind: 'transform' },
      { id: 'y', kind: 'transform' },
    ],
    edges: [],
  };
  const key = connect(s, 'x', 'y');
  assert.equal(connect(s, 'x', 'y'), key);
  assert.equal(s.edges.length, 1);
  assert.throws(() => connect(s, 'y', 'x'));
});
test('malformed imports cannot persist broken waiting state', () => {
  assert.throws(() => restore({ count: 5, version: 2, sources: {}, nodes: {}, edges: [] }, []));
});
