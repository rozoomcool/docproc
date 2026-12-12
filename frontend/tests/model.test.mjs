import test from 'node:test';
import assert from 'node:assert/strict';
import {
  serialize,
  restore,
  mergeText,
  editText,
  ordered,
  connect,
  moveInput,
  documentNode,
  attachSources,
  replaceTarget,
} from '../src/model.js';
test('template replacement reports shifted matches separately from lost titles', () => {
  const section = (number, title = 'Контроль качества') => ({ number, title });
  const before = { blocks: [section('1.1'), section('1.2'), section('2', 'Отчёт')] };
  const after = { id: 'next', blocks: [section('1.1'), section('1.2', 'Проверка')] };
  const sheet = { edges: [0, 1, 2].map((section) => ({ section })) };
  const review = new Set();
  assert.equal(replaceTarget(sheet, before, after, review), 1);
  assert.deepEqual([...review], ['Контроль качества → 1.1']);
  assert.deepEqual(
    sheet.edges.map((e) => e.section),
    [0, 0, null],
  );
});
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

test('a move replays against edge ids, preserving transform inputs and concurrent changes', () => {
  const output = (id) => ({ id, target: 'output', source: id + '-node' });
  const a = output('a'),
    b = output('b'),
    c = output('c');
  const first = { id: '1', target: c.source },
    second = { id: '2', target: c.source };
  const s = { mode: 'new', nodes: [], edges: [a, first, b, second, c] };
  const move = () => moveInput(s, 'output', 'a', 'c', true);
  s.edges.unshift(output('added'));
  b.instruction = 'Оставить ссылки';
  move();
  assert.deepEqual(s.edges.slice(1), [first, b, second, c, a]);
  move();
  assert.deepEqual(s.edges.slice(1), [first, b, second, c, a]);
  moveInput(s, 'output', 'c', 'b', false);
  assert.deepEqual(s.edges.slice(1), [first, c, b, second, a]);
  assert.equal(s.edges[2], c);
  s.edges.splice(2, 1);
  move();
  moveInput(s, 'output', 'b', '1', false);
  s.mode = 'template';
  moveInput(s, 'output', 'b', 'a', true);
  assert.deepEqual(
    ordered(s, []).map((e) => e.id),
    ['added', 'a', 'b'],
  );
  s.template = 'assigned';
  moveInput(s, 'output', 'b', 'a', false);
  assert.deepEqual(s.edges.slice(1), [first, second, a, b]);
});

test('document sources stay compact, replay safely and keep transform order independent of Output', () => {
  const docs = ['a', 'b'].map((id) => ({
    id,
    name: id + '.docx',
    blocks: Array(10000).fill({ title: 'Заголовок' }),
  }));
  const s = {
    mode: 'template',
    template: 't',
    nodes: [{ id: 'mix', kind: 'transform', rule: 'direct', x: 400, y: 10 }],
    edges: [],
  };
  const edit = attachSources(
    'mix',
    docs.map((d) => documentNode(d.id)),
  );
  edit(s);
  edit(s);
  attachSources('mix', [documentNode('a')])(s);
  assert.equal(s.nodes.length, 3);
  assert.equal(s.edges.length, 2);
  assert.notEqual(s.nodes[1].y, s.nodes[2].y);
  connect(s, 'mix', 'output', 0);
  const [a, b, out] = s.edges;
  moveInput(s, 'mix', b.id, a.id, false);
  moveInput(s, 'mix', b.id, out.id, true);
  assert.deepEqual(s.edges, [b, a, out]);
  const template = { id: 't', name: 'sample.docx', blocks: [{ title: 'Раздел' }] };
  const file = serialize(s, docs, template);
  assert.ok(JSON.stringify(file).length < 2000);
  const { sheet } = restore(file, docs, template);
  assert.deepEqual(
    sheet.edges.slice(0, 2).map((e) => sheet.nodes.find((n) => n.id === e.source).doc),
    ['b', 'a'],
  );
  assert.deepEqual(
    sheet.nodes.map((n) => n.kind),
    ['transform', 'document', 'document'],
  );
  assert.equal(sheet.edges[2].section, 0);
});
