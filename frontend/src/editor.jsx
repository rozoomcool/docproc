import React, { memo, useMemo, useLayoutEffect, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Plus,
  Users,
  ChevronRight,
  LogOut,
  UserPlus,
  Folder,
  Copy,
  ArrowUpRight,
  Boxes,
  Download,
  FileUp,
  History,
  Workflow,
  PanelLeft,
  FileOutput,
  Play,
  BookOpen,
  Upload,
  X,
  Search,
  Eye,
  Menu,
  FileText,
  GitCompareArrows,
  Check,
  Trash2,
  Pencil,
} from 'lucide-react';
import {
  api,
  aiSettingsForRequest,
  boot,
  sign,
  config,
  logout,
  notify,
  upload,
  save,
  download,
  useProject,
} from './live';
import { deepseek, normalizeAI } from './ai';
import { Dialog, EdgeEditor, Settings, Jobs, busy, useActionDialog } from './dialogs';
import { useHandler } from './hooks';
import { shareJobs } from './canvas';
import { Graph, color } from './graph';
import { Mapping, Drop, FileRow, Details } from './map';
import {
  id,
  fresh,
  blockNode,
  heading,
  serialize,
  restore,
  replaceTarget,
  connect,
  incoming,
  preserveOrder,
  checkOutputs,
  needsTarget,
  targetHint,
} from './model';
import '@xyflow/react/dist/style.css';
import './style.css';

const brand = (
  <div className="brand">
    <img src="/logo.svg" alt="" width="31" />
    Связка
  </div>
);
const linkCode = () => (location.hash.startsWith('#join=') ? location.hash.slice(6) : '');
function Notice() {
  const [msg, set] = useState('');
  useEffect(() => {
    let timer;
    function show(e) {
      set(e.detail);
      clearTimeout(timer);
      timer = setTimeout(() => set(''), 6500);
    }
    window.addEventListener('notice', show);
    return () => window.removeEventListener('notice', show);
  }, []);
  useEffect(() => {
    if (!msg) return;
    const d = document.querySelector('dialog[open]');
    if (d) {
      const t = document.createElement('div');
      t.className = 'toast';
      t.textContent = msg;
      d.appendChild(t);
      return () => t.remove();
    }
  }, [msg]);
  return (
    msg && (
      <div className="toast" role="status" onClick={() => set('')}>
        {msg}
      </div>
    )
  );
}
function Login({ done }) {
  const [wait, set] = useState(false);
  const [error, setError] = useState('');
  return (
    <main className="login">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (wait) return;
          set(true);
          setError('');
          try {
            await sign(Object.fromEntries(new FormData(e.target)));
            await done();
          } catch (err) {
            setError(err.message);
          } finally {
            set(false);
          }
        }}
      >
        {brand}
        <h1>Вход в рабочую область</h1>
        <p>Введите почту и пароль, которые вам выдал организатор.</p>
        <label>
          Почта
          <input type="email" name="email" autoComplete="username" required />
        </label>
        <label>
          Пароль
          <input
            name="password"
            type="password"
            minLength={8}
            required
            autoComplete="current-password"
          />
        </label>
        {error && (
          <p className="warn" role="alert">
            {error}
          </p>
        )}
        <button className="primary" disabled={wait}>
          {wait ? 'Вход…' : 'Войти'}
        </button>
      </form>
    </main>
  );
}

