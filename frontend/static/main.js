import { drawBoard } from './board.js';
import { drawMap } from './map.js';
const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const icon = (n) => '<i data-lucide="' + n + '"></i>',
  icons = () => window.lucide.createIcons();
const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) => x.toString(16).padStart(2, '0')).join(
    '',
  );
const token = (localStorage.workspace ||= uid());
const rules = {
  direct: 'Прямой перенос',
  short: 'Сократить',
  long: 'Развернуть',
  custom: 'Преобразовать',
  merge: 'Объединить через ИИ',
};
const ruleOptions = (r, merge = true) =>
  Object.entries(rules)
    .filter(([v]) => v !== 'merge' || merge || r === 'merge')
    .map(([v, n]) => '<option value="' + v + '" ' + (r === v ? 'selected' : '') + '>' + n + '</option>')
    .join('');
const fresh = () => ({
  sheet: uid(),
  inputs: [],
  target: -1,
  rule: 'direct',
  instruction: '',
  pos: {},
  view: null,
  title: '',
});
const project = (name) => ({
  name,
  docs: [],
  template: null,
  flows: [fresh()],
  active: 0,
  mode: 'canvas',
  closed: [],
  waiting: null,
});
let projects = [],
  pi = 0,
  p,
  settings,
  config,
  online = false,
  jobs = [],
  search = '',
  history = [],
  loading = false,
  db,
  timer,
  selected = '',
  latest = '';
const storedDocs = new Set();
const expanded = new Set();
const workspace = $('#workspace'),
  modal = $('#modal');
