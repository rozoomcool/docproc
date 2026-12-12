export function drawBoard(c) {
  const {
    p,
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
    key,
    make,
    block,
    heading,
    findDoc,
    flags,
    ruleOptions,
    library,
    bindLibrary,
    sortInputs,
    drop,
    preview,
  } = c;
  const f = active(),
    dst = p.template;
  function title(v, i) {
    return v.title || dst?.blocks[v.target]?.title || 'Схема ' + (i + 1);
  }
  const group = p.flows.filter((v) => v.sheet === f.sheet);
  const inputs = group.flatMap((v) => v.inputs);
  const tabHTML = p.flows
    .map((v, i) => ({ v, i }))
    .filter(({ v, i }) => !i || v.sheet !== p.flows[i - 1].sheet)
    .map(
      ({ v, i }, n) =>
        '<button class="tab ' +
        (i === p.active ? 'active' : '') +
        '" data-tab="' +
        i +
        '" title="' +
        esc(title(v, n)) +
        '"><span class="clip">' +
        esc(title(v, n)) +
        '</span></button>',
    )
    .join('');
  const many = group.length > 1;
  const badge = (i) => (many ? '<span class="branch-id">' + (i + 1) + '</span>' : '');
  const suffix = (i) => (i ? '-' + i : '');
  function operation(v, i) {
    const custom = v.rule === 'custom',
      merge = v.rule === 'merge';
    return (
      '<div class="node op" data-branch="' +
      i +
      '" data-node="op' +
      suffix(i) +
      '"><div class="nodebar">' +
      icon('grip-vertical') +
      badge(i) +
      icon('sparkles') +
      'Преобразование</div>' +
      '<select aria-label="Правило ' +
      (i + 1) +
      '" id="rule' +
      suffix(i) +
      '" class="rule">' +
      ruleOptions(v.rule, inputs.length > 1) +
      '</select>' +
      (custom || merge
        ? '<label>Инструкция' +
          (merge ? ' · необязательно' : '') +
          '<textarea id="prompt' +
          suffix(i) +
          '" placeholder="' +
          (merge ? 'Например, убери повторы и сохрани все требования' : 'Как изменить текст этого блока?') +
          '" maxlength="4000">' +
          esc(v.instruction) +
          '</textarea></label>'
        : '') +
      '<div class="footer small">' +
      {
        direct: 'Без ИИ · сохранить текст',
        merge: 'ИИ · единый текст при сборке',
        custom: 'ИИ · по инструкции для этого блока',
        short: 'ИИ · сократить примерно вдвое',
        long: 'ИИ · подробнее, без новых фактов',
      }[v.rule] +
      '</div>' +
      (merge && inputs.length > 1
        ? '<button class="split wide" type="button">' + icon('split') + 'Настроить по отдельности</button>'
        : '') +
      '<button class="port left" title="Входные блоки"></button><span class="port right"></span></div>'
    );
  }
  const op = group.map(operation).join('');
  function destination(v, i) {
    const src = many ? heading(block(v.inputs[0])) : 'Раздел для вставки';
    return (
      '<div class="route-target"><span class="port left"></span><label><span class="row">' +
      badge(i) +
      '<span class="clip" title="' +
      esc(src) +
      '">' +
      esc(src) +
      '</span></span>' +
      '<select class="route-select" id="target' +
      suffix(i) +
      '" title="' +
      esc(dst.blocks[v.target] ? heading(dst.blocks[v.target]) : 'Выберите заголовок') +
      '"><option value="-1">Выберите заголовок</option>' +
      dst.blocks
        .map(
          (b, j) =>
            '<option value="' +
            j +
            '" ' +
            (v.target === j ? 'selected' : '') +
            '>' +
            esc(heading(b)) +
            '</option>',
        )
        .join('') +
      '</select></label></div>'
    );
  }
  const connected = group.filter(c.valid).length;
  const end =
    '<div class="node end" data-node="end"><div class="nodebar green">' +
    icon('grip-vertical') +
    icon('file-output') +
    'Итоговый DOCX</div>' +
    (dst
      ? '<div class="row"><strong class="clip grow" title="' +
        esc(dst.name) +
        '">' +
        esc(dst.name) +
        '</strong><button class="ico change" title="Заменить итоговый документ">' +
        icon('replace') +
        '</button></div>' +
        group.map(destination).join('')
      : '<span class="port left"></span><button class="dropbox wide change">' +
        icon('upload') +
        'Добавить шаблон<small>Выберите итоговый DOCX</small></button>') +
    '<div class="footer small">' +
    (connected
      ? '<span class="green">' +
        icon('circle-check') +
        ' ' +
        (many ? 'Веток подключено ' + connected + ' из ' + group.length : 'Связь создана') +
        '</span>'
      : 'Ожидает подключения') +
    '</div></div>';

  const nodes =
    inputs
      .map((x, i) => {
        const b = block(x),
          d = findDoc(x.doc);
        return (
          '<div class="node source" data-node="' +
          key(x) +
          '"><div class="nodebar blue">' +
          icon('grip-vertical') +
          badge(i) +
          icon('file-text') +
          '<span class="clip grow" title="' +
          esc(d.name) +
          '">' +
          esc(d.name) +
          '</span><button data-read="' +
          i +
          '" title="Показать текст">' +
          icon('eye') +
          '</button><button data-remove="' +
          i +
          '" title="Убрать с холста">' +
          icon('x') +
          '</button></div>' +
          '<div class="name">' +
          esc(heading(b).slice(0, 74)) +
          (heading(b).length > 74 ? '…' : '') +
          '</div><div class="excerpt">' +
          esc(b.text.slice(0, 200) || 'Текст отсутствует') +
          '</div>' +
          (b.tables || b.figures ? '<div class="footer row wrap">' + flags(x) + '</div>' : '') +
          '<span class="port right"></span></div>'
        );
      })
      .join('') ||
    '<div class="node" data-node="empty"><div class="nodebar blue">' +
      icon('grip-vertical') +
      icon('layers') +
      'Исходные блоки</div><div class="name">С чего начать?</div><p>' +
      (p.docs.length
        ? 'Перетащите блоки из библиотеки справа или нажмите «+» рядом с заголовком.'
        : 'Загрузите документы Word и выберите нужные разделы.') +
      '</p><button class="outline wide" id="choose">' +
      icon('plus') +
      (p.docs.length ? 'Найти блок' : 'Добавить DOCX') +
      '</button><span class="port right"></span></div>';
  workspace.innerHTML =
    '<section id="board"><div class="tabrow"><div class="tabs">' +
    tabHTML +
    '</div>' +
    '<button id="newflow" class="ico" title="Добавить схему">' +
    icon('plus') +
    '</button><button class="ico" id="editflow" title="Переименовать">' +
    icon('pencil') +
    '</button><button id="copyflow" class="ico" title="Дублировать для другого раздела">' +
    icon('copy') +
    '</button><button class="ico" id="removeflow" title="Удалить схему">' +
    icon('trash-2') +
    '</button></div>' +
    '<div class="area"><div class="stage"><svg class="wires"></svg>' +
    nodes +
    op +
    end +
    '</div><div class="toolbar row"><button id="minus" title="Уменьшить">' +
    icon('minus') +
    '</button><small id="zoom"></small><button id="plus" title="Увеличить">' +
    icon('plus') +
    '</button><button id="fit" title="Уместить на экране">' +
    icon('maximize') +
    '</button><button id="align" title="Выровнять блоки">' +
    icon('align-horizontal-distribute-center') +
    '</button></div></div></section><aside>' +
    library() +
    '</aside>';
  const area = $('.area'),
    stage = $('.stage'),
    wires = $('.wires');
  let view = f.view || { z: 1, x: 0, y: 0 };
  function paint() {
    stage.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.z + ')';
    $('#zoom').textContent = Math.round(100 * view.z) + '%';
    function line(a, b, color, solid, route = null) {
      const x = a.offsetLeft + a.offsetWidth,
        y = a.offsetTop + a.offsetHeight / 2,
        u = b.offsetLeft,
        v = b.offsetTop + (route ? route.offsetTop + route.offsetHeight / 2 : b.offsetHeight / 2),
        h = Math.max(40, Math.abs(u - x) * 0.47);
      return (
        '<path d="M' +
        x +
        ' ' +
        y +
        ' C' +
        (x + h) +
        ' ' +
        y +
        ' ' +
        (u - h) +
        ' ' +
        v +
        ' ' +
        u +
        ' ' +
        v +
        '" stroke="' +
        color +
        '" stroke-width="2.2" fill="none" ' +
        (!solid ? 'stroke-dasharray="5 6"' : '') +
        '/><path d="M' +
        (u - 14) +
        ' ' +
        (v - 5) +
        'l8 5 -8 5" fill="none" stroke="' +
        color +
        '" stroke-width="2"/>'
      );
    }
    const ops = $$('.op'),
      routes = $$('.route-target');
    wires.innerHTML =
      $$('.node:not(.op):not(.end)')
        .map((node, i) => line(node, ops[many ? i : 0], '#597bf0', inputs.length))
        .join('') + ops.map((op, i) => line(op, $('.end'), '#17a18b', c.valid(group[i]), routes[i])).join('');
  }
  function fit() {
    const nodes = $$('.node'),
      l = Math.min(...nodes.map((n) => n.offsetLeft)),
      t = Math.min(...nodes.map((n) => n.offsetTop)),
      w = Math.max(...nodes.map((n) => n.offsetLeft + n.offsetWidth)) - l,
      h = Math.max(...nodes.map((n) => n.offsetTop + n.offsetHeight)) - t;
    view.z = Math.max(0.24, Math.min(1.12, (area.clientWidth - 64) / w, (area.clientHeight - 94) / h));
    view.x = (area.clientWidth - w * view.z) / 2 - l * view.z;
    view.y = (area.clientHeight - 36 - h * view.z) / 2 - t * view.z;
    f.view = view;
    paint();
    save();
  }
  function layout() {
    const sources = $$('.node:not(.op):not(.end)'),
      ops = $$('.op'),
      end = $('.end');
    function place(el, x, y) {
      const pos = f.pos[el.dataset.node] || [x, y];
      el.style.left = pos[0] + 'px';
      el.style.top = pos[1] + 'px';
    }
    let y = 0;
    if (many) {
      sources.forEach((s, i) => {
        const h = Math.max(s.offsetHeight, ops[i].offsetHeight);
        place(s, 0, y + (h - s.offsetHeight) / 2);
        place(ops[i], 354, y + (h - ops[i].offsetHeight) / 2);
        y += h + 32;
      });
    } else {
      for (const s of sources) {
        place(s, 0, y);
        y += s.offsetHeight + 32;
      }
      place(ops[0], 354, (y - 32 - ops[0].offsetHeight) / 2);
    }
    place(end, 710, (y - 32 - end.offsetHeight) / 2);
    if (!f.view) fit();
    else paint();
  }
  function replaceGroup(next) {
    p.flows.splice(p.active, group.length, ...next);
    next[0].view = null;
    next[0].pos = {};
    render();
  }
  function add(k) {
    if (inputs.some((x) => key(x) === k)) return toast('Блок уже на холсте');
    const x = make(k);
    if (!block(x)) return;
    backup();
    if (!inputs.length || f.rule === 'merge') {
      f.inputs.push(x);
      sortInputs(f);
      replaceGroup(group);
    } else {
      const v = {
        ...c.fresh(),
        sheet: f.sheet,
        title: f.title,
        inputs: [x],
        target: group.every((g) => g.target === f.target) ? f.target : -1,
      };
      replaceGroup([...group, v]);
    }
  }

  bindLibrary((row, k) => {
    row.onclick = () => add(k);
    row.ondragstart = (e) => e.dataTransfer.setData('text/plain', k);
  });
  icons();
  layout();
  const observer = new ResizeObserver(() => {
    if (!area.isConnected) {
      observer.disconnect();
      return;
    }
    paint();
  });
  $$('.node').forEach((el) => observer.observe(el));
  area.ondragover = (e) => {
    e.preventDefault();
    area.classList.add('dragging');
  };
  area.ondragleave = (e) => {
    if (!area.contains(e.relatedTarget)) area.classList.remove('dragging');
  };
  area.ondrop = (e) => {
    e.preventDefault();
    area.classList.remove('dragging');
    if (e.dataTransfer.files.length) {
      c.upload?.(e.dataTransfer.files);
      return;
    }
    add(e.dataTransfer.getData('text/plain'));
  };
  $('.change').onclick = () => $('#destination').click();
  drop($('.end'), true);
  if ($('#choose'))
    $('#choose').onclick = () => (p.docs.length ? $('#query').focus() : $('#sources').click());
  function changeRule(v, rule) {
    if (rule === v.rule) return;
    if (rule === 'merge' && many) {
      const changes = group.some((t) => t.target !== v.target || t.rule !== 'direct');
      if (
        changes &&
        !confirm(
          'Объединить все блоки этой вкладки в один текст? Отдельные правила заменятся общим. Раздел назначения будет взят из выбранной ветки.',
        )
      ) {
        render();
        return;
      }
      backup();
      const merged = { ...f, inputs: inputs.slice(), target: v.target, rule, instruction: '' };
      sortInputs(merged);
      replaceGroup([merged]);
      return;
    }
    backup();
    v.rule = rule;
    v.instruction = '';
    f.view = null;
    render();
  }
  $$('.op').forEach((op, i) => {
    const v = group[i];
    op.querySelector('.left').onclick = () => $('#query').focus();
    op.querySelector('select').onchange = (e) => changeRule(v, e.target.value);
    const split = op.querySelector('.split');
    if (split) split.onclick = () => changeRule(v, 'direct');
    const prompt = op.querySelector('textarea');
    if (prompt)
      prompt.oninput = (e) => {
        v.instruction = e.target.value;
        save();
      };
  });
  $$('.route-select').forEach(
    (el, i) =>
      (el.onchange = (e) => {
        backup();
        group[i].target = +e.target.value;
        render();
      }),
  );
  $$('.source').forEach((el, i) => {
    const input = inputs[i];
    el.querySelectorAll('[data-object]').forEach(
      (x) =>
        (x.onchange = () => {
          backup();
          input[x.dataset.object] = x.checked;
          save();
        }),
    );
    el.querySelector('[data-read]').onclick = () => preview(key(input));
    el.querySelector('[data-remove]').onclick = () => {
      backup();
      if (many) replaceGroup(group.filter((_, idx) => idx !== i));
      else {
        f.inputs.splice(i, 1);
        if (f.rule === 'merge' && f.inputs.length < 2) {
          f.rule = 'direct';
          f.instruction = '';
        }
        replaceGroup([f]);
      }
    };
  });
  $$('.tab').forEach(
    (b) =>
      (b.onclick = () => {
        p.active = +b.dataset.tab;
        render();
      }),
  );
  function create(copy) {
    backup();
    const sheet = c.fresh().sheet;
    const next = copy
      ? structuredClone(group).map((v) => ({ ...v, sheet, target: -1, title: '' }))
      : [c.fresh()];
    p.active = p.flows.length;
    p.flows.push(...next);
    render();
    $('.tab.active').scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  $('#newflow').onclick = () => create(false);
  $('#copyflow').onclick = () => create(true);
  $('#editflow').onclick = () => {
    const t = prompt('Название схемы', title(f, p.active));
    if (t !== null) {
      backup();
      for (const v of group) v.title = t.trim().slice(0, 60);
      render();
    }
  };
  $('#removeflow').onclick = () => {
    if (!inputs.length || confirm('Удалить эту схему со всеми её ветками?')) {
      backup();
      p.flows.splice(p.active, group.length);
      if (!p.flows.length) p.flows.push(c.fresh());
      p.active = Math.min(p.active, p.flows.length - 1);
      render();
    }
  };

  function zoom(amount, x = area.clientWidth / 2, y = area.clientHeight / 2) {
    const z = Math.min(2, Math.max(0.16, view.z * amount)),
      factor = z / view.z;
    view.x = x + (view.x - x) * factor;
    view.y = y + (view.y - y) * factor;
    view.z = z;
    f.view = view;
    paint();
  }
  $('#plus').onclick = () => {
    zoom(1.15);
    save();
  };
  $('#minus').onclick = () => {
    zoom(1 / 1.15);
    save();
  };
  $('#fit').onclick = fit;
  $('#align').onclick = () => {
    backup();
    f.pos = {};
    f.view = null;
    layout();
  };
  let timer;
  area.onwheel = (e) => {
    if (e.target.closest('textarea,select')) return;
    e.preventDefault();
    const rect = area.getBoundingClientRect();
    zoom(Math.exp(-e.deltaY * 0.0017), e.clientX - rect.x, e.clientY - rect.y);
    clearTimeout(timer);
    timer = setTimeout(save, 250);
  };
  area.onpointerdown = (e) => {
    if (e.button !== 0 || e.target.closest('button,input,textarea,select,label,.toolbar')) return;
    const node = e.target.closest('.node');
    if (node && !e.target.closest('.nodebar')) return;
    const x = e.clientX,
      y = e.clientY,
      a = node ? node.offsetLeft : view.x,
      b = node ? node.offsetTop : view.y;
    area.classList.add('grabbing');
    area.setPointerCapture(e.pointerId);
    area.onpointermove = (ev) => {
      const dx = ev.clientX - x,
        dy = ev.clientY - y;
      if (node) {
        const l = a + dx / view.z,
          t = b + dy / view.z;
        node.style.left = l + 'px';
        node.style.top = t + 'px';
        f.pos[node.dataset.node] = [l, t];
      } else {
        view.x = a + dx;
        view.y = b + dy;
      }
      f.view = view;
      paint();
    };
    area.onpointerup = area.onpointercancel = () => {
      area.classList.remove('grabbing');
      area.onpointermove = null;
      save();
    };
  };
  if (f.view?.width && f.view.width !== area.clientWidth) fit();
  view.width = area.clientWidth;
  window.onresize = () => {
    fit();
    view.width = area.clientWidth;
  };
  document.onkeydown = null;
}
