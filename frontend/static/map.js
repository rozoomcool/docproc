export function drawMap(c) {
  const {
    p,
    $,
    $$,
    workspace,
    icon,
    esc,
    toast,
    render,
    backup,
    key,
    make,
    library,
    bindLibrary,
    drop,
    docHTML,
    editFlow,
    select,
    getSelected,
    valid,
  } = c;
  const dst = p.template;
  workspace.innerHTML =
    '<section class="fmap"><div class="column">' +
    library() +
    '</div><div class="channel"><svg class="wires"></svg></div>' +
    '<div class="column last"><div class="pad row"><h3 class="grow">Итоговый документ</h3><button class="outline" id="destfile">' +
    icon('replace') +
    (dst ? 'Заменить' : 'Добавить') +
    '</button></div><div class="list" id="outlist">' +
    (dst
      ? docHTML(dst, 0, true)
      : '<button class="dropbox wide" id="emptydest">' + icon('upload') + 'Выбрать итоговый DOCX</button>') +
    '</div></div></section>';
  $('#destfile').onclick = () => $('#destination').click();
  if ($('#emptydest')) $('#emptydest').onclick = $('#destfile').onclick;
  drop($('.last'), true);
  const svg = $('.wires');
  let link = null,
    raf;
  const colors = {
    merge: '#8841ac',
    short: '#ad5205',
    long: '#087b68',
    direct: '#325bd0',
    custom: '#8243b2',
  };
  const labels = {
    merge: '✦ Объединить',
    short: '− Сократить',
    long: '+ Развернуть',
    direct: '→ Перенос',
    custom: '✦ Правило',
  };
  function draw() {
    if (!svg.isConnected) return;
    const rect = svg.getBoundingClientRect(),
      width = rect.width,
      height = rect.height;
    const rows = new Map($$('.block').map((e) => [e.dataset.k, e]));
    const cards = new Map($$('.file').map((e) => [e.dataset.id, e]));
    function location(k) {
      const b = rows.get(k),
        card = cards.get(k.split(':')[0]);
      const e = b || card;
      if (!e) return [8, true];
      const r = e.getBoundingClientRect(),
        list = e.closest('.list').getBoundingClientRect();
      const y = r.top + r.height / 2,
        edge = y < list.top || y > list.bottom || !b;
      return [
        edge ? (y < (list.top + list.bottom) / 2 ? list.top - rect.top + 4 : height - 6) : y - rect.top,
        edge,
      ];
    }
    const lines = [];
    p.flows.forEach((f, i) => {
      if (!valid(f)) return;
      const [v, ve] = location(dst.id + ':' + f.target);
      f.inputs.forEach((x, j) => {
        const [y, ye] = location(key(x));
        const color = colors[f.rule],
          mid = (y + v) / 2,
          selected = link === i + ':' + j;
        const d =
          'M0 ' + y + ' C' + width * 0.46 + ' ' + y + ' ' + width * 0.54 + ' ' + v + ' ' + width + ' ' + v;
        const txt = labels[f.rule] + (x.tables ? '' : ' −▦') + (x.figures ? '' : ' −▧');
        const box = Math.min(width - 6, txt.length * 7 + 18);
        lines.push({ i, j, d, color, mid, selected, v, edge: ye || ve, txt, box });
      });
    });
    const slots = [];
    svg.innerHTML = lines
      .sort((a, b) => a.selected - b.selected)
      .map(({ i, j, d, color, mid, selected, v, edge, txt, box }) => {
        const show = selected || !slots.some((y) => Math.abs(mid - y) < 23);
        if (show) slots.push(mid);
        return (
          '<g data-idx="' +
          i +
          ':' +
          j +
          '" fill="none" stroke="' +
          color +
          '" opacity="' +
          (link && !selected ? 0.32 : 1) +
          '"><title>' +
          esc(txt) +
          '</title>' +
          '<path d="' +
          d +
          '" stroke-width="14" stroke="transparent"/><path d="' +
          d +
          '" stroke-width="' +
          (selected ? 3 : 1.75) +
          '" ' +
          (edge ? 'stroke-dasharray="5 5"' : '') +
          '/>' +
          '<path d="M' +
          (width - 9) +
          ' ' +
          (v - 5) +
          'l8 5 -8 5" stroke-width="2"/>' +
          (show
            ? '<rect x="' +
              (width - box) / 2 +
              '" y="' +
              (mid - 11) +
              '" width="' +
              box +
              '" height="22" rx="8" fill="' +
              (selected ? color : 'white') +
              '"/><text x="50%" y="' +
              (mid + 4) +
              '" text-anchor="middle" stroke="none" fill="' +
              (selected ? 'white' : color) +
              '">' +
              esc(txt) +
              '</text>'
            : '') +
          '</g>'
        );
      })
      .join('');
  }
  function schedule() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(draw);
  }
  function connect(k, idx) {
    if (!k) return toast('Выберите исходный заголовок слева');
    for (const [i, f] of p.flows.entries()) {
      const j = f.inputs.findIndex((x) => key(x) === k);
      if (j >= 0 && f.target === idx) {
        editFlow(i, j);
        return;
      }
    }
    backup();
    const f = c.fresh();
    f.inputs = [make(k)];
    f.target = idx;
    const empty = p.flows.findIndex((t) => !t.inputs.length && t.target < 0);
    if (empty < 0) p.active = p.flows.push(f) - 1;
    else {
      p.active = empty;
      p.flows[empty] = f;
    }
    select('');
    render();
  }
  function highlight(row, k) {
    link = null;
    select(k);
    $$('.block.selected').forEach((e) => e.classList.remove('selected'));
    row?.classList.add('selected');
    schedule();
  }
  bindLibrary((row, k) => {
    if (row.dataset.target === 'true') {
      row.onclick = () => connect(getSelected(), +row.dataset.index);
      return;
    }
    row.onclick = () => highlight(row, k);
    row.onpointerdown = (e) => {
      if (e.target.closest('.peek') || e.button !== 0) return;
      const from = row.getBoundingClientRect();
      let line, hover;
      function move(ev) {
        if (!line && Math.abs(ev.clientX - e.clientX) < 5) return;
        if (!line) {
          line = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          line.id = 'floatline';
          line.setAttribute('width', '100%');
          line.setAttribute('height', '100%');
          document.body.append(line);
        }
        const a = from.right,
          b = from.y + from.height / 2,
          x = ev.clientX,
          y = ev.clientY;
        hover?.classList.remove('selected');
        hover = document.elementFromPoint(x, y)?.closest('.block[data-target="true"]');
        hover?.classList.add('selected');
        line.innerHTML =
          '<path d="M' +
          a +
          ' ' +
          b +
          ' C' +
          (a + 100) +
          ' ' +
          b +
          ' ' +
          (x - 100) +
          ' ' +
          y +
          ' ' +
          x +
          ' ' +
          y +
          '" stroke="#2851e7" fill="none" stroke-width="2"/>';
      }
      function release(ev) {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', release);
        window.removeEventListener('pointercancel', release);
        line?.remove();
        hover?.classList.remove('selected');
        if (hover && ev.type === 'pointerup') connect(k, +hover.dataset.index);
      }
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', release);
      window.addEventListener('pointercancel', release);
    };
  });
  let lastTime = 0;
  svg.onclick = (e) => {
    const idx = e.target.closest('g')?.dataset.idx;
    const now = performance.now();
    if (idx && link === idx && now - lastTime < 500) {
      editFlow(...idx.split(':').map(Number));
      lastTime = 0;
      return;
    }
    lastTime = now;
    link = idx;
    select('');
    schedule();
  };
  document.onkeydown = (e) => {
    if ($('#modal').open || /INPUT|TEXTAREA/.test(e.target.tagName)) return;
    if (e.key === 'Escape') highlight(null, '');
    if (e.key === 'Delete' && link) {
      const [i, j] = link.split(':').map(Number);
      backup();
      p.flows[i].inputs.splice(j, 1);
      if (!p.flows[i].inputs.length) c.removeFlow(i);
      render();
    }
  };
  $('#library').onscroll = $('#outlist').onscroll = window.onresize = schedule;
  schedule();
}