function toast(s, timeout = 4200) {
  clearTimeout(timer);
  $('#toast').textContent = s;
  $('#toast').hidden = false;
  timer = setTimeout(() => ($('#toast').hidden = true), timeout);
}
function warn(s) {
  $('#notice').textContent = s;
  $('#notice').hidden = !s;
}
function error(e) {
  if (modal.open) $('#error').textContent = e.message;
  else toast(e.message, 8000);
}
window.addEventListener('unhandledrejection', (e) => {
  error(e.reason instanceof Error ? e.reason : new Error(String(e.reason)));
});
async function api(url, data, method, raw = false) {
  const form = data instanceof FormData;
  const resp = await fetch('/api/' + url, {
    headers: { 'X-Workspace': token, ...(data && !form ? { 'Content-Type': 'application/json' } : {}) },
    method: method || (data ? 'POST' : 'GET'),
    body: form ? data : JSON.stringify(data),
  });
  if (!resp.ok) {
    let msg;
    try {
      msg = (await resp.json()).detail;
    } catch {}
    throw Error(msg || 'Ошибка сервера ' + resp.status);
  }
  return raw ? resp.blob() : resp.json();
}
function save() {
  if (!db) return;
  const tx = db.transaction('projects', 'readwrite');
  const store = tx.objectStore('projects'),
    live = new Set();
  function cache(doc) {
    if (!doc) return null;
    live.add(doc.id);
    if (!storedDocs.has(doc.id)) {
      store.put(doc, doc.id);
      storedDocs.add(doc.id);
    }
    return doc.id;
  }
  const state = projects.map((proj) => ({
    ...proj,
    docs: proj.docs.map(cache),
    template: cache(proj.template),
  }));
  for (const id of storedDocs)
    if (!live.has(id)) {
      store.delete(id);
      storedDocs.delete(id);
    }
  store.put({ projects: state, pi }, 'state');
  tx.onabort = () => {
    storedDocs.clear();
    warn('Браузер не смог сохранить проект. Выгрузите схему в файл.');
  };
}
function backup() {
  history.push(structuredClone({ flows: p.flows, active: p.active }));
  if (history.length > 50) history.shift();
  $('#undo').disabled = false;
}
function undo() {
  if (!history.length) return;
  Object.assign(p, history.pop());
  selected = '';
  render();
}
function setProject(i) {
  pi = i;
  p = projects[i];
  history = [];
  search = '';
  selected = '';
  warn('');
  render();
}
function show(title, html, kind = '') {
  $('#heading').textContent = title;
  $('#inside').innerHTML = html + '<div role="alert" id="error"></div>';
  modal.dataset.kind = kind;
  if (!modal.open) modal.showModal();
  icons();
}
const hide = () => modal.close();
$('#close').onclick = hide;
function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
function active() {
  return p.flows[p.active];
}
// A sheet is one canvas tab. Its independently editable branches are also
// the individual flow records used by the connections view and the API.
function normalizeSheets() {
  const current = active();
  const sheets = new Map();
  for (const flow of p.flows) {
    flow.sheet ||= uid();
    if (!sheets.has(flow.sheet)) sheets.set(flow.sheet, []);
    const sheet = sheets.get(flow.sheet);
    if (flow.rule !== 'merge' && flow.inputs.length > 1) {
      for (const x of flow.inputs) sheet.push({ ...flow, inputs: [x], pos: {}, view: null });
    } else sheet.push(flow);
  }
  for (const [id, group] of sheets) {
    const nonempty = group.filter((f) => f.inputs.length);
    const kept = nonempty.length ? nonempty : [group[0]];
    if (group.length !== kept.length) {
      kept[0].pos = {};
      kept[0].view = null;
    }
    sheets.set(id, kept);
  }
  p.flows = [...sheets.values()].flat();
  p.active = Math.max(
    0,
    p.flows.findIndex((f) => f.sheet === current?.sheet),
  );
}
function valid(f) {
  return f.inputs.length && p.template?.blocks[f.target];
}
function findDoc(id) {
  return p.docs.find((d) => d.id === id);
}
function block(x) {
  return findDoc(x.doc)?.blocks[x.block];
}
function heading(b) {
  return [b.number, b.title].filter(Boolean).join(' ');
}
const key = (x) => x.doc + ':' + x.block;
function make(k) {
  const [doc, i] = k.split(':');
  return { doc, block: +i, figures: true, tables: true };
}
function sortInputs(f) {
  f.inputs.sort(
    (a, b) => p.docs.indexOf(findDoc(a.doc)) - p.docs.indexOf(findDoc(b.doc)) || a.block - b.block,
  );
}
function flags(x) {
  const b = block(x);
  return ['tables', 'figures']
    .map((k, i) =>
      b[k]
        ? '<label class="check"><input type="checkbox" data-object="' +
          k +
          '" ' +
          (x[k] ? 'checked' : '') +
          '>' +
          icon(i ? 'image' : 'table-2') +
          ' ' +
          (i ? 'Рисунки' : 'Таблицы') +
          ' (' +
          b[k] +
          ')</label>'
        : '',
    )
    .join('');
}
function preview(k) {
  const x = make(k),
    b = block(x);
  show(
    heading(b),
    '<p>' +
      esc(findDoc(x.doc).name) +
      ' · Таблиц ' +
      b.tables +
      ' · Рисунков ' +
      b.figures +
      '</p><div class="preview">' +
      esc(b.text || 'Блок без текста') +
      '</div>',
  );
}
function removeFlow(i) {
  p.flows.splice(i, 1);
  if (!p.flows.length) p.flows.push(fresh());
  p.active = Math.min(p.active, p.flows.length - 1);
}
function editFlow(i, idx = 0) {
  const f = p.flows[i],
    x = f.inputs[idx];
  show(
    'Настройка связи',
    '<p>' +
      esc(f.inputs.map((t) => heading(block(t))).join(' + ')) +
      ' → ' +
      esc(heading(p.template.blocks[f.target])) +
      '</p>' +
      '<label>Правило<select id="editRule">' +
      ruleOptions(f.rule, f.inputs.length > 1) +
      '</select></label><label id="editHint">Инструкция<textarea maxlength="4000">' +
      esc(f.instruction) +
      '</textarea></label>' +
      '<div class="row wrap padtop">' +
      flags(x) +
      '</div><div class="actions"><button id="del" class="danger">Удалить связь</button><span class="spacer"></span><button id="cancel">Отмена</button><button id="apply" class="primary">Сохранить</button></div>',
  );
  const update = () => ($('#editHint').hidden = !['custom', 'merge'].includes($('#editRule').value));
  $('#editRule').onchange = update;
  update();
  $('#cancel').onclick = hide;
  $('#apply').onclick = () => {
    const text = $('#editHint textarea').value;
    if ($('#editRule').value === 'custom' && !text.trim()) {
      error(Error('Введите инструкцию'));
      return;
    }
    backup();
    f.rule = $('#editRule').value;
    f.instruction = ['custom', 'merge'].includes(f.rule) ? text : '';
    $$('#inside [data-object]').forEach((e) => (x[e.dataset.object] = e.checked));
    hide();
    render();
  };
  $('#del').onclick = () => {
    backup();
    f.inputs.splice(idx, 1);
    if (!f.inputs.length) removeFlow(i);
    hide();
    render();
  };
}
function changeTemplate(d) {
  const old = p.template;
  let lost = [];
  if (old)
    for (const f of p.flows)
      if (f.target >= 0) {
        const before = old.blocks[f.target],
          entry = { ...before, index: f.target };
        f.target = lookup(d, entry);
        if (f.target < 0) lost.push(before.title);
      }
  p.template = d;
  history = [];
  if (old) api('docs/' + old.id, undefined, 'DELETE');
  if (lost.length) warn('Укажите новые разделы для связей: ' + lost.join(', '));
}
async function upload(files, target = false) {
  if (!files.length || loading) return;
  loading = true;
  const errors = [];
  let count = 0;
  try {
    for (const file of [...files].slice(0, target ? 1 : files.length)) {
      try {
        if (!file.name.toLowerCase().endsWith('.docx')) throw Error('Нужен формат DOCX');
        const fd = new FormData();
        fd.append('file', file);
        const d = await api('docs', fd);
        if (!d.blocks.length)
          errors.push(d.name + ' — заголовков нет. Примените в Word стили «Заголовок 1–9».');
        if (target) changeTemplate(d);
        else {
          p.docs.push(d);
          if (p.docs.length > 2) p.closed.push(d.id);
        }
      } catch (e) {
        errors.push(file.name + ' · ' + e.message);
      }
      count++;
      $('#hint').textContent = 'Разобрано документов ' + count + ' из ' + files.length;
      if (count === 1 || count % 10 === 0) render();
    }
  } finally {
    loading = false;
    restoreWaiting();
    render();
    if (errors.length) warn(errors.join(' · '));
  }
}
function drop(el, target) {
  if (!el) return;
  el.ondragover = (e) => {
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      el.classList.add('dragging');
    }
  };
  el.ondragleave = (e) => {
    if (!el.contains(e.relatedTarget)) el.classList.remove('dragging');
  };
  el.ondrop = (e) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.remove('dragging');
    upload(e.dataTransfer.files, target);
  };
}
function docHTML(d, index, target = false) {
  const closed = p.closed.includes(d.id) && (!search || target);
  const f = active(),
    term = search.toLowerCase().trim();
  const used = new Set(p.flows.filter((v) => v.sheet === f.sheet).flatMap((v) => v.inputs.map(key)));
  const selectedMode = p.mode === 'map',
    counts = {};
  p.flows.filter(valid).forEach((f) => (counts[f.target] = (counts[f.target] || 0) + f.inputs.length));
  let rows = '',
    matched = 0;
  const limit = p.docs.length > 10 ? 3 : 40;
  if (!closed)
    for (const [i, b] of d.blocks.entries()) {
      if (!target && term) {
        if (!(d.name + ' ' + heading(b) + ' ' + b.text).toLowerCase().includes(term)) continue;
        if (++matched > limit && !expanded.has(d.id)) continue;
      }
      const k = d.id + ':' + i,
        isUsed = !target && !selectedMode && used.has(k);
      const detail = target
        ? ''
        : b.empty
          ? 'Пусто'
          : (b.tables ? '▦ ' + b.tables + ' ' : '') + (b.figures ? '▧ ' + b.figures : '');
      rows +=
        '<div class="block ' +
        (isUsed ? 'used ' : '') +
        (selected === k ? 'selected' : '') +
        '" data-k="' +
        k +
        '" data-index="' +
        i +
        '" data-target="' +
        target +
        '" draggable="' +
        (!target && !selectedMode) +
        '">' +
        (target ? '<span class="mark dest"></span>' : '') +
        '<span class="num">' +
        esc(b.number) +
        '</span><button class="body grow" style="font-weight:' +
        (b.level === 1 ? 620 : 450) +
        '" title="' +
        esc(heading(b)) +
        '"><span class="cut">' +
        esc(b.title) +
        '</span></button>' +
        (target
          ? counts[i]
            ? '<span class="badge ok">' + counts[i] + '</span>'
            : ''
          : '<small>' +
            detail +
            '</small><button class="ico peek" title="Исходный текст">' +
            icon('eye') +
            '</button>' +
            (selectedMode
              ? '<span class="mark"></span>'
              : '<button class="ico add" title="' +
                (isUsed ? 'На холсте' : 'Добавить на холст') +
                '">' +
                icon(isUsed ? 'check' : 'plus') +
                '</button>')) +
        '</div>';
    }
  if (!target && term && !rows) return '';
  if (matched > limit && !expanded.has(d.id))
    rows += '<button class="more wide blue">Показать ещё ' + (matched - limit) + '</button>';
  return (
    '<div class="file" data-id="' +
    d.id +
    '"><div class="filehead row"><button class="grow filetoggle" title="' +
    esc(d.name) +
    '">' +
    icon(closed ? 'chevron-right' : 'chevron-down') +
    '<span class="clip">' +
    (target ? '' : index + 1 + '. ') +
    esc(d.name) +
    '</span></button><small>' +
    d.blocks.length +
    '</small>' +
    (target
      ? ''
      : '<button title="Удалить источник" class="ico remove">' + icon('trash-2') + '</button>') +
    '</div>' +
    rows +
    '</div>'
  );
}
function library() {
  return (
    '<div class="row pad"><h3 class="grow">Источники <small>' +
    p.docs.length +
    '</small></h3><button class="ico" id="collapse" title="Свернуть документы">' +
    icon('fold-vertical') +
    '</button><button class="outline" id="openfiles">' +
    icon('plus') +
    'DOCX</button></div>' +
    '<div class="picker"><input type="search" id="query" placeholder="Поиск по тексту и заголовкам" value="' +
    esc(search) +
    '"></div><div class="list" id="library"></div>'
  );
}
function bindLibrary(onblock) {
  const el = $('#library');
  function refresh() {
    el.innerHTML = p.docs.length
      ? p.docs.map((d, i) => docHTML(d, i)).join('') || '<p class="pad">Совпадений нет</p>'
      : '<button class="dropbox wide" id="empty">' +
        icon('files') +
        'Добавить исходники<small>Выберите или перетащите DOCX</small></button>';
    if ($('#empty')) $('#empty').onclick = () => $('#sources').click();
    $$('.more').forEach(
      (b) =>
        (b.onclick = () => {
          expanded.add(b.closest('.file').dataset.id);
          refresh();
          el.dispatchEvent(new Event('scroll'));
        }),
    );
    $$('.filetoggle').forEach(
      (b) =>
        (b.onclick = () => {
          const id = b.closest('.file').dataset.id;
          if (search && id !== p.template?.id) {
            search = '';
            $('#query').value = '';
          }
          p.closed = p.closed.includes(id) ? p.closed.filter((t) => t !== id) : [...p.closed, id];
          render();
        }),
    );
    $$('.remove').forEach(
      (b) =>
        (b.onclick = async () => {
          const id = b.closest('.file').dataset.id;
          if (!confirm('Удалить «' + findDoc(id).name + '» и его связи?')) return;
          await api('docs/' + id, undefined, 'DELETE');
          p.docs = p.docs.filter((d) => d.id !== id);
          for (const f of p.flows) f.inputs = f.inputs.filter((x) => x.doc !== id);
          history = [];
          selected = '';
          render();
        }),
    );
    $$('.block').forEach((row) => {
      const k = row.dataset.k;
      row.querySelector('.peek')?.addEventListener('click', (e) => {
        e.stopPropagation();
        preview(k);
      });
      onblock(row, k);
    });
    icons();
  }
  let queryTimer;
  $('#query').oninput = (e) => {
    search = e.target.value;
    expanded.clear();
    clearTimeout(queryTimer);
    queryTimer = setTimeout(
      () => {
        if (el.isConnected) {
          refresh();
          el.scrollTop = 0;
          el.dispatchEvent(new Event('scroll'));
        }
      },
      p.docs.length > 10 ? 180 : 0,
    );
  };
  $('#openfiles').onclick = () => $('#sources').click();
  $('#collapse').onclick = () => {
    p.closed = p.docs.every((d) => p.closed.includes(d.id)) ? [] : p.docs.map((d) => d.id);
    search = '';
    render();
  };
  drop(el.parentElement, false);
  refresh();
}
function render() {
  normalizeSheets();
  const scroll = ['library', 'outlist', '.tabs'].map((k) => {
    const el = $(k.startsWith('.') ? k : '#' + k);
    return [el?.scrollTop || 0, el?.scrollLeft || 0];
  });
  $('#project').innerHTML = '<span class="clip">' + esc(p.name) + '</span>' + icon('chevrons-up-down');
  $('#ai').innerHTML =
    icon('sparkles') + (online ? 'ИИ подключён' : settings.key ? 'ИИ настроен' : 'Настроить ИИ');
  $('#ai').classList.toggle('green', online);
  $('#undo').disabled = !history.length;
  for (const m of ['canvas', 'map']) $('#' + m).classList.toggle('current', m === p.mode);
  const ctx = {
    p,
    fresh,
    upload,
    $,
    $$,
    workspace,
    icon,
    esc,
    icons,
    toast,
    render,
    save,
    backup,
    active,
    valid,
    key,
    make,
    block,
    heading,
    findDoc,
    flags,
    ruleOptions,
    rules,
    library,
    bindLibrary,
    sortInputs,
    drop,
    docHTML,
    removeFlow,
    editFlow,
    show,
    hide,
    preview,
    getSelected: () => selected,
    select: (k) => (selected = k),
  };
  if (p.mode === 'canvas') drawBoard(ctx);
  else drawMap(ctx);
  ['#library', '#outlist', '.tabs'].forEach((k, i) => {
    const el = $(k);
    if (el) {
      el.scrollTop = scroll[i][0];
      el.scrollLeft = scroll[i][1];
    }
  });
  const ready = p.flows.filter(valid);
  $('#hint').textContent = !p.docs.length
    ? 'Начните с загрузки исходных DOCX или откройте пример.'
    : !p.template
      ? 'Добавьте итоговый DOCX с заголовками.'
      : p.mode === 'map'
        ? 'Соедините заголовки мышью или двумя щелчками. Двойной щелчок по стрелке откроет правило.'
        : 'Веток к сборке ' +
          ready.length +
          ' из ' +
          p.flows.length +
          ' · ' +
          (ready.some((f) => f.rule !== 'direct') ? 'С обработкой ИИ' : 'Без ИИ') +
          ' · ' +
          config.days +
          ' дн. хранения';
  if (p.waiting) {
    const missing = Array.isArray(p.waiting.sources)
      ? p.waiting.sources.slice(p.docs.length).join(', ')
      : '';
    warn(
      'Схема ожидает файлы. Нужно исходников: ' +
        p.waiting.count +
        ', загружено: ' +
        p.docs.length +
        '. ' +
        (missing ? 'Добавьте по порядку: ' + missing + '. ' : '') +
        (!p.template ? 'Выберите итоговый DOCX.' : ''),
    );
  }
  icons();
  save();
}

