import React, {
  useSyncExternalStore,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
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
import { heading, sources, graphIndex, id, blockNode, connect, rules, ordered } from './model';
import { notify } from './live';
import { MousePointer2 } from 'lucide-react';
import { color } from './graph';
import { useHandler } from './hooks';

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
export function FileRow({ doc, index, active, open, toggle, remove, draggable }) {
  return (
    <div className={'fileRow ' + (active ? 'active' : '')}>
      <button
        className="grow clip"
        title={doc.name}
        onClick={toggle}
        draggable={!!draggable && !!doc.blocks.length}
        onDragStart={(ev) => {
          ev.dataTransfer.effectAllowed = 'copy';
          ev.dataTransfer.setData('application/x-docproc', JSON.stringify({ doc: doc.id, whole: true }));
        }}
      >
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
  stream,
  presence,
}) {
  const ref = useRef(),
    [collapsed, toggle] = useState({}),
    [selected, select] = useState(''),
    [edge, choose] = useState(null),
    [lines, draw] = useState([]);
  const wire = useRef(),
    rowsRef = useRef(new Map()),
    cancel = useRef();
  const { outputs, links, counts, index } = useMemo(() => {
    const index = graphIndex(sheet);
    const outputs = ordered(sheet, docs, index);
    const counts = new Map();
    const links = outputs.flatMap((e) => {
      const origins = sources(sheet, e.source, index);
      counts.set(e.section, (counts.get(e.section) || 0) + origins.length);
      return origins.map((n) => ({
        e,
        n,
        key: n.kind === 'document' ? n.doc : n.doc + ':' + n.block,
      }));
    });
    return { index, outputs, links, counts };
  }, [docs, sheet]);
  const frame = useRef();
  function paint() {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const root = ref.current;
      if (!root) return;
      const rect = root.querySelector('.wires').getBoundingClientRect();
      const rows = rowsRef.current;
      const offsets = new Map();
      function pos(key) {
        const item = rows.get(key),
          el = item || rows.get(key.split(':')[0]);
        if (!el) return [8, true];
        const box = el.closest('.scroll');
        if (!offsets.has(box)) offsets.set(box, box.getBoundingClientRect());
        const r = el.getBoundingClientRect(),
          scroll = offsets.get(box);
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
            const origin = index.nodes.get(e.source);
            const rule = e.rule !== 'direct' ? e.rule : origin.rule || 'direct';
            const [sign, color] = styles[rule];
            const label =
              sign +
              ' ' +
              rules[rule] +
              (origin.kind === 'transform' ? ' · узел' : '') +
              ((e.tables ?? n.tables) === false ? ' −▦' : '') +
              ((e.figures ?? n.figures) === false ? ' −▧' : '');
            const mid = (a + b) / 2;
            let y = mid;
            for (let step = 0; step <= Math.ceil(rect.height / 12); step++) {
              const candidate = mid + Math.ceil(step / 2) * (step % 2 ? -25 : 25);
              if (
                candidate >= 12 &&
                candidate <= rect.height - 12 &&
                slots.every((t) => Math.abs(t - candidate) >= 24)
              ) {
                y = candidate;
                break;
              }
            }
            const show = true;
            slots.push(y);
            return {
              e,
              key,
              color,
              label,
              show,
              y,
              w,
              b,
              d: `M0 ${a} C${w * 0.24} ${a} ${w * 0.26} ${y} ${w / 2} ${y} S${w * 0.76} ${b} ${w} ${b}`,
              dash: dashed || end,
            };
          }),
      );
    });
  }
  useLayoutEffect(() => {
    rowsRef.current = new Map(
      [...ref.current.querySelectorAll('[data-row]')].map((el) => [el.dataset.row, el]),
    );
  }, [docs, template, collapsed]);
  useLayoutEffect(() => {
    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame.current);
    };
  }, [sheet, docs, template, collapsed, edge]);
  const link = useHandler((k, idx) => {
    if (!k) return notify('Сначала выберите исходный заголовок');
    const existing = links.find(
      (l) =>
        (l.key === k || (l.n.kind === 'document' && l.n.doc === k.split(':')[0])) && l.e.section === idx,
    );
    if (existing) return editEdge(existing.e.id);
    const [doc, block] = k.split(':'),
      n = blockNode(doc, +block, 30, 40 + sheet.nodes.length * 215),
      eid = id();
    update((s) => {
      const idxGraph = graphIndex(s);
      if (
        s.edges.some(
          (e) =>
            e.target === 'output' &&
            e.section === idx &&
            sources(s, e.source, idxGraph).some(
              (t) => t.doc === doc && (t.kind === 'document' || t.block === +block),
            ),
        )
      )
        return;
      if (!s.nodes.some((v) => v.id === n.id)) s.nodes.push(structuredClone(n));
      connect(s, n.id, 'output', idx, eid);
    });
    select('');
  });
  const begin = useHandler((e, k) => {
    cancel.current?.();
    if (e.button !== 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    select(k);
    choose(null);
    presence({ mapSource: k });
    let over;
    const line = wire.current;
    line.setAttribute('x1', r.right);
    line.setAttribute('y1', r.top + r.height / 2);
    function move(ev) {
      if (!over && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
      const target = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-target]');
      if (target !== over) {
        over?.classList.remove('hoverTarget');
        over = target;
        over?.classList.add('hoverTarget');
      }
      line.setAttribute('x2', ev.clientX);
      line.setAttribute('y2', ev.clientY);
      line.style.visibility = 'visible';
    }
    function end(ev) {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
      line.style.visibility = 'hidden';
      over?.classList.remove('hoverTarget');
      cancel.current = null;
      presence({ mapSource: null });
      if (over && ev?.type === 'pointerup') link(k, Number(over.dataset.target));
    }
    cancel.current = end;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
  });
  useEffect(() => () => cancel.current?.(), [sheet.id]);
  useEffect(() => {
    function keydown(e) {
      if (document.querySelector('dialog[open]')) return;
      if (e.key === 'Escape') {
        cancel.current?.();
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
  const remove = useHandler(removeDoc),
    pickTarget = useHandler(pick);
  const assign = useHandler((i) => link(selected, i));
  useLayoutEffect(() => {
    const row = rowsRef.current.get(selected);
    row?.classList.add('active');
    return () => row?.classList.remove('active');
  }, [selected, docs, template, collapsed]);
  const sourceRows = useMemo(
    () =>
      docs.map((d, i) => (
        <div key={d.id}>
          <div data-row={d.id}>
            <FileRow
              doc={d}
              index={i}
              open={!collapsed[d.id]}
              toggle={() => toggle({ ...collapsed, [d.id]: !collapsed[d.id] })}
              remove={remove}
            />
          </div>
          {!collapsed[d.id] &&
            d.blocks.map((b, j) => {
              const k = d.id + ':' + j;
              return (
                <button
                  key={k}
                  className="maprow"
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
      )),
    [docs, collapsed, begin, remove],
  );
  const targetRows = useMemo(
    () =>
      !template ? (
        <button className="drop" onClick={pickTarget}>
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
            const total = counts.get(i) || 0;
            return (
              <button
                key={i}
                data-row={'t:' + i}
                data-target={i}
                className="maprow"
                onClick={() => assign(i)}
                title={heading(b)}
              >
                <i />
                <span className="grow clip">{heading(b)}</span>
                <Details b={b} />
                {total > 1 && <span className="index">{total}</span>}
              </button>
            );
          })}
        </>
      ),
    [template, counts, assign, pickTarget],
  );
  return (
    <div
      className="mapping"
      ref={ref}
      onPointerMove={pointer}
      onPointerLeave={() => presence({ mapPoint: null })}
    >
      <MapCursors stream={stream} sheetId={sheet.id} rowsRef={rowsRef} host={ref} />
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
          {sourceRows}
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
          {targetRows}
          {outputs.map(
            (e, i) =>
              e.section == null && (
                <button key={e.id} className="maprow warn" onClick={() => editEdge(e.id)}>
                  Вход №{i + 1} · Назначить раздел
                </button>
              ),
          )}
        </div>
      </Drop>
      <svg className="floatWire" aria-hidden="true">
        <line ref={wire} style={{ visibility: 'hidden' }} stroke="#2851e7" strokeWidth="2" />
      </svg>
    </div>
  );
}

function MapCursors({ host: ref, rowsRef, stream, sheetId }) {
  const peers = useSyncExternalStore(stream.subscribe, stream.read);
  function cursor(p) {
    const root = ref.current;
    if (!root || p.sheet !== sheetId || p.view !== 'map' || !p.mapPoint) return null;
    const r = root.getBoundingClientRect(),
      at = p.mapPoint;
    const row = rowsRef.current.get(at.row)?.getBoundingClientRect(),
      from = rowsRef.current.get(p.mapSource)?.getBoundingClientRect();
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
  return peers.map(cursor);
}
