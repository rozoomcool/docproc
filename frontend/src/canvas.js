// Presentation data contains no viewport or drag state. A new snapshot can
// change coordinates without invalidating the content of any card.
import { heading, rules, graphIndex, ordered, documentMeta, needsTarget } from './model.js';

export function sameFields(a, b) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(b).every((key) => Object.hasOwn(a, key) && a[key] === b[key]))
  );
}

function shareList(old, next, merge) {
  if (!old) return next;
  let same = old.length === next.length;
  const items = next.map((item, i) => {
    const value = merge ? merge(old[i], item) : item;
    if (value !== old[i]) same = false;
    return value;
  });
  return same ? old : items;
}
const shareRecord = (prev, next) => (sameFields(prev, next) ? prev : next);

// Only UI snapshots share references. The base for conflict resolution and
// the mutable drafts replayed by useProject stay independent.
export function shareProject(prev, next) {
  if (!prev) return next;
  const docs = shareList(prev.docs, next.docs);
  const sheets = shareList(prev.sheets, next.sheets, (old, s) => {
    if (old?.id !== s.id) return s;
    return shareRecord(old, {
      ...s,
      nodes: shareList(old.nodes, s.nodes, shareRecord),
      edges: shareList(old.edges, s.edges, shareRecord),
    });
  });
  return shareRecord(prev, { ...next, docs, sheets });
}

export function shareJobs(prev, next) {
  return shareList(prev, next, (old, j) => {
    if (old?.id !== j.id) return j;
    return shareRecord(old, {
      ...j,
      nodes: shareRecord(old.nodes, j.nodes),
      ...(j.effects && { effects: shareList(old.effects, j.effects, shareRecord) }),
      warnings: shareList(old.warnings, j.warnings),
    });
  });
}

export function shareEdges(prev, next) {
  return shareList(prev, next, shareRecord);
}

export const effectLabels = {
  changed: 'Изменено',
  partial: 'Частично',
  unchanged: 'Без изменений',
  empty: 'Нет текста',
};

export function cardsFor(sheet, docs, template, peers, phases, effects = []) {
  const idx = graphIndex(sheet);
  const outcomes = new Map();
  for (const { node, edge, status } of effects) {
    // Rules on outgoing edges are separate steps, not the result of the node.
    if (edge) continue;
    const previous = outcomes.get(node);
    outcomes.set(node, previous && previous !== status ? 'partial' : status);
  }
  const byDoc = new Map(docs.map((d) => [d.id, d]));
  const owners = new Map();
  for (const p of peers) {
    if (p.view !== 'graph') continue;
    if (p.selected) owners.set(p.selected, p);
    if (p.editing) owners.set(p.editing, p);
  }
  function row(e) {
    const n = idx.nodes.get(e.source);
    const doc = byDoc.get(n?.doc);
    const label = !n
      ? 'Вход недоступен'
      : n.kind === 'block'
        ? heading(doc?.blocks[n.block])
        : n.kind === 'document'
          ? doc?.name
          : rules[n.rule];
    const detail =
      e.target === 'output'
        ? null
        : n?.kind === 'document'
          ? 'Весь документ · блоков ' + doc?.blocks.length
          : doc?.name || 'Результат преобразования';
    return { id: e.id, source: e.source, rule: e.rule, section: e.section, label, detail };
  }
  function make({ x, y, ...n }) {
    const output = n.id === 'output';
    const inputs = output ? ordered(sheet, docs, idx) : idx.inputs.get(n.id) || [];
    const doc = byDoc.get(n.doc);
    const data = {
      n,
      inputs: inputs.map(row),
      meta: n.kind === 'document' ? documentMeta(doc) : doc?.blocks[n.block],
      docName: doc?.name,
      mode: output ? sheet.mode : null,
      legacy: output && !sheet.manual_order,
      locked: needsTarget(sheet, template),
      template: output ? template : null,
      owner: owners.get(n.id),
      phase:
        outcomes.get(n.id) ??
        phases?.[n.id] ??
        (n.kind === 'transform' && phases?.output === 'done' ? 'unlinked' : undefined),
    };
    return { id: n.id, type: 'card', position: { x, y }, data };
  }
  return [...sheet.nodes.map(make), make({ id: 'output', x: sheet.x, y: sheet.y })];
}

// Let React Flow own measurement, focus, selection and live positions. Reuse
// its exact node objects so its store can skip untouched nodes and handles.
export function syncCards(current, models, remote) {
  const byId = new Map(current.map((n) => [n.id, n]));
  return models.map((model) => {
    const prev = byId.get(model.id);
    const to = remote?.get(model.id) || model.position;
    if (!prev) return to === model.position ? model : { ...model, position: to };
    const position = prev.dragging || sameFields(prev.position, to) ? prev.position : to;
    const a = prev.data,
      b = model.data;
    const data = shareRecord(a, {
      ...b,
      n: shareRecord(a.n, b.n),
      owner: shareRecord(a.owner, b.owner),
      inputs: shareList(a.inputs, b.inputs, shareRecord),
    });
    return position === prev.position && data === a ? prev : { ...prev, position, data };
  });
}