function lookup(d, ref) {
  if (!d || !ref) return -1;
  const list = d.blocks.map((b, i) => ({ i, b })).filter((x) => x.b.title === ref.title);
  return (
    list.sort(
      (a, b) =>
        Number(b.b.number === ref.number) - Number(a.b.number === ref.number) ||
        Math.abs(a.i - ref.index) - Math.abs(b.i - ref.index),
    )[0]?.i ?? -1
  );
}
function exportScheme() {
  if (!p.template || !p.flows.some(valid)) return toast('Создайте хотя бы одну связь');
  const ref = (b, index) => ({ index, title: b.title, number: b.number });
  const scheme = {
    version: 1,
    count: p.docs.length,
    sources: p.docs.map((d) => d.name),
    flows: p.flows.filter(valid).map((f) => ({
      sheet: f.sheet,
      title: f.title,
      rule: f.rule,
      instruction: f.instruction,
      target: ref(p.template.blocks[f.target], f.target),
      inputs: f.inputs.map((x) => ({
        ...ref(block(x), x.block),
        source: p.docs.indexOf(findDoc(x.doc)) + 1,
        tables: x.tables,
        figures: x.figures,
      })),
    })),
  };
  download(
    new Blob([JSON.stringify(scheme, null, 2)], { type: 'application/json' }),
    'схема_' + p.template.name.slice(0, -5) + '.json',
  );
}
function restoreWaiting() {
  const s = p.waiting;
  if (!s || s.count > p.docs.length || !p.template) return;
  const flows = [],
    lost = [],
    sheets = new Map();
  for (const item of s.flows) {
    const f = fresh();
    if (typeof item.sheet === 'string' && item.sheet) {
      if (!sheets.has(item.sheet)) sheets.set(item.sheet, f.sheet);
      f.sheet = sheets.get(item.sheet);
    }
    f.rule = item.rule;
    f.instruction = String(item.instruction || '').slice(0, 4000);
    f.title = String(item.title || '').slice(0, 60);
    f.target = lookup(p.template, item.target);
    if (f.target < 0) {
      lost.push(item.target.title);
      continue;
    }
    for (const x of item.inputs) {
      const d = p.docs[x.source - 1],
        i = lookup(d, x);
      if (i < 0) {
        lost.push(x.title);
        continue;
      }
      f.inputs.push({ doc: d.id, block: i, tables: x.tables !== false, figures: x.figures !== false });
    }
    if (f.inputs.length) flows.push(f);
  }
  backup();
  p.waiting = null;
  if (flows.length) {
    p.flows = flows;
    p.active = 0;
  }
  warn(
    'Восстановлено связей: ' +
      flows.reduce((n, f) => n + f.inputs.length, 0) +
      (lost.length ? '. Не найдены: ' + lost.join(', ') : ''),
  );
}
$('#scheme').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const s = JSON.parse(await file.text());
    if (
      s.version !== 1 ||
      !Number.isInteger(s.count) ||
      s.count < 1 ||
      !Array.isArray(s.flows) ||
      !s.flows.length ||
      !s.flows.every(
        (f) =>
          Object.hasOwn(rules, f.rule) &&
          typeof f.target.title === 'string' &&
          Array.isArray(f.inputs) &&
          f.inputs.every(
            (x) =>
              Number.isInteger(x.source) &&
              x.source > 0 &&
              x.source <= s.count &&
              typeof x.title === 'string',
          ),
      )
    )
      throw Error();
    if (p.flows.some(valid) && !confirm('Заменить текущие связи загруженной схемой?')) return;
    p.waiting = s;
    restoreWaiting();
    render();
  } catch {
    toast('Некорректная схема. Выберите JSON, сохранённый в «Связке».');
  }
};
function projectList() {
  show(
    'Проекты',
    projects
      .map(
        (proj, i) =>
          '<div class="job row"><button class="grow ' +
          (i === pi ? 'on' : '') +
          '" data-project="' +
          i +
          '">' +
          esc(proj.name) +
          '</button><small>' +
          proj.docs.length +
          ' DOCX</small><button class="danger ico" title="Удалить проект" data-delete="' +
          i +
          '">' +
          icon('trash-2') +
          '</button></div>',
      )
      .join('') +
      '<label>Название<input id="rename" maxlength="80" value="' +
      esc(p.name) +
      '"></label><div class="actions"><button id="ren">Переименовать</button><button id="new" class="primary">Создать проект</button></div>',
  );
  $$('[data-project]').forEach(
    (b) =>
      (b.onclick = () => {
        hide();
        setProject(+b.dataset.project);
      }),
  );
  $$('[data-delete]').forEach(
    (b) =>
      (b.onclick = async () => {
        const i = +b.dataset.delete,
          d = projects[i];
        if (!confirm('Удалить проект «' + d.name + '» вместе с его файлами?')) return;
        for (const file of [...d.docs, d.template].filter(Boolean))
          await api('docs/' + file.id, undefined, 'DELETE');
        projects.splice(i, 1);
        if (!projects.length) projects.push(project('Новый проект'));
        hide();
        setProject(0);
      }),
  );
  $('#ren').onclick = () => {
    p.name = $('#rename').value.trim() || p.name;
    hide();
    render();
  };
  $('#new').onclick = () => {
    projects.push(
      project(
        ($('#rename').value.trim() !== p.name && $('#rename').value.trim()) ||
          'Проект ' + (projects.length + 1),
      ),
    );
    hide();
    setProject(projects.length - 1);
  };
}
function aiDialog() {
  show(
    'Настройки ИИ',
    '<p>На указанный адрес отправляются выбранные фрагменты и ключ. Прямой перенос работает без сети.</p>' +
      '<label>Адрес службы ИИ<input id="base" value="' +
      esc(settings.url) +
      '"></label><label>Модель<div class="row"><input id="model" list="models" value="' +
      esc(settings.model) +
      '"><button class="outline" id="listModels">Список</button></div></label><datalist id="models"></datalist>' +
      '<label>Ключ доступа<input type="password" id="secret" autocomplete="off" placeholder="Ключ службы ИИ"></label><br>' +
      '<label class="check"><input id="remember" type="checkbox" ' +
      (localStorage.aiKey ? 'checked' : '') +
      '>Запомнить ключ в этом браузере</label><br>' +
      '<label class="check"><input id="think" type="checkbox" ' +
      (settings.no_thinking ? 'checked' : '') +
      '>Отключить рассуждения, если модель поддерживает</label>' +
      '<p id="response" class="green"></p><div class="actions"><button id="test" class="outline">Проверить подключение</button><button id="accept" class="primary">Сохранить</button></div>',
  );
  $('#secret').value = settings.key;
  let checked = false;
  const data = () => ({
    url: $('#base').value.trim(),
    model: $('#model').value.trim(),
    key: $('#secret').value.trim(),
    no_thinking: $('#think').checked,
  });
  $('#base').oninput = () => {
    $('#secret').value = '';
  };
  $$('#inside input').forEach((el) => el.addEventListener('input', () => (checked = false)));
  $('#listModels').onclick = async () => {
    const models = await api('models', data());
    $('#models').innerHTML = models.map((n) => '<option value="' + esc(n) + '"></option>').join('');
    $('#model').focus();
    $('#model').select();
    $('#response').textContent = 'Доступно моделей: ' + models.length + '. Начните вводить название.';
  };
  $('#test').onclick = async (e) => {
    const btn = e.currentTarget,
      resp = $('#response');
    btn.disabled = true;
    resp.textContent = 'Ждём ответ модели…';
    $('#error').textContent = '';
    try {
      const before = data(),
        result = await api('test', before);
      resp.textContent = 'Ответ модели · ' + result.answer;
      checked = JSON.stringify(before) === JSON.stringify(data());
    } catch (err) {
      resp.textContent = '';
      error(err);
    } finally {
      btn.disabled = false;
    }
  };
  $('#accept').onclick = () => {
    settings = data();
    const { key, ...plain } = settings;
    online = checked;
    localStorage.settings = JSON.stringify(plain);
    localStorage.removeItem('aiKey');
    sessionStorage.removeItem('aiKey');
    if (key) ($('#remember').checked ? localStorage : sessionStorage).aiKey = key;
    hide();
    render();
  };
}
function jobsHTML() {
  return (
    jobs
      .map(
        (j) =>
          '<div class="job"><div class="row"><strong class="grow">' +
          esc(j.name) +
          '</strong><span class="badge ' +
          (j.state === 'done' ? 'ok' : '') +
          '">' +
          { running: 'Обработка', queued: 'Очередь · ' + j.position, done: 'Готово', error: 'Ошибка' }[
            j.state
          ] +
          '</span></div>' +
          '<p class="' +
          (j.state === 'error' ? 'danger' : '') +
          '">' +
          esc(j.step) +
          '</p><div class="small">' +
          new Date(j.created * 1000).toLocaleString('ru') +
          ' · ' +
          j.seconds +
          ' с · Связей ' +
          j.links +
          ' · Фрагменты ' +
          j.done +
          '/' +
          j.total +
          '</div>' +
          (j.state === 'running'
            ? '<progress max="' + Math.max(j.total, 1) + '" value="' + j.done + '"></progress>'
            : '') +
          j.warnings.map((w) => '<p class="danger">' + esc(w) + '</p>').join('') +
          (['done', 'error'].includes(j.state)
            ? '<div class="actions"><button class="danger" data-discard="' +
              j.id +
              '">Удалить</button>' +
              (j.state === 'done'
                ? '<button class="primary" data-save="' + j.id + '">Скачать DOCX</button>'
                : '') +
              '</div>'
            : '') +
          '</div>',
      )
      .join('') || '<p>Здесь появятся задания и готовые документы.</p>'
  );
}
function jobPanel() {
  const scroll = modal.scrollTop;
  show('История заданий', jobsHTML(), 'jobs');
  modal.scrollTop = scroll;
  $$('[data-save]').forEach(
    (b) =>
      (b.onclick = async () => {
        const id = b.dataset.save,
          j = jobs.find((x) => x.id === id);
        const blob = await api('jobs/' + id, undefined, 'GET', true);
        download(blob, j.name);
      }),
  );
  $$('[data-discard]').forEach(
    (b) =>
      (b.onclick = async () => {
        if (confirm('Удалить задание и результат?')) {
          await api('jobs/' + b.dataset.discard, undefined, 'DELETE');
          await poll(true);
        }
      }),
  );
}
async function poll(force = false) {
  const before = JSON.stringify(jobs);
  jobs = await api('jobs');
  const j = jobs[0];
  if (!force && before === JSON.stringify(jobs)) return;
  $('#status').innerHTML = j
    ? '<span class="cut">' +
      esc(j.step) +
      (j.state === 'running' ? ' · ' + j.done + '/' + j.total + ' · ' + j.seconds + ' с' : '') +
      '</span>'
    : icon('check') + ' Автосохранение';
  if (modal.open && modal.dataset.kind === 'jobs') jobPanel();
  else if (j && latest === j.id && ['done', 'error'].includes(j.state)) {
    toast(j.step);
    latest = '';
  }
}
async function build() {
  const flows = p.flows.filter(valid);
  if (!flows.length) return toast('Добавьте исходный блок и выберите раздел итогового DOCX');
  const pending = p.flows.filter((f) => f.inputs.length && !valid(f));
  if (pending.length && !confirm('Веток без раздела: ' + pending.length + '. Собрать только готовые?'))
    return;
  const ai = flows.filter((f) => f.rule !== 'direct');
  const missing = ai.find((f) => f.rule === 'custom' && !f.instruction.trim());
  if (missing) {
    p.active = p.flows.indexOf(missing);
    p.mode = 'canvas';
    render();
    const index = p.flows.indexOf(missing) - p.active;
    $('.op[data-branch="' + index + '"] textarea')?.focus({ preventScroll: true });
    return toast('Введите инструкцию для блока «' + heading(block(missing.inputs[0])) + '»');
  }
  if (ai.length) {
    if (!settings.url || !settings.model || (!settings.key && settings.url.includes('zukko.pro')))
      return aiDialog();
    if (
      !confirm(
        'Отправить текст выбранных блоков (' +
          ai.reduce((n, f) => n + f.inputs.length, 0) +
          ') в ' +
          settings.model +
          ' через ' +
          settings.url +
          '? Расход токенов зависит от объёма текста.',
      )
    )
      return;
  }
  $('#build').disabled = true;
  try {
    const data = {
      docs: p.docs.map((d) => d.id),
      template: p.template.id,
      flows: flows.map(({ inputs, target, rule, instruction }) => ({
        inputs,
        target,
        rule,
        instruction,
      })),
      ...(ai.length ? { ai: settings } : {}),
    };
    latest = (await api('jobs', data)).id;
    await poll(true);
    jobPanel();
  } finally {
    $('#build').disabled = false;
  }
}
$('#demo').onclick = async () => {
  if (loading) return;
  const samples = await Promise.all(
    ['Техническое задание', 'Регламент', 'Руководство'].map(async (name) => {
      const r = await fetch('/samples/' + name + '.docx');
      if (!r.ok) throw Error('Пример недоступен');
      return new File([await r.blob()], name + '.docx');
    }),
  );
  projects.push(project('Пример · Руководство'));
  setProject(projects.length - 1);
  await upload(samples.slice(0, 2));
  await upload([samples[2]], true);
  if (p.docs.length === 2 && p.template) {
    p.flows = [
      {
        ...fresh(),
        title: 'Условия запуска',
        inputs: [make(p.docs[0].id + ':1'), make(p.docs[1].id + ':0')],
        rule: 'short',
        target: 1,
      },
      { ...fresh(), title: 'Назначение', inputs: [make(p.docs[0].id + ':0')], target: 0 },
    ];
    render();
  }
};
$('#sources').onchange = (e) => {
  upload([...e.target.files]);
  e.target.value = '';
};
$('#destination').onchange = (e) => {
  upload([...e.target.files], true);
  e.target.value = '';
};
$('#undo').onclick = undo;
$('#project').onclick = () => {
  if (!loading) projectList();
};
$('#ai').onclick = aiDialog;
$('#export').onclick = exportScheme;
$('#import').onclick = () => $('#scheme').click();
$('#build').onclick = build;
$('#history').onclick = $('#status').onclick = async () => {
  await poll();
  jobPanel();
};
for (const m of ['canvas', 'map'])
  $('#' + m).onclick = () => {
    p.mode = m;
    selected = '';
    render();
  };
