import React, {
  memo,
  useSyncExternalStore,
  createContext,
  useContext,
  useState,
  useMemo,
  useRef,
  useEffect,
  useLayoutEffect,
} from 'react';
import {
  ReactFlow,
  Background,
  BaseEdge,
  useStore,
  Handle,
  Position,
  ReactFlowProvider,
  ViewportPortal,
  Controls,
  MarkerType,
  useReactFlow,
  useUpdateNodeInternals,
} from '@xyflow/react';
import {
  Boxes,
  FileOutput,
  FileText,
  GripVertical,
  MousePointer2,
  Plus,
  Replace,
  Sparkles,
  Trash2,
  Scan,
  ChevronRight,
} from 'lucide-react';
import {
  node,
  heading,
  connect,
  matchingOutput,
  id,
  mergeText,
  rules,
  transformNode,
  blockNode,
  documentNode,
  attachSources,
  targetHint,
} from './model';
import { Flags, Rule, DocumentPicker, ConnectionPicker } from './dialogs';
import { notify } from './live';
import { cardsFor, syncCards, sameFields, shareEdges, effectLabels } from './canvas';
import { useHandler } from './hooks';
import { inputPort, InputRow, InputList } from './inputs';
import { arrange, cable, corridors } from './layout';

const Context = createContext(null);
const phaseLabels = {
  ...effectLabels,
  queued: 'Ожидание',
  running: 'В работе',
  error: 'Ошибка',
  done: 'Готово',
  unlinked: 'Не подключено',
};
const colors = ['#008671', '#db5b24', '#ae40c8', '#4261e1', '#bb4079'];
export const color = (p) => colors[(p.client?.charCodeAt(0) || 0) % colors.length];
function Socket({ out = false, sid, title }) {
  return (
    <Handle
      type={out ? 'source' : 'target'}
      id={sid}
      position={out ? Position.Right : Position.Left}
      title={title || (out ? 'Выход' : 'Вход')}
    />
  );
}
function CardContent({ id: key, data }) {
  const { update, pick, modal, addEdge, remove, editEdge, presence, chooseDocs, chooseSource } =
    useContext(Context);
  const { n, meta, docName, inputs, mode, template, owner, phase, legacy, locked } = data;
  const whole = n.kind === 'document',
    source = whole || n.kind === 'block',
    output = key === 'output',
    templ = mode === 'template',
    bySection = templ && !locked;
  const sections = useMemo(() => {
    const groups = new Map();
    if (bySection)
      inputs.forEach((e) => {
        if (!groups.has(e.section)) groups.set(e.section, []);
        groups.get(e.section).push(e);
      });
    return groups;
  }, [bySection, inputs, template]);
  // React Flow batches size measurements for the whole graph. Only a
  // redistribution of ports at the same total height needs an explicit refresh.
  const updateInternals = useUpdateNodeInternals();
  const previous = useRef(sections);
  useLayoutEffect(() => {
    if (!source && previous.current !== sections) updateInternals(key);
    previous.current = sections;
  }, [key, source, sections, updateInternals]);
  function patch(p) {
    update((s) => {
      const t = node(s, key);
      if (!t) return;
      Object.assign(t, p.ytext ? mergeText(t, p) : p);
      if (t.rule !== 'custom') {
        t.instruction = '';
        t.ytext = '';
      }
    });
  }
  function unlink(e) {
    update((s) => (s.edges = s.edges.filter((v) => v.id !== e.id)));
  }
  function row(e, i) {
    return <InputRow key={e.id} edge={e} index={i} editEdge={editEdge} unlink={unlink} />;
  }
  return (
    <div
      className={
        'card ' + (output ? 'output' : whole ? 'docnode whole-doc' : source ? 'docnode' : 'transform')
      }
      style={owner ? { outline: '2px solid ' + color(owner) } : {}}
      onDragOver={
        n.kind === 'transform'
          ? (ev) => {
              if (ev.dataTransfer.types.includes('application/x-docproc'))
                ev.currentTarget.classList.add('receiving');
            }
          : undefined
      }
      onDragLeave={(ev) => ev.currentTarget.classList.remove('receiving')}
      onDrop={(ev) => ev.currentTarget.classList.remove('receiving')}
    >
      {owner && (
        <span className="peer-tag" style={{ background: color(owner) }}>
          {owner.name}
          {owner.editing === key ? ' · вводит текст' : ''}
        </span>
      )}
      <div className="cardtop">
        <GripVertical />
        <span className="badgeIcon">
          {output ? <FileOutput /> : whole ? <FileText /> : source ? <Boxes /> : <Sparkles />}
        </span>
        <strong className="grow clip">
          {output
            ? 'Итоговый документ'
            : whole
              ? 'Весь документ'
              : source
                ? 'Исходный блок'
                : 'Преобразование'}
        </strong>
        {phase && (
          <small className={'phase ' + phase}>
            {phase === 'done' && n.kind === 'transform' && n.rule === 'direct'
              ? 'Без ИИ'
              : phaseLabels[phase]}
          </small>
        )}
        {output ? (
          <span className="index">{inputs.length}</span>
        ) : (
          <button className="nodrag" title="Удалить узел" onClick={() => remove([key], [])}>
            <Trash2 />
          </button>
        )}
      </div>
      {source && (
        <>
          {whole ? (
            <>
              <div className="sub">Все блоки · {meta?.count}</div>
              <div className="blocktitle clip" title={docName}>
                {docName}
              </div>
            </>
          ) : (
            <>
              <div className="sub clip">
                <FileText />
                {docName}
              </div>
              <button className="blocktitle nodrag" onClick={() => modal({ preview: meta })}>
                {heading(meta) || 'Нет документа'}
              </button>
            </>
          )}
          {meta?.empty && <small>{whole ? 'Нет содержимого' : 'Пустой блок'}</small>}
          <Flags value={n} meta={meta} patch={patch} />
        </>
      )}
      {!source && !output && (
        <>
          {inputs.length > 0 && (
            <>
              <div className="order-heading">Входы · {inputs.length}</div>
              <InputList
                target={key}
                inputs={inputs}
                update={update}
                editEdge={editEdge}
                unlink={unlink}
              />
            </>
          )}
          <div className="next-input">
            <Socket sid="append" title="Подключить ещё один вход" />
            <button className="add-documents nodrag" disabled={locked} onClick={() => chooseDocs(key)}>
              <Plus />
              Добавить документы
            </button>
          </div>
          {!inputs.length && <p className="muted">Перетащите сюда DOCX или блоки из разных файлов.</p>}
          <Rule value={n} patch={patch} focus={(on) => presence({ editing: on ? key : null })} />
        </>
      )}
      {!output && (
        <>
          <Socket out />
          <button
            className="addout nodrag"
            disabled={locked}
            title="Добавить в итоговый документ"
            onClick={() => addEdge(key, 'output', null)}
          >
            <Plus />В документ
            <ChevronRight />
          </button>
        </>
      )}
      {output && (
        <>
          {(templ || !template) && (
            <button
              className={'wide nodrag ' + (locked ? 'choose-target' : 'outline')}
              onClick={pick}
              title={
                locked ? 'Выбрать итоговый документ' : 'Заменить итоговый документ · ' + template.name
              }
            >
              {locked ? (
                <>
                  <FileOutput />
                  Выбрать итоговый документ
                </>
              ) : (
                <>
                  <Replace />
                  <span className="clip">{template.name}</span>
                </>
              )}
            </button>
          )}
          {locked && (
            <p className="target-hint">
              Загрузите DOCX с заголовками. После этого можно добавлять блоки в его разделы.
            </p>
          )}
          {bySection && (
            <label className="output-sort nodrag">
              Порядок блоков
              <select
                aria-label="Порядок блоков"
                value={legacy ? 'source' : 'manual'}
                onChange={(ev) => {
                  const manual = ev.target.value === 'manual';
                  update((s) => {
                    s.manual_order = manual;
                  }, manual);
                }}
              >
                <option value="source">По исходникам</option>
                <option value="manual">Вручную</option>
              </select>
            </label>
          )}
          {bySection &&
            template.blocks.map((b, i) => {
              const items = sections.get(i) || [];
              const label = heading(b);
              return (
                <div
                  className="section"
                  key={i}
                  data-section={i}
                  onDragOver={(ev) => {
                    if (ev.dataTransfer.types.includes('application/x-docproc'))
                      ev.currentTarget.classList.add('receiving');
                  }}
                  onDragLeave={(ev) => ev.currentTarget.classList.remove('receiving')}
                  onDrop={(ev) => ev.currentTarget.classList.remove('receiving')}
                >
                  <div className="row">
                    <b className="grow clip" title={label}>
                      {label}
                    </b>
                    {items.length > 0 && <span className="index">{items.length}</span>}
                  </div>
                  {items.length > 0 && (
                    <InputList
                      target="output"
                      inputs={items}
                      sectionLabel={label}
                      update={update}
                      editEdge={editEdge}
                      unlink={unlink}
                    />
                  )}
                  <div className="next-input">
                    <Socket sid={'section-' + i} title={'Подключить к разделу «' + label + '»'} />
                    <button
                      className="next-label nodrag"
                      onClick={(ev) => chooseSource(i, ev)}
                      aria-label={'Добавить блок в раздел «' + label + '»'}
                    >
                      <Plus />
                      {items.length && !legacy ? 'Добавить в конец раздела' : 'Добавить блок'}
                    </button>
                  </div>
                </div>
              );
            })}
          {bySection && inputs.some((e) => e.section == null) && (
            <p className="warn">Нажмите на название блока и выберите раздел</p>
          )}
          {bySection && inputs.filter((e) => e.section == null).map(row)}
          {(!templ ? inputs.length > 1 : [...sections.values()].some((list) => list.length > 1)) && (
            <small>
              <GripVertical />
              Перетащите строку или измените номер
            </small>
          )}
        </>
      )}
    </div>
  );
}
// NodeWrapper positions the card. The contents don't depend on x/y or zoom.
const types = { card: memo(CardContent, (prev, next) => prev.data === next.data) };
const boxesBySnapshot = new WeakMap();
function obstacles(nodes) {
  let boxes = boxesBySnapshot.get(nodes);
  if (!boxes) {
    boxes = nodes
      .map((n) => ({
        id: n.id,
        inputs: n.data.inputs,
        ...n.position,
        width: n.measured?.width || 326,
        height: n.measured?.height || 220,
      }))
      .sort((a, b) => a.x - b.x);
    boxesBySnapshot.set(nodes, boxes);
  }
  return boxes;
}

