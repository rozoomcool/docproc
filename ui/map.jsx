import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FilePlus2,
  Replace,
  Trash2,
  Upload,
  Table2,
  Image,
  FileText,
} from 'lucide-react';
import { heading, sources, node, id, blockNode, connect, rules, ordered } from './model';
import { notify } from './live';
import { MousePointer2 } from 'lucide-react';
import { color } from './graph';

export function Drop({ onFiles, children, className = 'drop' }) {
  const [active, set] = useState(false);
  return (
    <div
      className={className + (active ? ' over' : '')}
      onDragOver={(e) => {
        e.preventDefault();
        set(true);
      }}
      onDragLeave={() => set(false)}
      onDrop={(e) => {
        e.preventDefault();
        set(false);
        if (e.dataTransfer.files.length) onFiles([...e.dataTransfer.files]);
      }}
    >
      {children}
    </div>
  );
}
export function FileRow({ doc, index, active, open, toggle, remove }) {
  return (
    <div className={'fileRow ' + (active ? 'active' : '')}>
      <button className="grow clip" title={doc.name} onClick={toggle}>
        {open ? <ChevronDown /> : <ChevronRight />}
        <span className="index">{index + 1}</span>
        <span className="clip grow">{doc.name}</span>
        <small>{doc.blocks.length}</small>
      </button>
      <button title="Удалить документ" onClick={() => remove(doc)}>
        <Trash2 />
      </button>
    </div>
  );
}
export function Details({ b }) {
  return (
    <small>
      {b.empty ? (
        'Нет содержимого'
      ) : (
        <>
          <Table2 />
          {b.tables}
          <Image />
          {b.figures}
        </>
      )}
    </small>
  );
}
const styles = {
  direct: ['→', '#3867cb'],
  short: ['−', '#b65d13'],
  long: ['+', '#087b68'],
  custom: ['✦', '#8647c6'],
  merge: ['✦', '#8647c6'],
};
export function Mapping({
  docs,
  sheet,
  template,
  update,
  editEdge,
  pick,
  pickDocs,
  onFiles,
  onTarget,
  removeDoc,
  peers,
  presence,
}) {
  const ref = useRef(),
    [collapsed, toggle] = useState({}),
    [selected, select] = useState(''),
    [edge, choose] = useState(null),
    [lines, draw] = useState([]),
    [wire, drag] = useState(null);
  const outputs = ordered(sheet, docs);
  const links = outputs.flatMap((e) =>
    sources(sheet, e.source).map((n) => ({ e, n, key: n.doc + ':' + n.block })),
  );
  const frame = useRef();
  function paint() {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const root = ref.current;
      if (!root) return;
      const rect = root.querySelector('.wires').getBoundingClientRect();
      const rows = new Map([...root.querySelectorAll('[data-row]')].map((r) => [r.dataset.row, r]));
      function pos(key) {
        const item = rows.get(key),
          el = item || rows.get(key.split(':')[0]);
        if (!el) return [8, true];
        const r = el.getBoundingClientRect(),
          scroll = el.closest('.scroll').getBoundingClientRect();
        const y = r.top + r.height / 2;
        const lost = !item || y < scroll.top || y > scroll.bottom;
        return [
          lost
            ? (y < scroll.top + scroll.height / 2 ? scroll.top + 5 : scroll.bottom - 5) - rect.top
            : y - rect.top,
          lost,
        ];
      }
      const slots = [];
      draw(
        links
          .filter((l) => l.e.section != null)
          .map(({ e, n, key }) => {
            const [a, dashed] = pos(key),
              [b, end] = pos('t:' + e.section),
              w = rect.width;
            const origin = node(sheet, e.source);
            const rule = e.rule !== 'direct' ? e.rule : origin.rule || 'direct';
            const [sign, color] = styles[rule];
            const label =
              sign +
              ' ' +
              rules[rule] +
              (origin.kind === 'transform' ? ' · узел' : '') +
              ((e.tables ?? n.tables) === false ? ' −▦' : '') +
              ((e.figures ?? n.figures) === false ? ' −▧' : '');
            const y = (a + b) / 2,
              show = e.id === edge || !slots.some((t) => Math.abs(t - y) < 24);
            if (show) slots.push(y);
            return {
              e,
              key,
              color,
              label,
              show,
              y,
              w,
              b,
              d: 'M0 ' + a + ' C' + w * 0.48 + ' ' + a + ' ' + w * 0.52 + ' ' + b + ' ' + w + ' ' + b,
              dash: dashed || end,
            };
          }),
      );
    });
  }
  useLayoutEffect(() => {
    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame.current);
    };
  }, [sheet, docs, template, collapsed, edge]);
  function link(k, idx) {
    if (!k) return notify('Сначала выберите исходный заголовок');
    const existing = links.find((l) => l.key === k && l.e.section === idx);
    if (existing) return editEdge(existing.e.id);
    const [doc, block] = k.split(':'),
      n = blockNode(doc, +block, 30, 40 + sheet.nodes.length * 215),
      eid = id();
    update((s) => {
      if (
        s.edges.some(
          (e) =>
            e.target === 'output' &&
            e.section === idx &&
            sources(s, e.source).some((t) => t.doc === doc && t.block === +block),
        )
      )
        return;
      if (!s.nodes.some((v) => v.id === n.id)) s.nodes.push(structuredClone(n));
      connect(s, n.id, 'output', idx, eid);
    });
    select('');
  }
  function begin(e, k) {
    if (e.button !== 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    select(k);
    choose(null);
    presence({ mapSource: k });
    let over;
    function move(ev) {
      if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
      over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-target]')?.dataset.target;
      drag({ x: r.right, y: r.top + r.height / 2, X: ev.clientX, Y: ev.clientY, over });
    }
    function end(ev) {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (over != null && ev.type === 'pointerup') link(k, Number(over));
      drag(null);
      presence({ mapSource: null });
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }
  useEffect(() => {
    function keydown(e) {
      if (document.querySelector('dialog[open]')) return;
      if (e.key === 'Escape') {
        choose(null);
        select('');
      }
      if (e.key === 'Delete' && edge) {
        update((s) => (s.edges = s.edges.filter((v) => v.id !== edge)));
        choose(null);
      }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });
  function pointer(e) {
    const r = ref.current.getBoundingClientRect();
    const row = e.target.closest('[data-row]');
    presence({
      mapPoint: {
        x: (e.clientX - r.left) / r.width,
        y: (e.clientY - r.top) / r.height,
        row: row?.dataset.row,
      },
    });
  }
  function cursor(p) {
    const root = ref.current;
    if (!root || p.view !== 'map' || !p.mapPoint) return null;
    const r = root.getBoundingClientRect(),
      at = p.mapPoint;
    const rows = new Map(
      [...root.querySelectorAll('[data-row]')].map((el) => [el.dataset.row, el.getBoundingClientRect()]),
    );
    const row = rows.get(at.row),
      from = rows.get(p.mapSource);
    const x = r.width * at.x,
      y = row ? row.top + row.height / 2 - r.top : at.y * r.height;
    if (y < 0 || y > r.height) return null;
    return (
      <React.Fragment key={p.client}>
        {from && (
          <svg className="floatWire">
            <line
              x1={from.right}
              y1={from.top + from.height / 2}
              x2={x + r.left}
              y2={y + r.top}
              stroke={color(p)}
              strokeWidth={2}
            />
          </svg>
        )}
        <div className="peer-cursor" style={{ left: x, top: y, color: color(p) }}>
          <MousePointer2 fill={color(p)} />
          <b style={{ background: color(p) }}>{String(p.name)}</b>
        </div>
      </React.Fragment>
    );
  }
  return (
    <div
      className="mapping"
      ref={ref}
      onPointerMove={pointer}
      onPointerLeave={() => presence({ mapPoint: null })}
    >
      {peers.map(cursor)}
      <Drop className="column" onFiles={onFiles}>
        <div className="row pad">
          <h3 className="grow">Исходные документы</h3>
          <button onClick={pickDocs}>
            <FilePlus2 />
            Добавить
          </button>
        </div>
        <div className="scroll" onScroll={paint}>
          {!docs.length && (
            <button className="drop" onClick={pickDocs}>
              <Upload />
              Перетащите исходные DOCX
            </button>
          )}
          {docs.map((d, i) => (
            <div key={d.id}>
              <div data-row={d.id}>
                <FileRow
                  doc={d}
                  index={i}
                  open={!collapsed[d.id]}
                  toggle={() => toggle({ ...collapsed, [d.id]: !collapsed[d.id] })}
                  remove={removeDoc}
                />
              </div>
              {!collapsed[d.id] &&
                d.blocks.map((b, j) => {
                  const k = d.id + ':' + j;
                  return (
                    <button
                      key={k}
                      className={'maprow ' + (selected === k ? 'active' : '')}
                      title={heading(b)}
                      data-row={k}
                      onPointerDown={(e) => begin(e, k)}
                      onClick={() => select(k)}
                    >
                      <span className="clip grow">{heading(b)}</span>
                      <Details b={b} />
                      <i />
                    </button>
                  );
                })}
            </div>
          ))}
        </div>
      </Drop>
      <svg className="wires">
        {lines.map(({ e, key, color, label, show, y, w, b, d, dash }) => (
          <g
            key={e.id + key}
            onClick={() => choose(e.id)}
            onDoubleClick={() => editEdge(e.id)}
            stroke={color}
            fill="none"
            style={{ cursor: 'pointer', opacity: edge && edge !== e.id ? 0.4 : 1 }}
          >
            <title>{label}</title>
            <path d={d} stroke="transparent" strokeWidth="17" />
            <path d={d} strokeWidth={edge === e.id ? 3 : 1.75} strokeDasharray={dash ? '6 4' : ''} />
            <path d={'M' + (w - 10) + ' ' + (b - 5) + 'l9 5 -9 5'} strokeWidth={2} />
            {show && (
              <>
                <rect
                  x={w / 2 - label.length * 3.55 - 9}
                  y={y - 11}
                  width={label.length * 7.1 + 18}
                  height="22"
                  rx="8"
                  fill={edge === e.id ? color : 'white'}
                />
                <text
                  x="50%"
                  textAnchor="middle"
                  y={y + 4}
                  fill={edge === e.id ? 'white' : color}
                  stroke="none"
                >
                  {label}
                </text>
              </>
            )}
          </g>
        ))}
      </svg>
      <Drop className="column" onFiles={onTarget}>
        <div className="row pad">
          <h3 className="grow">Итоговый документ</h3>
          <button onClick={pick}>
            <Replace />
            {template ? 'Заменить' : 'Добавить'}
          </button>
        </div>
        <div className="scroll" onScroll={paint}>
          {!template ? (
            <button className="drop" onClick={pick}>
              <Upload />
              Выберите или перетащите итоговый DOCX
            </button>
          ) : (
            <>
              <div className="row pad">
                <FileText />
                {template.name}
              </div>
              {template.blocks.map((b, i) => {
                const total = outputs.filter((e) => e.section === i).length;
                return (
                  <button
                    key={i}
                    data-row={'t:' + i}
                    data-target={i}
                    className={'maprow ' + (wire?.over === String(i) ? 'active' : '')}
                    onClick={() => link(selected, i)}
                    title={heading(b)}
                  >
                    <i />
                    <span className="grow clip">{heading(b)}</span>
                    {total > 1 && <span className="index">{total}</span>}
                  </button>
                );
              })}
            </>
          )}
          {outputs
            .filter((e) => e.section == null)
            .map((e) => (
              <button key={e.id} className="maprow warn" onClick={() => editEdge(e.id)}>
                Вход №{outputs.indexOf(e) + 1} · Назначить раздел
              </button>
            ))}
        </div>
      </Drop>
      {wire && (
        <svg className="floatWire">
          <line x1={wire.x} y1={wire.y} x2={wire.X} y2={wire.Y} stroke="#2851e7" strokeWidth="2" />
        </svg>
      )}
    </div>
  );
}
