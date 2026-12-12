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
export const fresh = (name) => ({
  id: id(),
  name,
  mode: 'template',
  manual_order: false,
  nodes: [],
  edges: [],
  x: 700,
  y: 90,
});
export const needsTarget = (sheet, template) =>
  !!sheet && (sheet.mode !== 'template' || !template?.blocks.length);
export const targetHint = 'Сначала выберите итоговый DOCX с разделами';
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
  if (s.manual_order)
    return [...edges].sort((a, b) => (a.section ?? Infinity) - (b.section ?? Infinity));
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
// Freeze the visible automatic order only for a manual reorder. Keep
// transform inputs in their original slots, including during a conflict replay.
export function preserveOrder(s, docs) {
  if (s.mode !== 'template' || !s.template || s.manual_order) return;
  const outputs = ordered(s, docs);
  let next = 0;
  s.edges = s.edges.map((e) => (e.target === 'output' ? outputs[next++] : e));
  s.manual_order = true;
}
// Identify both ends by edge ID so a replay after a concurrent insert still
// moves the intended input. Each target owns an independent order.
export function moveInput(s, target, edgeId, anchorId, after) {
  if (edgeId === anchorId) return;
  const find = (id) => s.edges.findIndex((e) => e.target === target && e.id === id);
  const from = find(edgeId);
  const anchor = find(anchorId);
  if (from < 0 || anchor < 0) return;
  if (
    target === 'output' &&
    s.mode === 'template' &&
    s.template &&
    (s.edges[from].section == null || s.edges[from].section !== s.edges[anchor].section)
  )
    return;
  const to = anchor + (after ? 1 : 0) - (from < anchor ? 1 : 0);
  const [edge] = s.edges.splice(from, 1);
  s.edges.splice(to, 0, edge);
}
export function matchingOutput(s, nodes, section, ignore) {
  if (section == null || !nodes.length) return;
  const idx = graphIndex(s);
  return (idx.inputs.get('output') || []).find(
    (e) =>
      e.id !== ignore &&
      e.section === section &&
      sources(s, e.source, idx).some((n) =>
        nodes.some(
          (v) =>
            n.doc === v.doc && (v.kind === 'document' || n.kind === 'document' || n.block === v.block),
        ),
      ),
  );
}
export function checkOutputs(sheet) {
  const idx = graphIndex(sheet),
    used = new Map();
  for (const edge of idx.inputs.get('output') || []) {
    if (edge.section == null) continue;
    for (const n of sources(sheet, edge.source, idx)) {
      const key = n.doc + ':' + edge.section;
      const seen = used.get(key) || new Set();
      const block = n.kind === 'document' ? null : n.block;
      if (seen.has(null) || seen.has(block) || (block === null && seen.size))
        throw Error('Этот блок уже подключён к разделу');
      seen.add(block);
      used.set(key, seen);
    }
  }
}
export function connect(s, source, target, section = null, edgeId = id(), restoring = false) {
  if (!restoring) {
    if (!s.template) throw Error(targetHint);
    if (target === 'output' && (!Number.isInteger(section) || section < 0))
      throw Error('Выберите раздел итогового документа');
  }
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
  if (target === 'output' && !restoring) {
    const linked = matchingOutput(s, sources(s, source), section);
    if (linked) return linked.id;
  }
  const prev = s.edges.find(
    (e) => e.source === source && e.target === target && (e.section ?? null) === section,
  );
  if (prev && !(s.mode === 'template' && target === 'output' && section == null)) return prev.id;
  s.edges.push({ id: edgeId, source, target, section, rule: 'direct' });
  return edgeId;
}
export function assignSection(s, edge, section) {
  if (edge.section === section) return;
  if (!Number.isInteger(section) || section < 0) throw Error('Выберите раздел итогового документа');
  if (matchingOutput(s, sources(s, edge.source), section, edge.id))
    throw Error('Этот блок уже подключён к разделу');
  s.edges.splice(s.edges.indexOf(edge), 1);
  edge.section = section;
  s.edges.push(edge);
}
// Generate ids before scheduling this edit. On revision conflicts a replay must
// keep those ids and skip inputs another participant has already connected.
export function attachSources(target, additionsList, section = null, startY) {
  const additions = additionsList.map((n) => ({ n, edgeId: id() }));
  return (s) => {
    const output = target === 'output';
    if (!s.template) throw Error(targetHint);
    if (output && (section == null || !s.template)) throw Error('Выберите раздел');
    const t = output ? s : node(s, target);
    if (!output && t?.kind !== 'transform') throw Error('Преобразование уже удалено');
    const idx = graphIndex(s);
    const linked = (idx.inputs.get(target) || [])
      .filter((e) => !output || e.section === section)
      .flatMap((e) => (output ? sources(s, e.source, idx) : [idx.nodes.get(e.source)]));
    const x = t.x - 365;
    const occupied = s.nodes
      .filter((n) => Math.abs(n.x - x) < 335)
      .map((n) => [
        n.y,
        n.y + (n.kind === 'transform' ? 350 + 54 * (idx.inputs.get(n.id)?.length || 0) : 215),
      ])
      .sort((a, b) => a[0] - b[0]);
    let y = Math.max(t.y, startY ?? t.y);
    for (const { n, edgeId } of additions) {
      const matches = (v) =>
        v.kind === n.kind && v.doc === n.doc && (v.kind === 'document' || v.block === n.block);
      if (linked.some(matches)) continue;
      if (idx.nodes.has(n.id)) continue;
      if (output) {
        if (linked.some((v) => v.doc === n.doc && (v.kind === 'document' || n.kind === 'document')))
          throw Error('Раздел уже содержит блоки этого файла');
        const existing = s.nodes.find(matches);
        if (existing) {
          connect(s, existing.id, target, section, edgeId);
          linked.push(existing);
          continue;
        }
      }
      for (const [top, bottom] of occupied) if (y < bottom && y + 215 > top) y = bottom;
      s.nodes.push({ ...n, x, y });
      s.edges.push({ id: edgeId, source: n.id, target, section, rule: 'direct' });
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
// When identical titles collapse into one destination, reserve exact matches first.
// Assign only the section here. The original edge order and the rules stay intact.
function restoreSections(sheet, template, references, onMissing, review) {
  const idx = graphIndex(sheet);
  const claims = [];
  for (const [edge, previous] of references) {
    const section = lookup(template, previous);
    edge.section = null;
    if (section == null) {
      onMissing(previous, false);
      continue;
    }
    const next = template.blocks[section];
    const distance = Number.isInteger(previous.index) ? Math.abs(previous.index - section) : Infinity;
    const matched = (next.number || '') === (previous.number || '');
    claims.push({ edge, previous, next, section, matched, distance });
  }
  claims.sort((a, b) => Number(b.matched) - Number(a.matched) || a.distance - b.distance);
  const assigned = new Map();
  for (const { edge, previous, next, section, matched, distance } of claims) {
    const origins = sources(sheet, edge.source, idx);
    const used = assigned.get(section) || [];
    if (
      used.some(
        (v) =>
          v.source === edge.source ||
          v.origins.some((n) =>
            origins.some(
              (x) =>
                x.doc === n.doc &&
                (x.kind === 'document' || n.kind === 'document' || n.block === x.block),
            ),
          ),
      )
    ) {
      onMissing(previous, true);
      continue;
    }
    edge.section = section;
    used.push({ source: edge.source, origins });
    assigned.set(section, used);
    if (review && (!matched || (!next.number && distance)))
      review.add(next.title + ' → ' + (next.number || 'строка ' + (section + 1)));
  }
}
export function replaceTarget(s, before, after, review) {
  let lost = 0;
  const references = s.edges
    .filter((e) => e.target === 'output' && e.section != null)
    .map((e) => [e, ref(before, e.section)]);
  restoreSections(
    s,
    after,
    references,
    () => {
      lost++;
    },
    review,
  );
  s.template = after.id;
  s.mode = 'template';
  return lost;
}
const cleanRule = (v) => ({
  rule: Object.hasOwn(rules, v.rule) ? v.rule : 'direct',
  instruction: v.rule === 'custom' ? String(v.instruction || '').slice(0, 4000) : '',
});
export function serialize(s, docs, template) {
  return {
    version: 2,
    name: s.name,
    count: docs.length,
    sources: docs.map((d) => d.name),
    template: template?.name,
    mode: s.mode,
    manual_order: !!s.manual_order,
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
  if (file.count > docs.length || !template?.blocks?.length) return { waiting: true };
  const sheet = fresh(String(file.name || 'Импорт').slice(0, 120)),
    missing = [];
  // Missing headings remain visible for reassignment after an import.
  sheet.manual_order = false;
  sheet.template = template?.id;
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
  const references = [];
  function restoreEdge(source, target, ref) {
    const key = connect(sheet, source, target, null, id(), true);
    if (target === 'output') references.push([sheet.edges.at(-1), ref]);
    return key;
  }
  if (file.version === 1) {
    sheet.mode = 'template';
    for (const f of file.flows) {
      const inputs = f.inputs.map(input).filter(Boolean);
      if (!inputs.length) continue;
      if (inputs.length === 1) {
        restoreEdge(inputs[0].id, 'output', f.target);
        Object.assign(sheet.edges.at(-1), cleanRule(f));
      } else {
        const t = { ...transformNode(350, 50 + sheet.edges.length * 100), ...cleanRule(f) };
        sheet.nodes.push(t);
        for (const n of inputs) connect(sheet, n.id, t.id);
        restoreEdge(t.id, 'output', f.target);
      }
    }
  } else {
    sheet.mode = 'template';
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
    for (const v of [...file.edges].sort(
      (a, b) => Number(a.target === 'output') - Number(b.target === 'output'),
    )) {
      if (!keys.has(v.source) || !keys.has(v.target)) continue;
      const source = keys.get(v.source),
        target = keys.get(v.target);
      if (target === 'output' && !sources(sheet, source).length) {
        missing.push('нет входов преобразования');
        continue;
      }
      const key = restoreEdge(source, target, v.section);
      Object.assign(
        sheet.edges.find((e) => e.id === key),
        cleanRule(v),
        { tables: v.tables, figures: v.figures },
      );
    }
  }
  restoreSections(sheet, template, references, (v, occupied) => {
    missing.push(
      !v ? 'раздел не задан' : occupied ? heading(v) + ' (раздел уже занят этим блоком)' : v.title,
    );
  });
  sheet.manual_order = sheet.mode === 'template' && file.manual_order === true;
  const idx = graphIndex(sheet);
  const restored = (idx.inputs.get('output') || []).reduce(
    (sum, e) => sum + (e.section == null ? 0 : sources(sheet, e.source, idx).length),
    0,
  );
  return { sheet, missing, restored };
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