function Wire({ route, id, label, style, markerEnd, interactionWidth }) {
  return (
    <>
      <path d={route.path} className="wire-gap" />
      <BaseEdge
        id={id}
        {...route}
        label={label}
        style={style}
        markerEnd={markerEnd}
        interactionWidth={interactionWidth}
        labelBgPadding={[6, 4]}
        labelBgBorderRadius={5}
      />
    </>
  );
}
// Only connections spanning another column need obstacle measurements.
function LongWire(props) {
  const { sourceX: x, sourceY: y, targetX: u, targetY: v } = props;
  const nodes = useStore((state) => state.nodes);
  return (
    <Wire
      {...props}
      route={cable(x, y, u, v, corridors(obstacles(nodes), x, y, u, v, props.target, props.id))}
    />
  );
}
function Connector(props) {
  const { sourceX: x, sourceY: y, targetX: u, targetY: v } = props;
  if (u - x > 440) return <LongWire {...props} />;
  return <Wire {...props} route={cable(x, y, u, v)} />;
}
const edgeTypes = { connector: memo(Connector) };
const multiple = ['Shift', 'Control', 'Meta'];
// Keep marker and style identities stable even when a node's coordinates change.
const strokes = Object.fromEntries(
  ['#ef6329', '#9460db', '#4775e8'].map((stroke) => [
    stroke,
    {
      style: { stroke, strokeWidth: stroke === '#ef6329' ? 3 : 2 },
      markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
    },
  ]),
);
function PeerLayer({ stream, sheetId }) {
  const peers = useSyncExternalStore(stream.subscribe, stream.read);
  const remote = peers.filter((p) => p.sheet === sheetId && p.view === 'graph');
  return (
    <ViewportPortal>
      {remote.map(
        (p) =>
          p.point && (
            <React.Fragment key={p.client}>
              {p.wire && (
                <svg className="remoteWire">
                  <line
                    x1={p.wire.x}
                    y1={p.wire.y}
                    x2={p.point.x}
                    y2={p.point.y}
                    stroke={color(p)}
                    strokeWidth={2}
                  />
                </svg>
              )}
              <div className="peer-cursor" style={{ left: p.point.x, top: p.point.y, color: color(p) }}>
                <MousePointer2 fill={color(p)} />
                <b style={{ background: color(p) }}>{String(p.name)}</b>
              </div>
            </React.Fragment>
          ),
      )}
    </ViewportPortal>
  );
}
function useCards(sheet, docs, template, peers, job, stream, flow) {
  const models = useMemo(
    () => cardsFor(sheet, docs, template, peers, job?.nodes, job?.effects),
    [sheet, docs, template, peers, job?.nodes, job?.effects],
  );
  const last = useRef(models);
  const remote = useRef(new Map());
  useLayoutEffect(() => {
    if (last.current === models) return;
    last.current = models;
    flow.setNodes((old) => syncCards(old, models, remote.current));
  }, [models, flow]);
  useEffect(() => {
    function preview() {
      const moved = new Map();
      for (const p of stream.read()) {
        if (p.sheet === sheet.id && p.view === 'graph' && p.drag?.position)
          moved.set(p.drag.id, p.drag.position);
      }
      const prev = remote.current;
      if (moved.size === prev.size && [...moved].every(([id, pos]) => sameFields(prev.get(id), pos)))
        return;
      remote.current = moved;
      const reset = new Map();
      for (const m of last.current) if (prev.has(m.id) && !moved.has(m.id)) reset.set(m.id, m.position);
      flow.setNodes((nodes) =>
        nodes.map((n) => {
          const position = moved.get(n.id) || reset.get(n.id);
          return !position || n.dragging || sameFields(position, n.position) ? n : { ...n, position };
        }),
      );
    }
    preview();
    return stream.subscribe(preview);
  }, [flow, stream, sheet.id]);
  return models;
}