document.addEventListener('keydown', (e) => {
  if (modal.open || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (e.ctrlKey || e.metaKey) {
    if (e.code === 'KeyZ') {
      e.preventDefault();
      undo();
    }
    if (e.code === 'KeyK') {
      e.preventDefault();
      $('#query')?.focus();
    }
    if (e.code === 'KeyS') {
      e.preventDefault();
      exportScheme();
    }
  }
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
async function start() {
  const demo = new URLSearchParams(location.search).has('demo');
  config = await api('config');
  if (location.hash.startsWith('#connect=') && !config.server) {
    const nonce = location.hash.slice(9);
    window.history.replaceState(null, '', '/');
    const r = await fetch('/api/connect', { method: 'POST', headers: { 'X-Setup': nonce } });
    if (r.ok) {
      sessionStorage.aiKey = (await r.json()).key;
      localStorage.settings = JSON.stringify({
        url: config.url,
        model: config.model,
        no_thinking: true,
      });
      toast('DeepSeek настроен для этой вкладки');
    }
  }
  settings = {
    url: config.url,
    model: config.model,
    no_thinking: true,
    ...JSON.parse(localStorage.settings || '{}'),
    key: sessionStorage.aiKey || localStorage.aiKey || '',
  };
  db = await new Promise((ok, fail) => {
    const r = indexedDB.open('docflow-' + token, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('projects');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });
  const saved = await new Promise((ok, fail) => {
    const r = db.transaction('projects').objectStore('projects').get('state');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });
  projects = saved?.projects || [project('Новый проект')];
  const available = new Set(await api('docs'));
  async function loadDoc(d) {
    if (!d || typeof d !== 'string') return d;
    storedDocs.add(d);
    if (!available.has(d)) return { id: d };
    const data = await new Promise((ok, fail) => {
      const r = db.transaction('projects').objectStore('projects').get(d);
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
    });
    if (!data) throw Error('Не удалось восстановить индекс документа.');
    return data;
  }
  let expired = false;
  for (const pr of projects) {
    pr.docs = await Promise.all(pr.docs.map(loadDoc));
    pr.template = await loadDoc(pr.template);
    if (pr.template && !available.has(pr.template.id)) {
      pr.template = null;
      expired = true;
      pr.flows.forEach((f) => (f.target = -1));
    }
    if (pr.docs.some((d) => !available.has(d.id))) {
      expired = true;
      pr.docs = pr.docs.filter((d) => available.has(d.id));
      pr.flows.forEach((f) => (f.inputs = f.inputs.filter((x) => available.has(x.doc))));
    }
  }
  setProject(saved?.pi || 0);
  if (demo) {
    window.history.replaceState(null, '', '/');
    await $('#demo').onclick();
  }
  if (expired)
    warn(
      'Некоторые файлы больше не хранятся на сервере. Загрузите их заново и примените сохранённую схему.',
    );
  await poll(true);
  setInterval(
    () =>
      poll().catch(() => {
        $('#status').textContent = 'Нет связи с сервером';
      }),
    1800,
  );
}
start().catch((e) => warn('Не удалось запустить приложение. ' + e.message));
