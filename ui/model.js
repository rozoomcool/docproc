import * as Y from 'yjs';
export const id = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
export const rules = {
  direct: 'Прямой перенос',
  short: 'Сократить',
  long: 'Развернуть',
  custom: 'Преобразовать',
  merge: 'Объединить через ИИ',
};
export const heading = (b) => [b?.number, b?.title].filter(Boolean).join(' ');
export const fresh = (name) => ({ id: id(), name, mode: 'new', nodes: [], edges: [], x: 700, y: 90 });
export const blockNode = (doc, block, x = 30, y = 60) => ({
  id: id(),
  kind: 'block',
  doc,
  block,
  tables: true,
  figures: true,
  x,
  y,
});
// A whole file remains one source even when its index contains thousands of blocks.
export const documentNode = (doc, x, y) => ({ ...blockNode(doc, 0, x, y), kind: 'document' });
const summaries = new WeakMap();
export function documentMeta(doc) {
  if (!doc) return;
  if (!summaries.has(doc)) {
    const summary = { title: doc.name, count: doc.blocks.length, tables: 0, figures: 0, empty: true };
    for (const b of doc.blocks) {
      summary.tables += b.tables || 0;
      summary.figures += b.figures || 0;
      if (!b.empty) summary.empty = false;
    }
    summaries.set(doc, summary);
  }
  return summaries.get(doc);
}
export const transformNode = (x, y) => ({
  id: id(),
  kind: 'transform',
  rule: 'custom',
  instruction: '',
  x,
  y,
});
export function block(n, docs) {
  const d = docs.find((d) => d.id === n.doc);
  return n.kind === 'document' ? documentMeta(d) : d?.blocks[n.block];
}
export const incoming = (s, key) => s.edges.filter((e) => e.target === key);
export const node = (s, key) => s.nodes.find((n) => n.id === key);
export function graphIndex(s) {
  const nodes = new Map(s.nodes.map((n) => [n.id, n]));
  const inputs = new Map();
  for (const e of s.edges) {
    if (!inputs.has(e.target)) inputs.set(e.target, []);
    inputs.get(e.target).push(e);
  }
  return { nodes, inputs };
}
export function sources(s, key, index = graphIndex(s)) {
  const found = [],
    seen = new Set(),
    pending = [key];
  while (pending.length) {
    const k = pending.pop();
    if (seen.has(k)) continue;
    seen.add(k);
    const n = index.nodes.get(k);
    if (n?.kind === 'block' || n?.kind === 'document') found.push(n);
    else {
      const inputs = index.inputs.get(k) || [];
      for (let i = inputs.length - 1; i >= 0; i--) pending.push(inputs[i].source);
    }
  }
  return found;
}
export function ordered(s, docs, index = graphIndex(s)) {
  const edges = index.inputs.get('output') || [];
  if (s.mode !== 'template' || !edges.some((e) => e.section != null)) return edges;
  const ranks = new Map(),
    order = new Map(docs.map((d, i) => [d.id, i]));
  function compare(a, b) {
    return a[0] - b[0] || a[1] - b[1];
  }
  function rank(e) {
    if (!ranks.has(e.source)) {
      let best = [Infinity, 0];
      for (const n of sources(s, e.source, index)) {
        const pos = [order.get(n.doc) ?? -1, n.kind === 'document' ? 0 : n.block];
        if (compare(pos, best) < 0) best = pos;
      }
      ranks.set(e.source, best);
    }
    return ranks.get(e.source);
  }
  return [...edges].sort(
    (a, b) =>
      (a.section ?? Infinity) - (b.section ?? Infinity) ||
      (a.section == null ? 0 : compare(rank(a), rank(b))),
  );
}
// Identify both ends by edge ID so a replay after a concurrent insert still
// moves the intended input. Each target owns an independent order.
export function moveInput(s, target, edgeId, anchorId, after) {
  if ((target === 'output' && s.mode === 'template' && s.template) || edgeId === anchorId) return;
  const find = (id) => s.edges.findIndex((e) => e.target === target && e.id === id);
  const from = find(edgeId);
  const anchor = find(anchorId);
  if (from < 0 || anchor < 0) return;
  const to = anchor + (after ? 1 : 0) - (from < anchor ? 1 : 0);
  const [edge] = s.edges.splice(from, 1);
  s.edges.splice(to, 0, edge);
}
export function connect(s, source, target, section = null, edgeId = id()) {
  if (!node(s, source) || (target !== 'output' && node(s, target)?.kind !== 'transform'))
    throw Error('Узел недоступен');
  const pending = [target],
    seen = new Set();
  while (pending.length) {
    const n = pending.pop();
    if (n === source) throw Error('Циклическая связь запрещена');
    if (seen.has(n)) continue;
    seen.add(n);
    for (const e of s.edges) if (e.source === n) pending.push(e.target);
  }
  const prev = s.edges.find(
    (e) => e.source === source && e.target === target && (e.section ?? null) === section,
  );
  if (prev) return prev.id;
  s.edges.push({ id: edgeId, source, target, section, rule: 'direct' });
  return edgeId;
}
// Generate ids before scheduling this edit. On revision conflicts a replay must
// keep those ids and skip inputs another participant has already connected.
export function attachSources(target, sources) {
  const additions = sources.map((n) => ({ n, edgeId: id() }));
  return (s) => {
    const t = node(s, target);
    if (t?.kind !== 'transform') throw Error('Преобразование уже удалено');
    const idx = graphIndex(s);
    const linked = (idx.inputs.get(target) || []).map((e) => idx.nodes.get(e.source));
    const x = t.x - 365;
    const occupied = s.nodes
      .filter((n) => Math.abs(n.x - x) < 335)
      .map((n) => [
        n.y,
        n.y + (n.kind === 'transform' ? 350 + 54 * (idx.inputs.get(n.id)?.length || 0) : 215),
      ])
      .sort((a, b) => a[0] - b[0]);
    let y = t.y;
    for (const { n, edgeId } of additions) {
      if (
        linked.some(
          (v) => v.kind === n.kind && v.doc === n.doc && (v.kind === 'document' || v.block === n.block),
        )
      )
        continue;
      if (idx.nodes.has(n.id)) continue;
      for (const [top, bottom] of occupied) if (y < bottom && y + 215 > top) y = bottom;
      s.nodes.push({ ...n, x, y });
      s.edges.push({ id: edgeId, source: n.id, target, section: null, rule: 'direct' });
      linked.push(n);
      y += 215;
    }
  };
}
// A file's parsed block index is immutable. Build the title lookup once for
// all connections, preserving the number and proximity rules for duplicates.
const titles = new WeakMap();
export function lookup(doc, ref) {
  if (!ref || !doc) return null;
  let index = titles.get(doc.blocks);
  if (!index) {
    index = new Map();
    doc.blocks.forEach((b, i) => {
      const name = b.title.trim();
      if (!index.has(name)) index.set(name, []);
      index.get(name).push(i);
    });
    titles.set(doc.blocks, index);
  }
  let best = null,
    matched = false;
  for (const i of index.get(ref.title?.trim()) || []) {
    const match = doc.blocks[i].number === ref.number;
    if (
      best === null ||
      (match && !matched) ||
      (match === matched && Math.abs(i - ref.index) < Math.abs(best - ref.index))
    ) {
      best = i;
      matched = match;
    }
  }
  return best;
}
const ref = (doc, index) =>
  index != null && doc?.blocks[index]
    ? { index, number: doc.blocks[index].number, title: doc.blocks[index].title }
    : null;