// React Flow fits node bounds only. Reserve the toolbar plus the 16px wire detour above a card.
const fitOptions = { padding: { x: 0.15, top: '88px', bottom: 0.15 }, maxZoom: 1 };

function Board(props) {
  const {
    sheet,
    docs,
    template,
    update,
    peers,
    presence,
    editEdge,
    project,
    job,
    stream,
    flush,
    locked,
  } = props;
  const flow = useReactFlow();
  const nodes = useCards(sheet, docs, template, peers, job, stream, flow);
  const selection = useRef([]);
  const [edge, setEdge] = useState(null);
  const [picker, chooseDocs] = useState(null);
  const [choice, choose] = useState(null);
  useEffect(() => {
    choose(null);
    if (locked) chooseDocs(null);
  }, [sheet.template, sheet.mode, locked]);
  const host = useRef();
  const viewKey = 'view:' + project + ':' + sheet.id;
  const saved = useMemo(() => JSON.parse(localStorage.getItem(viewKey) || 'null'), [viewKey]);
  function tallOutput() {
    return flow.getNode('output')?.measured?.height > 2 * host.current.clientHeight;
  }
  function initialView(instance) {
    if (saved) return;
    if (!sheet.nodes.length) {
      const { width, height } = host.current.getBoundingClientRect();
      const zoom = Math.min(1, width / 1060);
      instance.setViewport({
        x: width - (sheet.x + 350) * zoom,
        y:
          (sheet.mode === 'template' ? Math.min(108, height / 4) : height / 2 - 120 * zoom) -
          sheet.y * zoom,
        zoom,
      });
    } else {
      requestAnimationFrame(() =>
        requestAnimationFrame(async () => {
          if (!host.current) return;
          await instance.fitView(fitOptions);
          if (!host.current) return;
          // A tall template can put every source outside the viewport even
          // at minimum zoom. Start at its first card only on a fresh view.
          const { x, y, zoom } = instance.getViewport();
          if (zoom > 0.121) return;
          const { width, height } = host.current.getBoundingClientRect();
          const visible = sheet.nodes.some((n) => {
            const cx = x + (n.x + 130) * zoom,
              cy = y + (n.y + 36) * zoom;
            return cx > 0 && cx < width && cy > 0 && cy < height;
          });
          if (!visible) {
            const first = sheet.nodes[0];
            const scale = Math.min(1, width / 940, height / 700);
            instance.setViewport({ x: 48 - first.x * scale, y: 90 - first.y * scale, zoom: scale });
          }
        }),
      );
    }
  }
  useEffect(() => {
    // Fitting hundreds of headings would center the view far below the new block.
    const fit = (event) =>
      requestAnimationFrame(() => {
        if (!host.current) return;
        const source = flow.getNode(event.detail);
        if (!source || !tallOutput()) return flow.fitView(fitOptions);
        const { width, height } = host.current.getBoundingClientRect();
        const zoom = Math.min(1, width / 1060, height / 620);
        flow.setViewport({
          x: 38 - source.position.x * zoom,
          y: 112 - source.position.y * zoom,
          zoom,
        });
      });
    window.addEventListener('fit-local', fit);
    return () => window.removeEventListener('fit-local', fit);
  }, []);

  function remove(keys, edges) {
    const dead = new Set(keys.filter((k) => k !== 'output'));
    if (!dead.size && !edges.length) return;
    update((s) => {
      s.nodes = s.nodes.filter((n) => !dead.has(n.id));
      s.edges = s.edges.filter(
        (e) => !edges.includes(e.id) && !dead.has(e.source) && !dead.has(e.target),
      );
    });
    selection.current = [];
    setEdge(null);
    presence({ selected: null });
  }
  function addEdge(source, target, section) {
    if (locked) return notify(targetHint);
    if (target === 'output' && sheet.mode === 'template') {
      if (section == null) return choose({ source });
      if (!template.blocks[section]) return notify('Раздел не найден');
    }
    const key = id();
    const existing = connect({ ...sheet, edges: [...sheet.edges] }, source, target, section, key);
    if (existing !== key) return editEdge(existing);
    update((s) => connect(s, source, target, section, key));
  }
  function add(n) {
    if (locked) return notify(targetHint);
    update((s) => {
      if (!s.nodes.some((v) => v.id === n.id)) s.nodes.push(structuredClone(n));
    });
  }
  function attach(target, additions) {
    if (locked) return notify(targetHint);
    update(attachSources(target, additions));
    // React Flow measures newly inserted sources on the next layout pass.
    // Fit a small graph as a whole, but keep a large one near this transform.
    requestAnimationFrame(() =>
      requestAnimationFrame(async () => {
        if (!host.current) return;
        const focus =
          sheet.nodes.length > 25 || tallOutput() ? [{ id: target }, ...additions] : undefined;
        await flow.fitView({ ...fitOptions, nodes: focus });
        if (host.current) localStorage.setItem(viewKey, JSON.stringify(flow.getViewport()));
      }),
    );
  }
  function dropSource(ev) {
    ev.preventDefault();
    if (ev.dataTransfer.files.length && ev.target.closest('.output'))
      return props.onTarget([...ev.dataTransfer.files]);
    const payload = ev.dataTransfer.getData('application/x-docproc');
    if (!payload) return;
    if (locked) return notify(targetHint);
    try {
      const { doc, index, whole } = JSON.parse(payload);
      const file = docs.find((d) => d.id === doc);
      if (!file?.blocks.length || (!whole && (!Number.isInteger(index) || !file.blocks[index])))
        return notify('Источник недоступен');
      const p = point(ev);
      const n = whole
        ? documentNode(doc, p.x - 90, p.y - 25)
        : blockNode(doc, index, p.x - 90, p.y - 25);
      if (sheet.mode === 'template' && ev.target.closest('.output')) {
        const section = Number(ev.target.closest('[data-section]')?.dataset.section);
        if (!template.blocks[section]) return notify('Перетащите блок в конкретный раздел');
        const existing = matchingOutput(sheet, [n], section);
        if (existing) return editEdge(existing.id);
        return update(attachSources('output', [n], section, p.y - 90));
      }
      const target = ev.target.closest('.transform')?.closest('.react-flow__node')?.dataset.id;
      if (!target) return add(n);
      const existing = sheet.edges.find((e) => {
        const src = byId.get(e.source);
        return (
          e.target === target &&
          src?.kind === n.kind &&
          src.doc === doc &&
          (whole || src.block === index)
        );
      });
      if (existing) return notify('Этот источник уже подключён');
      attach(target, [n]);
    } catch (error) {
      notify(error);
    }
  }
  const byId = useMemo(() => new Map(sheet.nodes.map((n) => [n.id, n])), [sheet.nodes]);
  const lastEdges = useRef([]);
  const edges = useMemo(
    () =>
      shareEdges(
        lastEdges.current,
        sheet.edges.map((e) => {
          const src = byId.get(e.source),
            flags = [
              (e.tables ?? src.tables) === false ? '−табл.' : '',
              (e.figures ?? src.figures) === false ? '−рис.' : '',
            ].filter(Boolean);
          const stroke = edge === e.id ? '#ef6329' : src.kind === 'transform' ? '#9460db' : '#4775e8';
          return {
            id: e.id,
            type: 'connector',
            source: e.source,
            target: e.target,
            ariaLabel: 'Связь · ' + (rules[e.rule] || 'Прямой перенос'),
            selected: edge === e.id,
            animated: job?.state === 'running' && job.node === e.source,
            targetHandle: inputPort(e.id),
            label: [e.rule !== 'direct' ? rules[e.rule] : '', ...flags].filter(Boolean).join(' '),
            ...strokes[stroke],
            interactionWidth: 18,
          };
        }),
      ),
    [byId, sheet.edges, edge, job?.state, job?.node],
  );
  useLayoutEffect(() => {
    lastEdges.current = edges;
  }, [edges]);
  function addTransform() {
    const r = host.current.getBoundingClientRect();
    const p = flow.screenToFlowPosition({ x: r.left + r.width * 0.47, y: r.top + r.height * 0.5 });
    const count = sheet.nodes.filter((n) => n.kind === 'transform').length;
    add(transformNode(p.x - 163, p.y - 146 + count * 60));
  }
  function layout() {
    const measures = new Map();
    for (const card of flow.getNodes()) {
      const bounds = flow.getInternalNode(card.id)?.internals.handleBounds;
      const source = bounds?.source?.[0];
      const ports = new Map();
      for (const h of bounds?.target || []) {
        if (h.id?.startsWith('input-')) ports.set(h.id.slice(6), h.y + h.height / 2);
      }
      measures.set(card.id, {
        ...card.measured,
        ports,
        out: source ? source.y + source.height / 2 : undefined,
      });
    }
    update((s) => {
      const positions = arrange(s, docs, measures);
      for (const n of s.nodes) Object.assign(n, positions.get(n.id));
      Object.assign(s, positions.get('output'));
    });
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (host.current) flow.fitView({ ...fitOptions, duration: 230 });
      }),
    );
  }
  useEffect(() => {
    function keydown(e) {
      if (e.target.closest('input,textarea,select,dialog') || document.querySelector('dialog[open]'))
        return;
      if (e.key === 'Delete' || e.key === 'Backspace') remove(selection.current, edge ? [edge] : []);
      if (e.key === 'Escape') {
        flow.setNodes((nodes) => nodes.map((n) => (n.selected ? { ...n, selected: false } : n)));
        setEdge(null);
        presence({ selected: null, wire: null });
      }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });
  function point(e) {
    return flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
  }
  // Keep the command context independent of transient render props.
  const commands = {
    update: useHandler(update),
    pick: useHandler(props.pick),
    chooseDocs,
    chooseSource: useHandler((section, ev) => choose({ section, y: point(ev).y - 90 })),
    modal: props.modal,
    addEdge: useHandler(addEdge),
    remove: useHandler(remove),
    editEdge: useHandler(editEdge),
    presence: useHandler(presence),
  };
  const handlers = useRef(commands);
  const onSelectionChange = useHandler(({ nodes }) => {
    selection.current = nodes.map((n) => n.id);
    if (nodes.length) setEdge(null);
    presence({ selected: nodes[0]?.id || null });
  });
  const dragSeq = useRef(0);
  const onDrag = useHandler((_, n) => {
    dragSeq.current++;
    presence({ drag: { id: n.id, position: n.position } });
  });
  const onChanges = useHandler((changes) => {
    // React Flow applies intermediate positions and dimensions internally.
    // Only the terminal change of a gesture (or keyboard move) is durable.
    const moves = changes.filter((c) => c.type === 'position' && !c.dragging && c.position);
    if (!moves.length) return;
    const positions = new Map(moves.map((m) => [m.id, m.position]));
    update((s) => {
      for (const n of s.nodes) {
        const p = positions.get(n.id);
        if (p) {
          n.x = p.x;
          n.y = p.y;
        }
      }
      const out = positions.get('output');
      if (out) {
        s.x = out.x;
        s.y = out.y;
      }
    });
    const seq = dragSeq.current;
    flush()
      .catch(notify)
      .finally(() => {
        if (seq === dragSeq.current) presence({ drag: null });
      });
  });
  return (
    <Context.Provider value={handlers.current}>
      {choice &&
        template &&
        !locked &&
        (choice.source != null ? byId.has(choice.source) : template.blocks[choice.section]) && (
          <ConnectionPicker
            choice={choice}
            editEdge={editEdge}
            sheet={sheet}
            template={template}
            docs={docs}
            close={() => choose(null)}
            addBlock={(doc, index) =>
              update(attachSources('output', [blockNode(doc, index)], choice.section, choice.y))
            }
            submit={(source, section) => addEdge(source, 'output', section)}
          />
        )}
      {picker && byId.has(picker) && (
        <DocumentPicker
          docs={docs}
          sheet={sheet}
          target={picker}
          onFiles={props.onFiles}
          close={() => chooseDocs(null)}
          submit={(files) => {
            attach(
              picker,
              files.map((d) => documentNode(d.id)),
            );
            chooseDocs(null);
          }}
        />
      )}
      <div
        ref={host}
        className="graph"
        onPointerMove={(e) => presence({ point: point(e) })}
        onPointerLeave={() => presence({ point: null })}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDrop={dropSource}
      >
        <div className="floatbar">
          <button onClick={addTransform} disabled={locked} title={locked ? targetHint : undefined}>
            <Plus />
            <Sparkles />
            Преобразование
          </button>
          <i />
          <button onClick={layout}>
            <Scan />
            Выровнять
          </button>
        </div>
        <ReactFlow
          defaultNodes={nodes}
          onlyRenderVisibleElements={sheet.nodes.length > 80}
          multiSelectionKeyCode={multiple}
          onNodesChange={onChanges}
          onSelectionChange={onSelectionChange}
          edges={edges}
          edgeTypes={edgeTypes}
          nodeTypes={types}
          minZoom={0.12}
          maxZoom={2.5}
          defaultViewport={saved || undefined}
          onInit={initialView}
          onMoveEnd={(_, v) => localStorage.setItem(viewKey, JSON.stringify(v))}
          ariaLabelConfig={{
            'controls.zoomIn.ariaLabel': 'Увеличить',
            'controls.zoomOut.ariaLabel': 'Уменьшить',
            'controls.fitView.ariaLabel': 'Показать всю схему',
            'controls.ariaLabel': 'Масштаб',
            'handle.ariaLabel': 'Точка соединения',
            'node.a11yDescription.keyboardDisabled':
              'Выберите узел клавишей Enter или пробелом. Стрелки перемещают узел, Esc снимает выделение.',
            'node.a11yDescription.ariaLiveMessage': ({ x, y }) =>
              'Узел перемещён. Координаты — ' + x + ', ' + y,
            'node.a11yDescription.default':
              'Enter выбирает узел, Delete удаляет, Esc снимает выделение.',
            'edge.a11yDescription.default': 'Двойной щелчок открывает правило связи.',
          }}
          deleteKeyCode={null}
          onPaneClick={() => setEdge(null)}
          onNodeDrag={onDrag}
          onConnectStart={(e) => {
            presence({ wire: point(e) });
          }}
          onConnectEnd={() => presence({ wire: null })}
          onConnect={(v) => {
            try {
              let section = null;
              if (v.target === 'output' && sheet.mode === 'template') {
                if (v.targetHandle?.startsWith('section-')) section = Number(v.targetHandle.slice(8));
                else if (v.targetHandle?.startsWith('input-'))
                  section = sheet.edges.find((e) => inputPort(e.id) === v.targetHandle)?.section ?? null;
              }
              addEdge(v.source, v.target, section);
            } catch (e) {
              notify(e);
            }
          }}
          onEdgeClick={(_, v) => setEdge(v.id)}
          onEdgeDoubleClick={(_, v) => editEdge(v.id)}
        >
          <Background gap={20} size={1.2} color="#c6cedd" />
          <Controls showInteractive={false} fitViewOptions={fitOptions} />
          <PeerLayer stream={stream} sheetId={sheet.id} />
        </ReactFlow>
      </div>
    </Context.Provider>
  );
}
export function Graph(props) {
  return (
    <ReactFlowProvider key={props.sheet.id}>
      <Board {...props} />
    </ReactFlowProvider>
  );
}
