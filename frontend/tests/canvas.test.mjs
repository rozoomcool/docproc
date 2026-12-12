import test from 'node:test';
import assert from 'node:assert/strict';
import { cardsFor, shareProject, syncCards, shareJobs, shareEdges } from '../src/canvas.js';
import { fresh, blockNode, connect, transformNode, ordered } from '../src/model.js';
const docs = [{ id: 'a', blocks: [{ title: 'Один' }, { title: 'Два' }] }];
function graph() {
  const s = { ...fresh('Сборка'), template: 't', manual_order: true };
  s.nodes.push(blockNode('a', 0, 10, 10), blockNode('a', 1, 20, 20));
  for (const n of s.nodes) connect(s, n.id, 'output', 0);
  return s;
}
test('commit and acknowledgement preserve graph references and measurements', () => {
  const s = graph(),
    first = { rev: 4, docs: ['a'], sheets: [s] };
  const next = structuredClone(first);
  next.sheets[0].nodes[0].x += 20;
  const draft = shareProject(first, next);
  const ack = shareProject(draft, { ...structuredClone(next), rev: 5 });
  assert.equal(ack.sheets, draft.sheets);
  assert.equal(ack.docs, first.docs);
  assert.equal(draft.sheets[0].edges, s.edges);
  assert.equal(ack.sheets[0].nodes[1], s.nodes[1]);
  assert.equal(s.nodes[0].x, 10);
  const current = cardsFor(s, docs, null, []);
  current[0].measured = { width: 275, height: 204 };
  const synced = syncCards(current, cardsFor(ack.sheets[0], docs, null, []));
  assert.equal(synced[0].position.x, 30);
  assert.equal(synced[0].data, current[0].data);
  assert.equal(synced[0].measured, current[0].measured);
  assert.equal(synced[1], current[1]);
  assert.equal(synced[2], current[2]);
});
test('remote edits update content without interrupting an active local drag', () => {
  const s = graph();
  const nodes = cardsFor(s, docs, null, []);
  nodes[0].dragging = true;
  nodes[0].position = { x: 76, y: 133 };
  s.nodes[0].tables = false;
  s.edges.splice(1, 1);
  const result = syncCards(
    nodes,
    cardsFor(s, docs, null, []),
    new Map([[s.nodes[0].id, { x: 1, y: 1 }]]),
  );
  assert.equal(result[0].data.n.tables, false);
  assert.equal(result[0].position, nodes[0].position);
  assert.equal(result[2].data.inputs.length, 1);
  assert.equal(result[2].data.inputs[0].label, 'Один');
});
test('input index preserves both connection order and template source order', () => {
  const s = graph();
  s.edges = [];
  const t = transformNode(0, 0);
  s.nodes.push(t);
  connect(s, s.nodes[0].id, t.id);
  connect(s, s.nodes[1].id, 'output', 0);
  connect(s, t.id, 'output', 0);
  const ids = s.edges.map((e) => e.id);
  assert.equal(ordered(s, docs)[0].id, ids[1]);
  s.manual_order = false;
  assert.equal(ordered(s, docs)[0].id, ids[2]);
  assert.deepEqual(
    s.edges.map((e) => e.id),
    ids,
  );
});

test('idle polling and unrelated moves keep job and edge references', () => {
  const jobs = [{ id: 'one', nodes: { a: 'running' }, warnings: ['test'], seconds: 2 }];
  const edges = [
    { id: 'a', source: '1', target: 'output' },
    { id: 'b', source: '2', target: 'output' },
  ];
  assert.equal(shareJobs(jobs, structuredClone(jobs)), jobs);
  const changed = shareJobs(jobs, [{ ...jobs[0], seconds: 3, nodes: { a: 'running' } }]);
  assert.notEqual(changed, jobs);
  assert.equal(changed[0].nodes, jobs[0].nodes);
  assert.equal(shareEdges(edges, structuredClone(edges)), edges);
  const updated = shareEdges(edges, [{ ...edges[0], selected: true }, { ...edges[1] }]);
  assert.equal(updated[1], edges[1]);
  assert.equal(updated[0].selected, true);
});

test('transform results distinguish multiple routes, edge rules and unused nodes', () => {
  const s = graph();
  s.nodes.push(...['a1', 'a2', 'unused'].map((id) => ({ ...transformNode(), id })));
  const job = {
    id: 'one',
    nodes: { a1: 'done', a2: 'done', output: 'done' },
    effects: [
      { node: 'a1', status: 'changed', section: 0 },
      { node: 'a1', status: 'unchanged', section: 1 },
      { node: 'a2', status: 'empty', section: 1 },
      { node: 'a2', edge: 'e1', status: 'changed', section: 2 },
    ],
    warnings: [],
  };
  const phases = cardsFor(s, docs, null, [], job.nodes, job.effects)
    .filter((c) => c.data.n.kind === 'transform')
    .map((c) => c.data.phase);
  assert.deepEqual(phases, ['partial', 'empty', 'unlinked']);
  const jobs = [job];
  assert.equal(shareJobs(jobs, structuredClone(jobs)), jobs);
});