export function replaceTarget(s, before, after, review) {
  let lost = 0;
  for (const e of s.edges)
    if (e.section != null) {
      const previous = ref(before, e.section);
      e.section = lookup(after, previous);
      if (e.section == null) lost++;
      else if (review) {
        const next = after.blocks[e.section];
        const moved =
          previous.number || next.number
            ? previous.number !== next.number
            : previous.index !== e.section;
        if (moved) review.add(next.title + ' → ' + (next.number || 'строка ' + (e.section + 1)));
      }
    }
  s.template = after.id;
  s.mode = 'template';
  return lost;
}
const cleanRule = (v) => ({
  rule: Object.hasOwn(rules, v.rule) ? v.rule : 'direct',
  instruction: String(v.instruction || '').slice(0, 4000),
});
export function serialize(s, docs, template) {
  return {
    version: 2,
    name: s.name,
    count: docs.length,
    sources: docs.map((d) => d.name),
    template: template?.name,
    mode: s.mode,
    x: s.x,
    y: s.y,
    nodes: s.nodes.map((n) => {
      const index = docs.findIndex((d) => d.id === n.doc);
      const common = { id: n.id, kind: n.kind, x: n.x, y: n.y, tables: n.tables, figures: n.figures };
      if (n.kind === 'document') return { ...common, source: index + 1 };
      return n.kind === 'block'
        ? { ...common, source: index + 1, ...ref(docs[index], n.block) }
        : { ...common, ...cleanRule(n) };
    }),
    edges: s.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      section: ref(template, e.section),
      tables: e.tables,
      figures: e.figures,
      ...cleanRule(e),
    })),
  };
}
export function restore(file, docs, template) {
  if (![1, 2].includes(file?.version) || !Number.isInteger(file.count) || file.count < 0)
    throw Error('Неверный формат схемы');
  const badSources =
    file.sources != null &&
    (!Array.isArray(file.sources) || file.sources.some((f) => typeof f !== 'string'));
  if (
    badSources ||
    (file.version === 1
      ? !Array.isArray(file.flows)
      : !Array.isArray(file.nodes) || !Array.isArray(file.edges))
  )
    throw Error('Повреждена схема');
  if (
    file.count > docs.length ||
    (!template && (file.mode === 'template' || file.version === 1 || file.template))
  )
    return { waiting: true };
  const sheet = fresh(String(file.name || 'Импорт').slice(0, 120)),
    missing = [];
  function input(v) {
    const doc = docs[v.source - 1],
      index = lookup(doc, v);
    if (index == null) {
      missing.push(v.title);
      return null;
    }
    const n = {
      ...blockNode(doc.id, index, 30, 40 + sheet.nodes.length * 190),
      tables: v.tables !== false,
      figures: v.figures !== false,
    };
    sheet.nodes.push(n);
    return n;
  }
  function section(v) {
    const k = lookup(template, v);
    if (v && k == null) missing.push(v.title);
    return k;
  }
  if (file.version === 1) {
    sheet.mode = 'template';
    for (const f of file.flows) {
      const inputs = f.inputs.map(input).filter(Boolean);
      if (!inputs.length) continue;
      if (inputs.length === 1) {
        connect(sheet, inputs[0].id, 'output', section(f.target));
        Object.assign(sheet.edges.at(-1), cleanRule(f));
      } else {
        const t = { ...transformNode(350, 50 + sheet.edges.length * 100), ...cleanRule(f) };
        sheet.nodes.push(t);
        for (const n of inputs) connect(sheet, n.id, t.id);
        connect(sheet, t.id, 'output', section(f.target));
      }
    }
  } else {
    sheet.mode = file.mode === 'template' ? 'template' : 'new';
    sheet.x = file.x;
    sheet.y = file.y;
    const keys = new Map([['output', 'output']]);
    for (const v of file.nodes) {
      let n;
      if (v.kind === 'block') n = input(v);
      else if (v.kind === 'document') {
        const doc = docs[v.source - 1];
        if (!doc?.blocks.length) {
          missing.push(doc?.name || 'Документ №' + v.source);
          continue;
        }
        n = {
          ...documentNode(doc.id, v.x, v.y),
          tables: v.tables !== false,
          figures: v.figures !== false,
        };
        sheet.nodes.push(n);
      } else if (v.kind === 'transform') {
        n = { ...transformNode(v.x, v.y), ...cleanRule(v) };
        sheet.nodes.push(n);
      } else throw Error('Неизвестный тип узла');
      if (!n) continue;
      n.x = v.x;
      n.y = v.y;
      keys.set(v.id, n.id);
      if (n.instruction) Object.assign(n, editText(null, n.instruction));
    }
    for (const v of file.edges) {
      if (!keys.has(v.source) || !keys.has(v.target)) continue;
      const key = connect(sheet, keys.get(v.source), keys.get(v.target), section(v.section));
      Object.assign(
        sheet.edges.find((e) => e.id === key),
        cleanRule(v),
        { tables: v.tables, figures: v.figures },
      );
    }
  }
  sheet.template = template?.id;
  return { sheet, missing };
}
// A text operation carries its causal history, so a replay after HTTP 409 can merge it.
function loadText(...versions) {
  const d = new Y.Doc();
  for (const v of versions)
    if (v?.ytext)
      Y.applyUpdate(
        d,
        Uint8Array.from(atob(v.ytext), (c) => c.charCodeAt(0)),
      );
  return d;
}
function saveText(d) {
  const bytes = Y.encodeStateAsUpdate(d);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.slice(i, i + 8192));
  return { instruction: d.getText('rule').toString(), ytext: btoa(binary) };
}
export function editText(v, str) {
  const d = loadText(v),
    t = d.getText('rule'),
    before = t.toString();
  let l = 0,
    r = 0;
  while (l < Math.min(before.length, str.length) && before[l] === str[l]) l++;
  while (r < Math.min(before.length, str.length) - l && before.at(-r - 1) === str.at(-r - 1)) r++;
  d.transact(() => {
    t.delete(l, before.length - l - r);
    t.insert(l, str.slice(l, str.length - r));
  });
  return saveText(d);
}
export function mergeText(a, b) {
  return saveText(loadText(a, b));
}
