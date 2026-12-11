import React, {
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
  X,
  Scan,
  ChevronRight,
  Link2,
  AlertCircle,
} from 'lucide-react';
import {
  node,
  block,
  heading,
  ordered,
  connect,
  incoming,
  id,
  mergeText,
  rules,
  transformNode,
  blockNode,
} from './model';
import { Flags, Rule } from './dialogs';
import { notify } from './live';

const Context = createContext(null);
const colors = ['#008671', '#db5b24', '#ae40c8', '#4261e1', '#bb4079'];
export const color = (p) => colors[(p.client?.charCodeAt(0) || 0) % colors.length];
function title(s, k, docs) {
  const n = node(s, k);
  if (!n) return 'Вход недоступен';
  return n.kind === 'block' ? heading(block(n, docs)) : rules[n.rule];
}
function Socket({ out = false, sid }) {
  return (
    <Handle
      type={out ? 'source' : 'target'}
      id={sid}
      position={out ? Position.Right : Position.Left}
      title={out ? 'Выход' : 'Вход'}
    />
  );
}
function Card({ id: key, data, selected }) {
  const { sheet, update, docs, template, pick, modal, addEdge, remove, editEdge, peers, presence, job } =
    useContext(Context);
  const n = data.n;
  const source = n?.kind === 'block',
    output = key === 'output',
    templ = sheet.mode === 'template';
  const inputs = output ? ordered(sheet, docs) : incoming(sheet, key);
  const meta = source && block(n, docs);
  const owner = peers.find((p) => p.selected === key || p.editing === key);
  const updateInternals = useUpdateNodeInternals();
  const card = useRef();
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => updateInternals(key));
    observer.observe(card.current);
    updateInternals(key);
    return () => observer.disconnect();
  }, [key, updateInternals, templ, inputs.length, template?.id]);
  function patch(p) {
    update((s) => {
      const t = node(s, key);
      if (!t) return;
      Object.assign(t, p.ytext ? mergeText(t, p) : p);
    });
  }
  function unlink(e) {
    update((s) => (s.edges = s.edges.filter((v) => v.id !== e.id)));
  }
  function row(e, i) {
    return (
      <div key={e.id} className="inrow nodrag">
        <span className="index">{i + 1}</span>
        <button
          className="clip grow"
          title={title(sheet, e.source, docs) + ' · Настроить связь'}
          onClick={() => editEdge(e.id)}
        >
          {title(sheet, e.source, docs)}
        </button>
        {e.rule !== 'direct' && <Sparkles size={13} title={rules[e.rule]} />}
        <button title="Отключить" onClick={() => unlink(e)}>
          <X />
        </button>
      </div>
    );
  }
  return (
    <div
      ref={card}
      className={
        'card ' + (output ? 'output' : source ? 'docnode' : 'transform') + (selected ? ' chosen' : '')
      }
      style={owner ? { outline: '2px solid ' + color(owner) } : {}}
    >
      {owner && (
        <span className="peer-tag" style={{ background: color(owner) }}>
          {owner.name}
          {owner.editing === key ? ' · вводит текст' : ''}
        </span>
      )}
      <div className="cardtop">
        <GripVertical />
        <span className="badgeIcon">{output ? <FileOutput /> : source ? <Boxes /> : <Sparkles />}</span>
        <strong className="grow clip">
          {output ? 'Output' : source ? 'Исходный блок' : 'Преобразование'}
        </strong>
        {job?.nodes?.[key] && (
          <small className={'phase ' + job.nodes[key]}>
            {
              { queued: 'Ожидание', running: 'В работе', error: 'Ошибка', done: 'Готово' }[
                job.nodes[key]
              ]
            }
          </small>
        )}
        {output ? (
          <span className="index">{inputs.length}</span>
        ) : (
          <button className="nodrag" title="Удалить ноду" onClick={() => remove([key], [])}>
            <Trash2 />
          </button>
        )}
      </div>
      {!source && <Socket />}
      {source && (
        <>
          <div className="sub clip">
            <FileText />
            {docs.find((d) => d.id === n.doc)?.name}
          </div>
          <button className="blocktitle nodrag" onClick={() => modal({ preview: meta })}>
            {heading(meta) || 'Нет документа'}
          </button>
          {meta?.empty && <small>Пустой блок</small>}
          <Flags value={n} meta={meta} patch={patch} />
        </>
      )}
      {!source && !output && (
        <>
          {!inputs.length && (
            <p className="muted">
              <AlertCircle /> Подключите вход
            </p>
          )}
          {inputs.map(row)}
          <Rule value={n} patch={patch} focus={(on) => presence({ editing: on ? key : null })} />
        </>
      )}
      {!output && (
        <>
          <Socket out />
          <button
            className="addout nodrag"
            title="Подключить к Output"
            onClick={() => addEdge(key, 'output', null)}
          >
            <Plus />В Output
            <ChevronRight />
          </button>
        </>
      )}
      {output && (
        <>
          <select
            aria-label="Способ сборки"
            className="nodrag"
            value={sheet.mode}
            onChange={(e) => {
              const mode = e.target.value;
              update((s) => (s.mode = mode));
            }}
          >
            <option value="new">Новый документ</option>
            <option value="template">Заполнить DOCX</option>
          </select>
          {templ && (
            <button className="outline clip wide nodrag" onClick={pick}>
              <Replace />
              {template?.name || 'Загрузить итоговый DOCX'}
            </button>
          )}
          {templ &&
            template?.blocks.map((b, i) => {
              const items = inputs.filter((e) => e.section === i);
              return (
                <div className="section" key={i}>
                  <div className="row">
                    <Socket sid={'section-' + i} />
                    <b className="grow clip" title={heading(b)}>
                      {heading(b)}
                    </b>
                    {items.length > 1 && <span className="index">{items.length}</span>}
                  </div>
                  {items.map((e) => row(e, inputs.indexOf(e)))}
                </div>
              );
            })}
          {templ && inputs.some((e) => e.section == null) && (
            <p className="warn">Нажмите на вход и выберите раздел</p>
          )}
          {inputs.map((e, i) => (!templ || e.section == null) && row(e, i))}
          {!inputs.length && (
            <div className="emptyoutput">
              <Link2 />
              Подключите блок или результат преобразования
            </div>
          )}
          <small>{templ ? 'Порядок разделов итогового DOCX' : 'По порядку подключения'}</small>
        </>
      )}
    </div>
  );
}
const types = { card: Card };
function Board(props) {
  const { sheet, docs, template, update, peers, presence, editEdge, project, job } = props;
  const flow = useReactFlow();
  const [drag, setDrag] = useState({}),
    [selection, select] = useState([]),
    [edge, setEdge] = useState(null);
  const host = useRef(),
    start = useRef();
  const viewKey = 'view:' + project + ':' + sheet.id;
  const saved = useMemo(() => JSON.parse(localStorage.getItem(viewKey) || 'null'), [viewKey]);
  function initialView(instance) {
    if (saved) return;
    if (!sheet.nodes.length) {
      const { width, height } = host.current.getBoundingClientRect();
      const zoom = Math.min(1, width / 1060);
      instance.setViewport({
        x: width - (sheet.x + 350) * zoom,
        y: height / 2 - (sheet.y + 120) * zoom,
        zoom,
      });
    } else {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => instance.fitView({ padding: 0.15, maxZoom: 1 })),
      );
    }
  }
  useEffect(() => {
    const fit = () => requestAnimationFrame(() => flow.fitView({ padding: 0.15, maxZoom: 1 }));
    window.addEventListener('fit-local', fit);
    return () => window.removeEventListener('fit-local', fit);
  }, []);
  const remote = peers.filter((p) => p.sheet === sheet.id && p.view === 'graph');
  function remove(keys, edges) {
    const dead = keys.filter((k) => k !== 'output');
    if (!dead.length && !edges.length) return;
    update((s) => {
      s.nodes = s.nodes.filter((n) => !dead.includes(n.id));
      s.edges = s.edges.filter(
        (e) => !edges.includes(e.id) && !dead.includes(e.source) && !dead.includes(e.target),
      );
    });
    select([]);
    setEdge(null);
    presence({ selected: null });
  }
  function addEdge(source, target, section) {
    if (target === 'output' && section != null) {
      const match = sheet.edges.find(
        (e) => e.target === target && e.section === section && e.source === source,
      );
      if (match) return editEdge(match.id);
    }
    const key = id();
    const existing = connect(structuredClone(sheet), source, target, section, key);
    if (existing !== key) return editEdge(existing);
    update((s) => connect(s, source, target, section, key));
  }
  function add(n) {
    update((s) => {
      if (!s.nodes.some((v) => v.id === n.id)) s.nodes.push(structuredClone(n));
    });
  }
  const nodes = useMemo(
    () =>
      [...sheet.nodes, { id: 'output', x: sheet.x, y: sheet.y }].map((n) => {
        const pos = drag[n.id] ||
          remote.find((p) => p.drag?.id === n.id)?.drag?.position || { x: n.x, y: n.y };
        return {
          id: n.id,
          type: 'card',
          data: { n },
          selected: selection.includes(n.id),
          position: pos,
        };
      }),
    [sheet, drag, peers, selection],
  );
  const edges = useMemo(
    () =>
      sheet.edges.map((e) => {
        const src = node(sheet, e.source),
          flags = [
            (e.tables ?? src.tables) === false ? '−табл.' : '',
            (e.figures ?? src.figures) === false ? '−рис.' : '',
          ].filter(Boolean);
        const stroke = edge === e.id ? '#ef6329' : src.kind === 'transform' ? '#9460db' : '#4775e8';
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          selected: edge === e.id,
          animated: job?.state === 'running' && job.node === e.source,
          targetHandle:
            sheet.mode === 'template' && template && e.section != null
              ? 'section-' + e.section
              : undefined,
          label: [e.rule !== 'direct' ? rules[e.rule] : '', ...flags].filter(Boolean).join(' '),
          style: { stroke, strokeWidth: edge === e.id ? 3 : 2 },
          markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
          interactionWidth: 18,
        };
      }),
    [sheet, edge, job, template],
  );
  function addTransform() {
    const r = host.current.getBoundingClientRect();
    const p = flow.screenToFlowPosition({ x: r.left + r.width * 0.47, y: r.top + r.height * 0.5 });
    const count = sheet.nodes.filter((n) => n.kind === 'transform').length;
    add(transformNode(p.x - 112, p.y - 130 + count * 60));
  }
  function layout() {
    update((s) => {
      let level = 0,
        remaining = new Set(s.nodes.map((n) => n.id));
      while (remaining.size) {
        const current = s.nodes.filter(
          (n) => remaining.has(n.id) && incoming(s, n.id).every((e) => !remaining.has(e.source)),
        );
        if (!current.length) break;
        let y = 40;
        for (const n of current) {
          n.x = level * 355 + 40;
          n.y = y;
          y += n.kind === 'block' ? 235 : 305 + incoming(s, n.id).length * 34;
          remaining.delete(n.id);
        }
        level++;
      }
      s.x = level * 355 + 60;
      s.y = 60;
    });
    setTimeout(() => flow.fitView({ padding: 0.15, maxZoom: 1 }), 100);
  }
  useEffect(() => {
    function keydown(e) {
      if (e.target.closest('input,textarea,select,dialog') || document.querySelector('dialog[open]'))
        return;
      if (e.key === 'Delete' || e.key === 'Backspace') remove(selection, edge ? [edge] : []);
      if (e.key === 'Escape') {
        select([]);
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
  function selectNode(keys) {
    select(keys);
    setEdge(null);
    presence({ selected: keys[0] || null });
  }
  return (
    <Context.Provider value={{ ...props, peers: remote, addEdge, remove }}>
      <div
        ref={host}
        className="graph"
        onPointerMove={(e) => presence({ point: point(e) })}
        onPointerLeave={() => presence({ point: null })}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDrop={(e) => {
          e.preventDefault();
          const payload = e.dataTransfer.getData('application/x-docproc');
          if (!payload) return;
          const { doc, index } = JSON.parse(payload),
            p = point(e);
          add(blockNode(doc, index, p.x - 90, p.y - 25));
        }}
      >
        <div className="floatbar">
          <button onClick={addTransform}>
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
          nodes={nodes}
          edges={edges}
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
            'node.a11yDescription.default':
              'Enter выбирает ноду, Delete удаляет, Esc снимает выделение.',
            'edge.a11yDescription.default': 'Двойной щелчок открывает правило связи.',
          }}
          deleteKeyCode={null}
          onNodeClick={(e, n) => selectNode(e.shiftKey ? [...new Set([...selection, n.id])] : [n.id])}
          onPaneClick={() => selectNode([])}
          onNodeDragStart={(_, n) => {
            if (!selection.includes(n.id)) selectNode([n.id]);
          }}
          onNodeDrag={(_, n, list) => {
            setDrag(Object.fromEntries(list.map((v) => [v.id, v.position])));
            presence({ drag: { id: n.id, position: n.position } });
          }}
          onNodeDragStop={(_, n, list) => {
            const positions = list.map((v) => [v.id, v.position]);
            update((s) => {
              for (const [k, v] of positions) {
                const t = k === 'output' ? s : node(s, k);
                if (t) {
                  t.x = v.x;
                  t.y = v.y;
                }
              }
            });
            setDrag({});
            presence({ drag: null });
          }}
          onConnectStart={(e) => {
            start.current = point(e);
            presence({ wire: start.current });
          }}
          onConnectEnd={() => presence({ wire: null })}
          onConnect={(v) => {
            try {
              addEdge(v.source, v.target, v.targetHandle ? Number(v.targetHandle.split('-')[1]) : null);
            } catch (e) {
              notify(e);
            }
          }}
          onEdgeClick={(_, v) => {
            select([]);
            setEdge(v.id);
          }}
          onEdgeDoubleClick={(_, v) => editEdge(v.id)}
        >
          <Background gap={20} size={1.2} color="#c6cedd" />
          <Controls showInteractive={false} />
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
                    <div
                      className="peer-cursor"
                      style={{ left: p.point.x, top: p.point.y, color: color(p) }}
                    >
                      <MousePointer2 fill={color(p)} />
                      <b style={{ background: color(p) }}>{String(p.name)}</b>
                    </div>
                  </React.Fragment>
                ),
            )}
          </ViewportPortal>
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