async function demo(team) {
  const { id: pid } = await api('projects', { name: 'Демонстрация', team });
  const docs = [];
  for (const name of ['Техническое задание', 'Регламент', 'Руководство']) {
    const resp = await fetch('/samples/' + name + '.docx');
    docs.push(await upload(new File([await resp.blob()], name + '.docx'), pid));
  }
  const s = fresh('Условия запуска');
  s.template = docs[2].id;
  s.x = 525;
  s.y = 157;
  for (const [doc, idx, section] of [
    [0, 0, 0],
    [0, 1, 1],
    [1, 1, 2],
  ]) {
    const n = blockNode(docs[doc].id, idx, 40, 30 + s.nodes.length * 220);
    if (!s.nodes.some((v) => v.id === n.id)) s.nodes.push(structuredClone(n));
    connect(s, n.id, 'output', section);
  }
  await save(pid, { rev: 0, docs: docs.slice(0, 2).map((d) => d.id), sheets: [s] });
  return pid;
}
function InviteDialog({ invite, close }) {
  const input = useRef(null);
  const [manual, setManual] = useState(false);

  function selectLink() {
    const field = input.current;
    field.focus();
    field.select();
  }

  function success() {
    if (!input.current) return;
    close();
    notify('Ссылка скопирована');
  }

  function copySelection() {
    if (!input.current) return;
    selectLink();
    try {
      if (document.execCommand?.('copy')) return success();
    } catch {
      // The selected link remains available even if the browser blocks copying.
    }
    setManual(true);
  }

  async function copy() {
    // On LAN HTTP keep the copy command in the original click, without any Clipboard API access.
    if (!window.isSecureContext) return copySelection();
    try {
      const clipboard = navigator.clipboard;
      if (typeof clipboard?.writeText === 'function') {
        await clipboard.writeText(invite);
        return success();
      }
    } catch {
      // A browser may expose the API but deny clipboard access.
    }
    copySelection();
  }

  return (
    <Dialog title="Приглашение в команду" close={close}>
      <p>Ссылка действует 24 часа для одного участника. Передайте ее коллеге.</p>
      <label>
        Ссылка-приглашение
        <input
          ref={input}
          readOnly
          onFocus={(e) => e.target.select()}
          onClick={selectLink}
          value={invite}
        />
      </label>
      {manual && (
        <p role="alert" className="warn">
          Скопируйте ссылку вручную с помощью Ctrl+C или ⌘C. На телефоне выберите «Скопировать».
        </p>
      )}
      <div className="row inviteActions">
        <button className="outline" onClick={selectLink}>
          Выделить ссылку
        </button>
        <button className="primary" onClick={copy}>
          <Copy />
          Скопировать ссылку
        </button>
      </div>
    </Dialog>
  );
}
function Home({ user, open, reload, team, choose }) {
  const [ask, actionDialog] = useActionDialog();
  const [invite, set] = useState(''),
    [loading, wait] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) reload();
    }, 7000);
    return () => clearInterval(timer);
  }, [team]);
  const current = user.teams.find((t) => t.id === team) || user.teams[0];
  const projects = user.projects.filter((p) => p.team === current.id);
  function createTeam() {
    ask({
      title: 'Создать команду',
      label: 'Название команды',
      onSubmit: async (name) => {
        const { id } = await api('teams', { name });
        await reload();
        choose(id);
      },
    });
  }
  function createProject() {
    ask({
      title: 'Новый проект',
      label: 'Название проекта',
      onSubmit: async (name) => {
        const { id } = await api('projects', { team: current.id, name });
        await reload();
        open(id);
      },
    });
  }
  async function example() {
    wait(true);
    try {
      const id = await demo(current.id);
      await reload();
      open(id);
    } finally {
      wait(false);
    }
  }
  async function join(code) {
    const { id } = await api('join', { code: code.split('#join=').at(-1).trim() });
    history.replaceState(null, '', '/');
    await reload();
    choose(id);
  }
  return (
    <div className="home">
      <aside>
        {brand}
        <div className="caption">Команды</div>
        {user.teams.map((t) => (
          <button
            key={t.id}
            className={t.id === current.id ? 'active' : ''}
            onClick={() => choose(t.id)}
          >
            <span className="avatar">{t.name[0]}</span>
            <span className="clip grow">{t.name}</span>
            <small>{t.count}</small>
          </button>
        ))}
        <button onClick={createTeam}>
          <Plus />
          Создать команду
        </button>
        <button
          onClick={() =>
            ask({
              title: 'Вступить в команду',
              label: 'Ссылка или код приглашения',
              maxLength: 2048,
              action: 'Вступить',
              onSubmit: join,
            })
          }
        >
          <UserPlus />
          Вступить в команду
        </button>
        <div className="grow" />
        <div className="account row">
          <span className="avatar">{user.name[0]}</span>
          <div className="grow clip">
            {user.name}
            <small>{config.server ? 'Сервер' : 'Локально'}</small>
          </div>
          {config.server && (
            <button title="Выйти" onClick={logout}>
              <LogOut />
            </button>
          )}
        </div>
      </aside>
      <main>
        <div className="row">
          <span className="crumb">
            <Users />
            {current.name}
          </span>
          <div className="grow" />
          {current.creator === user.id && !current.personal && (
            <button
              className="outline"
              onClick={async () => {
                const { code } = await api('teams/' + current.id + '/invite', {});
                set(location.origin + '/#join=' + code);
              }}
            >
              <UserPlus />
              Пригласить
            </button>
          )}
        </div>
        <div className="row bigtitle">
          <h1 className="grow">
            Проекты <small>{projects.length}</small>
          </h1>
          <button disabled={loading} onClick={example}>
            <BookOpen />
            {loading ? 'Загрузка…' : 'Открыть пример'}
          </button>
          <button className="primary" onClick={createProject}>
            <Plus />
            Новый проект
          </button>
        </div>
        {!projects.length && (
          <div className="welcome">
            <div>
              <small>ПЕРВЫЕ ШАГИ</small>
              <h2>Соберите документ из разделов DOCX</h2>
              <p>
                Загрузите исходники в проект, перетащите блоки на холст и добавьте их в итоговый
                документ.
              </p>
              <button className="outline" onClick={createProject}>
                Создать первый проект <ArrowUpRight />
              </button>
            </div>
            <div className="sketch" aria-hidden="true">
              <svg viewBox="0 0 300 180">
                <path
                  d="M75 48 C175 48 110 90 218 90 M75 132 C175 132 110 90 218 90"
                  fill="none"
                  stroke="#698af9"
                  strokeWidth="2"
                />
              </svg>
              <span>
                <Boxes />
              </span>
              <span>
                <FileText />
              </span>
              <span>
                <FileOutput />
              </span>
            </div>
          </div>
        )}
        <div className="projects">
          {projects.map((p) => (
            <button className="project" key={p.id} onClick={() => open(p.id)}>
              <div className="row">
                <Folder />
                <div className="grow" />
                <ArrowUpRight />
              </div>
              <b className="clip">{p.name}</b>
              <small>{current.name}</small>
            </button>
          ))}
        </div>
      </main>
      {actionDialog}
      {invite && <InviteDialog invite={invite} close={() => set('')} />}
      {linkCode() && (
        <Dialog
          title="Вас пригласили в команду"
          close={() => {
            history.replaceState(null, '', '/');
            reload();
          }}
        >
          <button className="primary" onClick={() => join(linkCode())}>
            Принять приглашение
          </button>
        </Dialog>
      )}
    </div>
  );
}
// Keep the document index searchable while mounting only rows near the viewport.
const rowPitch = 76;
const BlockList = memo(function BlockList({ d, query, provisional, locked, add, modal }) {
  const root = useRef(null);
  const [windowStart, setStart] = useState(0);
  const [height, setHeight] = useState(900);
  const labels = useMemo(
    () =>
      d?.blocks.map((b) => {
        const title = heading(b);
        return { title, search: (title + ' ' + b.text).toLowerCase() };
      }) || [],
    [d],
  );
  const matching = useMemo(
    () => labels.flatMap((b, i) => (!query || b.search.includes(query) ? [i] : [])),
    [labels, query],
  );
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height));
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    root.current.scrollTop = 0;
    setStart(0);
  }, [d, query]);
  const start = Math.max(windowStart - 5, 0);
  const end = Math.min(matching.length, windowStart + Math.ceil(height / rowPitch) + 6);
  return (
    <div
      ref={root}
      className="scroll"
      onScroll={(e) => setStart(Math.floor(e.currentTarget.scrollTop / rowPitch))}
    >
      {!d ? (
        <p className="pad">Выберите документ слева, чтобы увидеть его блоки.</p>
      ) : !d.blocks.length ? (
        <p className="pad">Заголовки не найдены</p>
      ) : !matching.length ? (
        <p className="pad">Совпадений нет</p>
      ) : (
        <div style={{ height: matching.length * rowPitch, paddingTop: start * rowPitch }}>
          {matching.slice(start, end).map((i) => (
            <div
              className="blockRow"
              draggable={!provisional && !locked}
              key={i}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'copy';
                e.dataTransfer.setData('application/x-docproc', JSON.stringify({ doc: d.id, index: i }));
              }}
            >
              <button className="clip" disabled={locked} title={labels[i].title} onClick={() => add(i)}>
                {labels[i].title}
              </button>
              <div className="row">
                {provisional ? <small>Проверка…</small> : <Details b={d.blocks[i]} />}
                <div className="grow" />
                <button title="Исходный текст" onClick={() => modal({ preview: d.blocks[i] })}>
                  <Eye />
                </button>
                <button title="На холст" disabled={locked} onClick={() => add(i)}>
                  <Plus />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

function Library({
  docs,
  selected,
  select,
  pickDocs,
  onFiles,
  removeDoc,
  modal,
  update,
  sheet,
  locked,
  loading,
  provisional,
}) {
  const [q, set] = useState('');
  const d = provisional || docs.find((doc) => doc.id === selected);
  const add = useHandler((i) => {
    if (locked) return notify(targetHint);
    if (provisional) return notify('Дождитесь проверки документа');
    if (!sheet) return notify('Сначала создайте или откройте схему');
    const n = blockNode(
      d.id,
      i,
      40,
      40 + sheet.nodes.filter((n) => n.kind !== 'transform').length * 222,
    );
    update((s) => {
      if (!s.nodes.some((v) => v.id === n.id)) s.nodes.push(structuredClone(n));
    });
    window.dispatchEvent(new CustomEvent('fit-local', { detail: n.id }));
  });
  return (
    <>
      <Drop className="column library" onFiles={onFiles}>
        <div className="row pad">
          <h3 className="grow">Документы</h3>
          <span className="index">{docs.length}</span>
        </div>
        <div className="scroll">
          <button className="drop" onClick={pickDocs}>
            <Upload />
            <b>Добавить DOCX</b>
            <span>или перетащите файлы</span>
          </button>
          {loading && <p className="pad">{loading}</p>}
          {docs.map((v, i) => (
            <FileRow
              draggable={!locked}
              key={v.id}
              index={i}
              doc={v}
              active={v === d}
              open={v === d}
              remove={removeDoc}
              toggle={() => select(v === d ? '' : v.id)}
            />
          ))}
        </div>
      </Drop>
      <div className="column blocks">
        <div className="row pad">
          <h3 className="grow">Блоки</h3>
          <span className="index">{d?.blocks.length || 0}</span>
        </div>
        {d && (
          <div className="search">
            <Search />
            <input placeholder="Найти блок" value={q} onChange={(e) => set(e.target.value)} />
          </div>
        )}
        <BlockList
          key={d?.id || ''}
          d={d}
          query={q.trim().toLowerCase()}
          provisional={!!provisional}
          locked={locked}
          add={add}
          modal={modal}
        />
      </div>
    </>
  );
}
function Tabs({ state, sheet, open, closed, setClosed, change, create, ask }) {
  const [menu, show] = useState(false);
  function close(key) {
    const hidden = [...closed, key];
    setClosed(hidden);
    if (sheet?.id === key) open(state.sheets.find((s) => !hidden.includes(s.id))?.id || '');
  }
  return (
    <div className="tabs row">
      <button title="Все схемы" onClick={() => show(!menu)}>
        <Menu />
      </button>
      <div className="tabsScroll">
        {state.sheets
          .filter((s) => !closed.includes(s.id))
          .map((s) => (
            <div key={s.id} className={'row tab ' + (sheet?.id === s.id ? 'current' : '')}>
              <button title={s.name} onClick={() => open(s.id)}>
                <Workflow />
                <span className="clip">{s.name}</span>
              </button>
              <button onClick={() => close(s.id)} title="Закрыть вкладку">
                <X />
              </button>
            </div>
          ))}
        <button title="Создать схему" onClick={() => create()}>
          <Plus />
        </button>
      </div>
      {menu && (
        <>
          <div className="shield" onClick={() => show(false)} />
          <div className="menu">
            <button
              onClick={() => {
                show(false);
                create();
              }}
            >
              <Plus />
              Создать схему
            </button>
            {state.sheets.map((s) => (
              <div key={s.id} className="row">
                <button
                  className="clip grow"
                  onClick={() => {
                    open(s.id);
                    show(false);
                  }}
                >
                  {s.name}
                </button>
                <button
                  title="Переименовать"
                  onClick={() => {
                    show(false);
                    ask({
                      title: 'Переименовать схему',
                      label: 'Название схемы',
                      initial: s.name,
                      action: 'Сохранить',
                      onSubmit: (name) =>
                        change((d) => {
                          const target = d.sheets.find((v) => v.id === s.id);
                          if (!target) throw Error('Схема удалена другим участником');
                          target.name = name;
                        }),
                    });
                  }}
                >
                  <Pencil />
                </button>
                <button
                  title="Дублировать"
                  onClick={() => {
                    create(s);
                    show(false);
                  }}
                >
                  <Copy />
                </button>
                <button
                  title="Удалить схему"
                  onClick={() => {
                    show(false);
                    ask({
                      title: 'Удалить схему?',
                      description: s.name,
                      action: 'Удалить',
                      danger: true,
                      onSubmit: () => {
                        close(s.id);
                        change((d) => (d.sheets = d.sheets.filter((v) => v.id !== s.id)));
                      },
                    });
                  }}
                >
                  <Trash2 />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
function useStored(key, initial) {
  const [value, set] = useState(() => JSON.parse(localStorage.getItem(key) ?? 'null') ?? initial);
  useEffect(() => {
    localStorage.setItem(key, JSON.stringify(value));
  }, [value, key]);
  return [value, set];
}
function Editor({ project, user, back }) {
  const [ask, actionDialog] = useActionDialog();
  const pid = project.id;
  const { state, files, keep, change, flush, load, status, peers, stream, presence, tick } = useProject(
    pid,
    user,
  );
  const [active, setActive] = useStored(pid + 'active', null),
    [closed, setClosed] = useStored(pid + 'closed', []),
    [selected, select] = useStored(pid + 'selected', null);
  const [view, setView] = useStored(pid + 'view', 'graph'),
    [hidden, hide] = useState(false);
  const [dialog, modal] = useState(null),
    [jobs, setJobs] = useState([]),
    [loading, progress] = useState(''),
    [online, tested] = useState(null);
  const storageKey = config.server ? 'service-' + user.id : 'settings';
  const [settings, setSettings] = useState(() => {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(storageKey) || '{}') || {};
    } catch {}
    const server = config.server && !!config.ai_host && saved.provider !== 'personal';
    const freshPersonal = config.server && !server && saved.provider !== 'personal';
    return normalizeAI({
      provider: server ? 'server' : 'personal',
      url: server ? '' : freshPersonal ? deepseek[1] : (saved.url ?? config.url),
      model: freshPersonal ? deepseek[2] : (saved.model ?? config.model),
      no_thinking: saved.no_thinking ?? config.no_thinking ?? true,
      key: server
        ? ''
        : localStorage.getItem(storageKey + '-key') ||
          (!config.server && (sessionStorage.aiKey || localStorage.aiKey)) ||
          '',
    });
  });
  const teamAI = settings.provider === 'server';
  const [waiting, setWaiting] = useStored(pid + 'waiting', null);
  const pendingImport = useRef(waiting);
  const importRead = useRef();
  const wait = (file) => {
    pendingImport.current = file;
    setWaiting(file);
  };
  const [provisional, preview] = useState(null);
  useEffect(() => {
    if (waiting?.dest && state && !files[waiting.dest]) {
      api('docs/' + waiting.dest, undefined, pid)
        .then(keep)
        .catch((e) => {
          if (e.status === 404) wait({ ...waiting, dest: null });
          notify(e);
        });
    }
  }, [waiting?.dest, !!state]);
  const sourceInput = useRef(),
    destInput = useRef(),
    jsonInput = useRef();
  const docs = useMemo(
    () => (state?.docs || []).map((d) => files[d]).filter(Boolean),
    [state?.docs, files],
  );
  const sheet =
    state?.sheets.find((s) => s.id === active) || state?.sheets.find((s) => !closed.includes(s.id));
  const template = files[sheet?.template];
  const locked = needsTarget(sheet, template);
  const missingTarget = locked && sheet?.mode === 'template';
  const unassigned =
    sheet?.mode === 'template' && sheet.edges.some((e) => e.target === 'output' && e.section == null);
  const mapping = sheet?.mode === 'template' && view === 'map';
  const history = jobs.filter((j) => j.sheet === sheet?.id);
  const job = history.find(busy) || history[0];
  const close = () => modal(null);
  function open(key) {
    setActive(key);
    if (key) setClosed((prev) => prev.filter((k) => k !== key));
  }
  function create(previous) {
    if (previous) {
      const name = previous.name.slice(0, 115) + ' · копия';
      return addSheet({ ...structuredClone(previous), id: id(), name });
    }
    ask({
      title: 'Создать схему',
      label: 'Название схемы',
      initial: 'Схема ' + (state.sheets.length + 1),
      onSubmit: (name) => addSheet(fresh(name)),
    });
  }
  function addSheet(s) {
    change((d) => {
      if (!d.sheets.some((v) => v.id === s.id)) d.sheets.push(structuredClone(s));
    });
    open(s.id);
    setView('graph');
  }
  function update(edit, reorder = false) {
    const sid = sheet?.id;
    if (!sid) return;
    change((d) => {
      const s = d.sheets.find((v) => v.id === sid);
      if (!s) throw Error('Схема удалена другим участником');
      if ((s.template ?? null) !== (sheet.template ?? null))
        throw Error('Итоговый документ изменился. Проверьте разделы и повторите действие');
      if (reorder) preserveOrder(s, docs);
      edit(s);
      checkOutputs(s);
    });
  }
  async function refresh() {
    const next = await api('jobs', undefined, pid);
    setJobs((prev) => shareJobs(prev, next));
  }
  useEffect(() => {
    refresh();
    const timer = setInterval(() => refresh().catch(() => {}), jobs.some(busy) ? 750 : 3500);
    return () => clearInterval(timer);
  }, [pid, tick, jobs.some(busy)]);
  useEffect(() => {
    presence({
      sheet: sheet?.id,
      view: mapping ? 'map' : 'graph',
      mapPoint: null,
      point: null,
      selected: null,
      editing: null,
      wire: null,
      drag: null,
    });
  }, [sheet?.id, mapping]);
  function accept(file, available, target) {
    const { sheet: next, waiting: pending, missing, restored } = restore(file, available, target);
    if (pending) {
      wait(file);
      return;
    }
    change((d) => {
      if (!d.sheets.some((v) => v.id === next.id)) d.sheets.push(structuredClone(next));
    });
    open(next.id);
    setView('graph');
    wait(null);
    notify(
      'Восстановлено связей: ' +
        restored +
        (missing.length ? ' · Не найдены: ' + missing.join(', ') : ''),
    );
  }
  useEffect(() => {
    if (
      waiting &&
      waiting === pendingImport.current &&
      state &&
      docs.length >= waiting.count &&
      files[waiting.dest]
    ) {
      try {
        accept(waiting, docs, files[waiting.dest]);
      } catch (e) {
        wait(null);
        notify(e);
      }
    }
  }, [waiting, state?.docs.length, files]);
  function exportFile() {
    if (!sheet) return;
    const file = serialize(sheet, docs, template);
    download(
      new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }),
      'схема_' + (template?.name.replace(/\.docx$/i, '') || sheet.name) + '.json',
    );
  }
  function importFile(file) {
    if (!file) return;
    importRead.current = file
      .text()
      .then((raw) => {
        const v = JSON.parse(raw);
        delete v.dest;
        if (template && (!v.template || v.template === template.name)) v.dest = template.id;
        else if (template && v.template) {
          return ask({
            title: 'Итоговый документ отличается',
            description:
              'Схема использовала «' +
              v.template +
              '». Применить её к «' +
              template.name +
              '»? Чтобы загрузить исходный шаблон, откройте пустую схему и повторите импорт.',
            action: 'Применить к текущему',
            onSubmit: () => {
              v.dest = template.id;
              accept(v, docs, template);
            },
          });
        }
        accept(v, docs, files[v.dest]);
      })
      .catch(() => notify('Некорректный файл схемы'));
  }
  async function onFiles(list) {
    if (loading) return;
    try {
      for (const file of list) {
        progress('Разбор · ' + file.name);
        try {
          const doc = await upload(file, pid, (blocks) => {
            preview(blocks.length ? { name: file.name, blocks } : null);
            progress(file.name + ' · ' + blocks.length + ' блоков · проверка…');
          });
          keep(doc);
          change((d) => {
            if (!d.docs.includes(doc.id)) d.docs.push(doc.id);
          });
          select(doc.id);
        } catch (e) {
          notify(e);
        }
      }
    } finally {
      preview(null);
      progress('');
    }
  }
  async function onTarget(list) {
    if (!list[0]) return;
    let doc;
    try {
      doc = await upload(list[0], pid);
      if (!doc.blocks.length)
        return notify(
          'В итоговом DOCX нет разделов. Оформите заголовки стилями Word и загрузите файл ещё раз',
        );
    } catch (e) {
      return notify(e);
    }
    keep(doc);
    await importRead.current;
    if (pendingImport.current) {
      wait({ ...pendingImport.current, dest: doc.id });
      return;
    }
    const review = new Set();
    const lost = replaceTarget(structuredClone(sheet), template, doc, review);
    update((s) => replaceTarget(s, files[s.template], doc));
    const messages = [];
    if (lost) messages.push('Требуют повторного назначения: ' + lost);
    if (review.size)
      messages.push(
        'Проверьте изменившиеся разделы (' + review.size + ') — ' + [...review].slice(0, 3).join(', '),
      );
    if (messages.length) notify(messages.join(' · '));
  }
  function removeDoc(doc) {
    const impacted = state.sheets
      .filter((s) => s.nodes.some((n) => n.doc === doc.id))
      .map((s) => s.name);
    ask({
      title: 'Удалить документ и его связи?',
      description: doc.name + (impacted.length ? ' · Затронуты схемы ' + impacted.join(', ') : ''),
      action: 'Удалить',
      danger: true,
      onSubmit: async () => {
        await flush();
        await api('docs/' + doc.id, undefined, pid, 'DELETE');
        await load();
        if (selected === doc.id) select(null);
      },
    });
  }
  async function run() {
    if (missingTarget) return notify(targetHint);
    if (unassigned) return notify('Назначьте раздел каждому входу итогового документа');
    const ids = new Set(['output']);
    for (let size = -1; size !== ids.size;) {
      size = ids.size;
      for (const e of sheet.edges) if (ids.has(e.target)) ids.add(e.source);
    }
    if (!incoming(sheet, 'output').length) return notify('Добавьте блок в итоговый документ');
    const parts = [
      ...sheet.nodes.filter((n) => ids.has(n.id)),
      ...sheet.edges.filter((e) => ids.has(e.target)),
    ];
    if (!parts.length) return notify('Добавьте блок в итоговый документ');
    if (parts.some((n) => n.rule === 'custom' && !n.instruction?.trim()))
      return notify('Введите инструкцию преобразования');
    const ai = parts.some((n) => n.rule && n.rule !== 'direct');
    if (ai && teamAI && !config.ai_host) return modal('ai');
    if (
      ai &&
      !teamAI &&
      (!settings.url ||
        !settings.model ||
        (!settings.key && (settings.url.includes('zukko.pro') || settings.url === deepseek[1])))
    )
      return modal('ai');
    const rev = await flush();
    async function start() {
      const request = { sheet: sheet.id, rev };
      if (ai) request.ai = await aiSettingsForRequest(settings, 'run');
      await api('run', request, pid);
      await refresh();
      modal('jobs');
    }
    if (!ai) return start();
    ask({
      title: 'Передать текст в ИИ?',
      description: teamAI
        ? 'Сервер передаст текст подключённых блоков модели ' +
          settings.model +
          ' (' +
          config.ai_host +
          ').'
        : 'Текст подключённых блоков будет отправлен в ' +
          settings.model +
          ' через ' +
          settings.url +
          '.',
      action: 'Передать и запустить',
      onSubmit: start,
    });
  }
  useEffect(() => {
    function keys(e) {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.code === 'KeyS') {
        e.preventDefault();
        exportFile();
      }
      if (e.code === 'KeyK') {
        e.preventDefault();
        document.querySelector('.search input')?.focus();
      }
    }
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });
  const participants = useMemo(() => peers.filter((p) => p.sheet === sheet?.id), [peers, sheet?.id]);
  if (!state)
    return (
      <div className="loader">
        {status}
        <button onClick={back}>К проектам</button>
      </div>
    );
  const editEdge = (key) => modal({ edge: key });
  const edge = sheet?.edges.find((e) => e.id === dialog?.edge);
  const pick = () => destInput.current.click(),
    pickDocs = () => sourceInput.current.click();
  const shared = {
    stream,
    sheet,
    docs,
    template,
    locked,
    update,
    modal,
    editEdge,
    pick,
    pickDocs,
    onFiles,
    onTarget,
    removeDoc,
  };
  const hint =
    loading ||
    (locked
      ? targetHint
      : unassigned
        ? 'Выберите раздел для каждого неподключённого блока'
        : !docs.length
          ? 'Добавьте исходные DOCX'
          : !sheet
            ? 'Создайте или откройте схему'
            : mapping
              ? 'Соедините заголовки · Двойной щелчок по стрелке открывает правило'
              : !sheet.nodes.length
                ? sheet.mode === 'template'
                  ? 'Перетащите блок на холст или сразу в нужный раздел'
                  : 'Перетащите блок на холст или нажмите на его название'
                : !incoming(sheet, 'output').length
                  ? 'Соедините блок с итоговым документом'
                  : 'Соедините узлы мышью · Клавиша Delete удаляет выделенные элементы');
  return (
    <div className="editor">
      <header className="row">
        <button
          onClick={async () => {
            await flush();
            back();
          }}
          title="К проектам"
        >
          {brand}
        </button>
        <ChevronRight />
        <strong className="clip projectname">{project.name}</strong>
        <div className="grow" />
        <div className="row people">
          {participants.map((p) => (
            <span
              className="avatar"
              key={p.client}
              title={String(p.name)}
              style={{ background: color(p) }}
            >
              {String(p.name)[0]}
            </span>
          ))}
          <span className="avatar" title={user.name}>
            {user.name[0]}
          </span>
        </div>
        <button onClick={() => modal('ai')} title="Настройки ИИ">
          <span className={'dot ' + (online ? 'on' : '')} />
          ИИ ·{' '}
          {online === true
            ? 'подключён'
            : online === false
              ? 'ошибка'
              : teamAI
                ? 'сервер, не проверено'
                : 'настроить'}
        </button>
        <button onClick={() => modal('jobs')} disabled={!sheet}>
          <History />
          Задания
        </button>
        <button
          className="primary"
          onClick={run}
          disabled={!sheet || missingTarget || unassigned}
          title={missingTarget ? targetHint : unassigned ? 'Назначьте раздел каждому блоку' : undefined}
        >
          <Play />
          Сформировать документ
        </button>
      </header>
      <nav className="row">
        <button title="Показать или скрыть документы" onClick={() => hide(!hidden)}>
          <PanelLeft />
        </button>
        <div className="segment">
          <button
            disabled={!sheet}
            className={!mapping ? 'active' : ''}
            onClick={() => setView('graph')}
          >
            <Workflow />
            Холст
          </button>
          <button
            disabled={!sheet}
            className={mapping ? 'active' : ''}
            onClick={() => {
              if (sheet.mode !== 'template') update((s) => (s.mode = 'template'));
              setView('map');
            }}
          >
            <GitCompareArrows />
            Схема связей
          </button>
        </div>
        <div className="grow" />
        <button onClick={() => jsonInput.current.click()}>
          <FileUp />
          Загрузить схему
        </button>
        <button disabled={!sheet} onClick={exportFile}>
          <Download />
          Сохранить схему
        </button>
      </nav>
      {waiting && (
        <div className="waiting row">
          Ожидание файлов · Осталось исходников {Math.max(0, waiting.count - docs.length)}{' '}
          {waiting.sources?.slice(docs.length).join(', ')}
          <button onClick={pickDocs}>Добавить</button>
          {!waiting.dest && (
            <button onClick={pick}>
              Итоговый DOCX{waiting.template ? ' · ' + waiting.template : ''}
            </button>
          )}
          <button onClick={() => wait(null)}>Отмена</button>
        </div>
      )}
      <main className="row workspace">
        {!hidden && !mapping && (
          <Library
            {...shared}
            selected={selected ?? docs[0]?.id}
            select={select}
            loading={loading}
            provisional={provisional}
          />
        )}
        <section className="work">
          <Tabs {...{ state, sheet, open, closed, setClosed, change, create, ask }} />
          {!sheet ? (
            <div className="blank">
              <Workflow />
              <h2>{state.sheets.length ? 'Откройте схему' : 'Первая схема'}</h2>
              <p>На холсте можно соединять блоки и задавать правила преобразования.</p>
              {state.sheets.map((s) => (
                <button key={s.id} onClick={() => open(s.id)}>
                  {s.name}
                </button>
              ))}
              <button className="primary" onClick={() => create()}>
                <Plus />
                Создать схему
              </button>
            </div>
          ) : mapping ? (
            <Mapping {...shared} presence={presence} />
          ) : (
            <Graph
              {...shared}
              flush={flush}
              project={pid}
              peers={participants}
              presence={presence}
              job={job && (busy(job) || Number(job.rev) === state.rev) ? job : null}
            />
          )}
        </section>
      </main>
      <footer className="row">
        <span className="clip grow">{hint}</span>
        {job && (
          <button onClick={() => modal('jobs')}>
            {busy(job)
              ? job.step + ' · ' + job.done + '/' + job.total
              : job.state === 'done'
                ? job.warnings.length
                  ? 'Документ готов · Проверьте замечания (' + job.warnings.length + ')'
                  : 'Документ готов'
                : 'Ошибка сборки'}
          </button>
        )}
        <small>
          <Check />
          {status}
        </small>
      </footer>
      {dialog === 'ai' && (
        <Settings
          settings={settings}
          storageKey={storageKey}
          save={(v, ok) => {
            tested(ok);
            setSettings(v);
          }}
          close={close}
        />
      )}
      {dialog === 'jobs' && <Jobs jobs={history} pid={pid} refresh={refresh} close={close} ask={ask} />}
      {actionDialog}
      {dialog?.preview && (
        <Dialog title={heading(dialog.preview)} close={close}>
          <p className="preview">{dialog.preview.text || 'Блок пуст'}</p>
        </Dialog>
      )}
      {edge && (
        <EdgeEditor
          key={edge.id + sheet.template}
          {...shared}
          edge={edge}
          close={close}
          graph={() => {
            close();
            setView('graph');
          }}
        />
      )}
      <input
        hidden
        ref={sourceInput}
        aria-label="Исходные файлы"
        type="file"
        accept=".docx"
        multiple
        onChange={(e) => {
          onFiles([...e.target.files]);
          e.target.value = '';
        }}
      />
      <input
        hidden
        ref={destInput}
        aria-label="Итоговый файл"
        type="file"
        accept=".docx"
        onChange={(e) => {
          onTarget([...e.target.files]);
          e.target.value = '';
        }}
      />
      <input
        hidden
        ref={jsonInput}
        aria-label="Файл схемы"
        type="file"
        accept=".json"
        onChange={(e) => {
          if (e.target.files[0]) importFile(e.target.files[0]);
          e.target.value = '';
        }}
      />
    </div>
  );
}
function localStorageTeam() {
  return JSON.parse(localStorage.getItem('team') || 'null');
}
function App() {
  const [user, set] = useState(),
    [team, choose] = useStored('team', ''),
    [pid, setPid] = useState(location.hash.startsWith('#project=') ? location.hash.slice(9) : '');
  function open(id) {
    location.hash = id ? 'project=' + id : '';
    setPid(id);
  }
  async function reload() {
    try {
      const u = await api('home');
      if (!u.teams.some((t) => t.id === team)) choose(u.teams[0].id);
      set(u);
      if (location.search.includes('demo=1')) {
        history.replaceState(null, '', '/');
        const id = await demo(u.teams[0].id);
        await reload();
        open(id);
      }
    } catch (e) {
      if (e.status === 401) set(null);
      else throw e;
    }
  }
  useEffect(() => {
    boot()
      .then((v) => (v ? reload() : set(null)))
      .catch((e) => {
        notify(e);
        set(null);
      });
    function changed() {
      setPid(location.hash.startsWith('#project=') ? location.hash.slice(9) : '');
      if (!location.hash || linkCode()) reload();
    }
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);
  const project = user?.projects.find((p) => p.id === pid);
  return (
    <>
      <Notice />
      {user === undefined ? (
        <div className="loader">Подключение…</div>
      ) : !user ? (
        <Login done={reload} />
      ) : project ? (
        <Editor
          key={pid}
          project={project}
          user={user}
          back={() => {
            open('');
            reload();
          }}
        />
      ) : (
        <Home {...{ user, open, reload, team, choose }} />
      )}
    </>
  );
}
window.addEventListener('unhandledrejection', (e) => {
  notify(e.reason);
  e.preventDefault();
});
createRoot(document.getElementById('root')).render(<App />);
