import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Upload,
  FileText,
  Trash2,
  ArrowDownToLine,
  Clock3,
  CheckCircle2,
  LoaderCircle,
  AlertTriangle,
  Table2,
  Image,
} from 'lucide-react';
import { api, aiSettingsForRequest, config, download, notify } from './live';
import { deepseek, normalizeAI } from './ai';
import { effectLabels } from './canvas';
import {
  rules,
  heading,
  block,
  node,
  sources,
  editText,
  mergeText,
  graphIndex,
  assignSection,
} from './model';

export function Dialog({ title, close, children, locked = false }) {
  const ref = useRef();
  useEffect(() => {
    ref.current.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) close();
      }}
      onClick={(e) => {
        if (!locked && e.target === ref.current) close();
      }}
    >
      <div className="dialogBody">
        <div className="row">
          <h2 className="grow">{title}</h2>
          <button aria-label="Закрыть" disabled={locked} onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
export function useActionDialog() {
  const [request, ask] = useState(null);
  return [ask, request && <ActionDialog {...request} close={() => ask(null)} />];
}

function ActionDialog({
  title,
  label,
  initial = '',
  maxLength = 100,
  description,
  action = 'Создать',
  danger = false,
  onSubmit,
  close,
}) {
  const [value, setValue] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const input = useRef();
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const disabled = pending || (label && !value.trim());
  async function submit(e) {
    e.preventDefault();
    if (disabled) return;
    setPending(true);
    setError('');
    try {
      await onSubmit(value.trim());
      close();
    } catch (e) {
      setError(e.message || 'Не удалось выполнить действие');
      setPending(false);
    }
  }
  return (
    <Dialog title={title} close={close} locked={pending}>
      <form className="actionForm" onSubmit={submit}>
        {description && <p>{description}</p>}
        {label && (
          <label>
            {label}
            <input
              ref={input}
              required
              maxLength={maxLength}
              value={value}
              disabled={pending}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
        )}
        {error && (
          <p role="alert" className="warn">
            {error}
          </p>
        )}
        <div className="row end">
          <button type="button" disabled={pending} onClick={close}>
            Отмена
          </button>
          <button type="submit" className={danger ? 'outline danger' : 'primary'} disabled={disabled}>
            {pending && <LoaderCircle className="spin" />}
            {action}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function Flags({ value, meta, patch }) {
  return (
    <div className="flags nodrag nopan">
      {['tables', 'figures'].map((key, i) => (
        <label key={key} title={i ? 'Перенос рисунков' : 'Перенос таблиц'}>
          <input
            type="checkbox"
            checked={value[key] !== false}
            onChange={(e) => patch({ [key]: e.target.checked })}
          />
          {i ? <Image /> : <Table2 />}
          {i ? 'Рисунки' : 'Таблицы'} {meta?.[key] ?? ''}
        </label>
      ))}
    </div>
  );
}
export function Rule({ value, patch, focus = () => {} }) {
  return (
    <>
      <select
        className="nodrag"
        aria-label="Правило"
        value={value.rule || 'direct'}
        onChange={(e) => patch({ rule: e.target.value })}
      >
        {Object.entries(rules).map(([v, n]) => (
          <option key={v} value={v}>
            {n}
          </option>
        ))}
      </select>
      {value.rule === 'custom' && (
        <textarea
          placeholder="Инструкция преобразования"
          maxLength={4000}
          className="nodrag nopan nowheel"
          value={value.instruction || ''}
          onFocus={() => focus(true)}
          onBlur={() => focus(false)}
          onChange={(e) => patch(editText(value, e.target.value))}
        />
      )}
    </>
  );
}
export function ConnectionPicker({ sheet, docs, template, choice, close, submit, addBlock, editEdge }) {
  const [query, search] = useState('');
  const [limit, more] = useState(60);
  const pickSection = choice.source != null;
  const [file, setFile] = useState(!pickSection && !sheet.nodes.length ? docs[0]?.id : '');
  const doc = docs.find((d) => d.id === file);
  const title = pickSection ? 'Выберите раздел' : 'Добавить блок в раздел';
  const filter = query.trim().toLowerCase();
  const options =
    pickSection || doc
      ? (doc || template).blocks.map((b, index) => ({ value: index, label: heading(b) }))
      : sheet.nodes.map((n) => ({
          value: n.id,
          label: n.kind === 'transform' ? rules[n.rule] : heading(block(n, docs)),
          detail:
            n.kind === 'transform'
              ? n.instruction
              : n.kind === 'block'
                ? docs.find((d) => d.id === n.doc)?.name
                : 'Весь документ',
        }));
  const matches = options.filter((o) =>
    (o.label + ' ' + (o.detail || '')).toLowerCase().includes(filter),
  );
  const index = graphIndex(sheet);
  const linked = new Map();
  let whole = false;
  const incoming = pickSection ? sources(sheet, choice.source, index) : [];
  for (const e of index.inputs.get('output') || []) {
    if (pickSection) {
      if (
        e.source === choice.source ||
        sources(sheet, e.source, index).some((n) =>
          incoming.some(
            (m) =>
              n.doc === m.doc && (n.kind === 'document' || m.kind === 'document' || n.block === m.block),
          ),
        )
      )
        linked.set(e.section, e.id);
    } else if (e.section === choice.section) {
      if (!doc) linked.set(e.source, e.id);
      else
        for (const n of sources(sheet, e.source, index)) {
          if (n.doc !== doc.id) continue;
          if (n.kind === 'document') whole = e.id;
          else linked.set(n.block, e.id);
        }
    }
  }
  return (
    <Dialog title={title} close={close}>
      <p>{pickSection ? template.name : heading(template.blocks[choice.section])}</p>
      {!pickSection && (
        <select
          aria-label="Источник блока"
          value={doc?.id || ''}
          onChange={(ev) => {
            setFile(ev.target.value);
            search('');
            more(60);
          }}
        >
          <option value="">Узлы на холсте</option>
          {docs.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      )}
      <input
        autoFocus
        aria-label="Поиск"
        placeholder={pickSection ? 'Найти раздел' : 'Найти блок'}
        value={query}
        onChange={(ev) => {
          search(ev.target.value);
          more(60);
        }}
      />
      <div className="doc-options connection-options">
        {matches.slice(0, limit).map((o) => (
          <button
            key={o.value}

            onClick={() => {
              if (whole || linked.has(o.value)) {
                close();
                editEdge(whole || linked.get(o.value));
                return;
              }
              if (doc) addBlock(doc.id, o.value);
              else submit(choice.source ?? o.value, choice.section ?? o.value);
              close();
            }}
          >
            {pickSection && <span className="index">{o.value + 1}</span>}
            <span className="grow">
              {o.label}
              {o.detail && <small className="input-detail clip">{o.detail}</small>}
            </span>
            {(whole || linked.has(o.value)) && <small>Открыть правило</small>}
          </button>
        ))}
        {matches.length > limit && <button onClick={() => more(limit + 60)}>Показать ещё</button>}
        {!matches.length && (
          <p className="pad">
            {!docs.length && !options.length
              ? 'Добавьте исходный DOCX в колонке «Документы».'
              : 'Совпадений нет'}
          </p>
        )}
      </div>
    </Dialog>
  );
}
export function EdgeEditor({ sheet, docs, template, edge, update, close, graph }) {
  const from = node(sheet, edge.source);
  const taken = new Set(
    sheet.edges
      .filter((e) => e.id !== edge.id && e.source === edge.source && e.target === 'output')
      .map((e) => e.section),
  );
  const [edits, setEdits] = useState({});
  const shared =
    from.kind === 'transform' &&
    edge.rule === 'direct' &&
    sheet.edges.filter((e) => e.source === from.id).length === 1;
  const rule = shared ? from : edge;
  const draft = {
    ...edge,
    rule: rule.rule,
    instruction: rule.instruction,
    ytext: rule.ytext,
    tables: edge.tables ?? from.tables ?? true,
    figures: edge.figures ?? from.figures ?? true,
    ...edits,
  };

  const blocks = sources(sheet, from.id)
    .map((n) => block(n, docs))
    .filter(Boolean);
  const counts = blocks.reduce(
    (a, b) => ({ tables: a.tables + b.tables, figures: a.figures + b.figures }),
    { tables: 0, figures: 0 },
  );
  const patch = (p) => setEdits((d) => ({ ...d, ...p }));
  return (
    <Dialog title="Правило связи" close={close}>
      <p>
        {blocks.map(heading).join(' + ')} →{' '}
        {edge.target !== 'output'
          ? 'Преобразование'
          : sheet.mode === 'template'
            ? heading(template?.blocks[draft.section]) || 'Выберите раздел'
            : 'Итоговый документ'}
      </p>
      {from.kind === 'transform' && (
        <>
          <p>
            {shared
              ? 'Правило меняется в связанном узле преобразования.'
              : 'Дополнительный этап после «' + rules[from.rule] + '».'}
          </p>
          <button className="outline" onClick={graph}>
            Открыть цепочку на холсте
          </button>
        </>
      )}
      <Rule value={draft} patch={patch} />
      <Flags value={draft} meta={counts} patch={patch} />
      {sheet.mode === 'template' && edge.target === 'output' && (
        <select
          aria-label="Раздел итогового документа"
          value={draft.section ?? ''}
          onChange={(e) => patch({ section: Number(e.target.value) })}
        >
          <option disabled value="">
            Назначить раздел
          </option>
          {template?.blocks.map((b, i) => (
            <option key={i} value={i} disabled={taken.has(i)}>
              {heading(b)}
            </option>
          ))}
        </select>
      )}
      <div className="row">
        <button
          className="danger"
          onClick={() => {
            update((s) => (s.edges = s.edges.filter((e) => e.id !== edge.id)));
            close();
          }}
        >
          Удалить связь
        </button>
        <div className="grow" />
        <button onClick={close}>Отмена</button>
        <button
          className="primary"
          disabled={
            sheet.mode === 'template' && edge.target === 'output' && !template?.blocks[draft.section]
          }
          onClick={() => {
            if (draft.rule === 'custom' && !draft.instruction?.trim())
              return notify('Введите правило преобразования');
            update((s) => {
              const t = s.edges.find((e) => e.id === edge.id);
              if (!t) throw Error('Связь уже удалена');
              const r = shared ? node(s, t.source) : t;
              const { rule, instruction, ytext, section, ...overrides } = edits;
              if (section != null) assignSection(s, t, section);
              if (rule) r.rule = rule;
              if (ytext) Object.assign(r, mergeText(r, { instruction, ytext }));
              if (r.rule !== 'custom') {
                r.instruction = '';
                r.ytext = '';
              }
              Object.assign(t, overrides);
            });
            close();
          }}
        >
          Сохранить
        </button>
      </div>
    </Dialog>
  );
}
const presets = [
  ['Ollama на этом компьютере', 'http://127.0.0.1:11434/v1', 'qwen3:8b'],
  ['OpenAI', 'https://api.openai.com/v1'],
  deepseek,
  ['OpenRouter', 'https://openrouter.ai/api/v1'],
  ['Zukko', 'https://api.zukko.pro/v1'],
];
export function Settings({ settings, save, close, storageKey }) {
  const [cfg, set] = useState(settings),
    [remember, keep] = useState(
      !!localStorage.getItem(storageKey + '-key') || (!config.server && !!localStorage.aiKey),
    ),
    [models, setModels] = useState([]),
    [status, info] = useState(''),
    [warning, warn] = useState(''),
    [ok, check] = useState(null),
    [busy, loading] = useState(false);
  const server = cfg.provider === 'server',
    choices = config.server
      ? presets.slice(1)
      : config.container
        ? [
            ['Ollama на компьютере с Docker', 'http://host.docker.internal:11434/v1', 'qwen3:8b'],
            ...presets.slice(1),
          ]
        : presets;
  const [choice, choose] = useState(
    server ? 'server' : choices.find((p) => p[1] === cfg.url)?.[1] || 'custom',
  );
  const normalized = normalizeAI(cfg);
  const isDeepSeek = !server && normalized.url === deepseek[1];
  const valid = !!(server ? config.ai_host : normalized.url) && (!isDeepSeek || !!cfg.key.trim());
  function patch(v) {
    set((prev) => ({ ...prev, ...v }));
    check(null);
    info('');
    warn('');
  }
  function switchService(value) {
    choose(value);
    setModels([]);
    keep(false);
    const item = choices.find((p) => p[1] === value);
    patch(
      value === 'server'
        ? { provider: 'server', url: '', model: config.model, key: '', no_thinking: config.no_thinking }
        : {
            provider: 'personal',
            url: item?.[1] || '',
            model: item?.[2] || '',
            key: '',
            no_thinking: true,
          },
    );
  }
  async function test(list) {
    loading(true);
    info('Подключение…');
    warn('');
    check(null);
    try {
      const action = list ? 'models' : 'test';
      const result = await api(action, await aiSettingsForRequest(cfg, action));
      if (list) {
        setModels(result);
        if (result.length && !result.includes(cfg.model)) set((prev) => ({ ...prev, model: result[0] }));
        info(
          result.length
            ? 'Доступно моделей · ' + result.length
            : 'Список пуст. Введите название модели вручную.',
        );
      } else {
        info(
          'Ответ модели · ' +
            result.answer +
            (result.reasoning && !cfg.no_thinking ? ' · Рассуждения подтверждены' : ''),
        );
        warn(result.warning || '');
        check(true);
      }
    } catch (e) {
      warn(e.message);
      info('');
      check(false);
    } finally {
      loading(false);
    }
  }
  function apply() {
    const { key, ...data } = normalized;
    localStorage.setItem(
      storageKey,
      JSON.stringify({ ...data, url: data.url.trim(), model: data.model.trim() }),
    );
    localStorage.removeItem(storageKey + '-key');
    if (!config.server) {
      localStorage.removeItem('aiKey');
      sessionStorage.removeItem('aiKey');
    }
    if (!server && remember && key) localStorage.setItem(storageKey + '-key', key);
    save({ ...data, key: server ? '' : key, url: data.url.trim(), model: data.model.trim() }, ok);
    close();
  }
  return (
    <Dialog title="Настройки ИИ" close={close}>
      <fieldset className="ai-form" disabled={busy}>
        <label>
          Подключение
          <select value={choice} onChange={(e) => switchService(e.target.value)}>
            {config.server && (
              <option value="server" disabled={!config.ai_host}>
                Сервер команды · {config.ai_host || 'не настроен'}
              </option>
            )}
            {choices.map(([name, url]) => (
              <option key={url} value={url}>
                {name}
              </option>
            ))}
            <option value="custom">Свой адрес · совместимый с OpenAI</option>
          </select>
        </label>
        {server ? (
          <small>
            Используются адрес и ключ сервера. Модель и режим рассуждений можно выбрать для себя.
          </small>
        ) : (
          <>
            <label>
              Адрес службы ИИ
              <input
                type="url"
                autoComplete="off"
                placeholder="https://…/v1"
                value={cfg.url}
                onChange={(e) => {
                  choose('custom');
                  setModels([]);
                  keep(false);
                  patch({ url: e.target.value, key: '' });
                }}
              />
            </label>
            {config.server && choice === 'custom' && (
              <small>Нужен адрес HTTPS из списка разрешённых доменов сервера (AI_HOSTS).</small>
            )}
            <label>
              Ключ доступа
              <input
                type="password"
                autoComplete="off"
                value={cfg.key}
                placeholder={isDeepSeek ? 'Ключ API DeepSeek' : 'Если требуется'}
                onChange={(e) => {
                  setModels([]);
                  patch({ key: e.target.value });
                }}
              />
            </label>
            <label>
              <input type="checkbox" checked={remember} onChange={(e) => keep(e.target.checked)} />{' '}
              Запомнить ключ в этом браузере
            </label>
            {isDeepSeek && !cfg.key.trim() && <small>Введите ключ API DeepSeek для подключения.</small>}
            {config.server && !window.isSecureContext && (
              <small>
                Ключ шифруется перед отправкой на сервер команды. Страница открыта по HTTP, используйте
                только доверенную сеть.
              </small>
            )}
          </>
        )}
        <div className="row">
          <label className="grow">
            Модель
            <input
              value={cfg.model}
              placeholder="Название модели"
              onChange={(e) => patch({ model: e.target.value })}
            />
          </label>
          <button className="outline" disabled={!valid} onClick={() => test(true)}>
            Список моделей
          </button>
        </div>
        {!!models.length && (
          <label>
            Доступные модели
            <select
              value={models.includes(cfg.model) ? cfg.model : ''}
              onChange={(e) => patch({ model: e.target.value })}
            >
              <option value="" disabled>
                Выберите модель
              </option>
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          <input
            type="checkbox"
            checked={!cfg.no_thinking}
            onChange={(e) => patch({ no_thinking: !e.target.checked })}
          />{' '}
          Режим рассуждений
        </label>
        <small>
          При отказе модели от переключения запрос повторится в её обычном режиме. Прямой перенос
          работает без ИИ.
        </small>
        {status && <p role="status">{status}</p>}
        {warning && (
          <p className="warn" role="alert">
            {warning}
          </p>
        )}
        <div className="row end">
          <button className="outline" disabled={!valid || !cfg.model.trim()} onClick={() => test(false)}>
            Проверить подключение
          </button>
          <button className="primary" disabled={!valid || !cfg.model.trim()} onClick={apply}>
            Сохранить
          </button>
        </div>
      </fieldset>
    </Dialog>
  );
}
export const busy = (j) => ['running', 'queued'].includes(j?.state);
export function Jobs({ jobs, pid, refresh, close, ask }) {
  return (
    <Dialog title="Задания схемы" close={close}>
      {!jobs.length && <p>В этой схеме пока нет заданий.</p>}
      <div className="jobs">
        {jobs.map((j) => (
          <article key={j.id}>
            <div className="row">
              {busy(j) ? (
                <LoaderCircle className="spin" />
              ) : j.state === 'done' ? (
                <CheckCircle2 color="#108665" />
              ) : (
                <AlertTriangle color="#d55a3c" />
              )}
              <b className="grow">{j.name}</b>
              {j.state === 'done' && (
                <button
                  className="outline"
                  onClick={async () => download(await api('jobs/' + j.id, undefined, pid), j.name)}
                >
                  <ArrowDownToLine />
                  Скачать
                </button>
              )}
              {!busy(j) && (
                <button
                  aria-label="Удалить задание"
                  onClick={() =>
                    ask({
                      title: 'Удалить задание и результат?',
                      description: j.name,
                      action: 'Удалить',
                      danger: true,
                      onSubmit: async () => {
                        await api('jobs/' + j.id, undefined, pid, 'DELETE');
                        await refresh();
                      },
                    })
                  }
                >
                  <Trash2 />
                </button>
              )}
            </div>
            <small>
              <Clock3 />
              {new Date(j.created * 1000).toLocaleString('ru')} · {j.seconds} с · Связей {j.links} ·
              Версия {j.rev}
            </small>
            <p>
              {j.step}{' '}
              {j.state === 'queued'
                ? ' №' + j.position
                : j.total
                  ? ' · Фрагменты ' + j.done + ' / ' + j.total
                  : ''}
            </p>
            {busy(j) && <progress value={j.done} max={j.total || 1} />}
            {j.effects?.length > 0 && (
              <ol className="effects" aria-label="Результаты преобразований">
                {j.effects.map((effect, index) => (
                  <li key={index}>
                    {rules[effect.rule]}
                    {effect.edge ? ' на связи' : ''} → раздел {effect.section + 1}
                    {' · '}
                    <b className={'phase ' + effect.status}>{effectLabels[effect.status]}</b>
                    {effect.status === 'empty'
                      ? ' · ИИ не вызывался'
                      : ' · ' + effect.before + ' → ' + effect.after + ' знаков'}
                  </li>
                ))}
              </ol>
            )}
            {j.warnings.map((w) => (
              <p className="warn" key={w}>
                {w}
              </p>
            ))}
          </article>
        ))}
      </div>
    </Dialog>
  );
}

export function DocumentPicker({ docs, sheet, target, submit, close, onFiles }) {
  const [selection, setSelection] = useState([]);
  const [uploading, setUploading] = useState(false);
  const picker = useRef();
  const { nodes, inputs } = graphIndex(sheet);
  const connected = new Set(
    (inputs.get(target) || [])
      .map((e) => nodes.get(e.source))
      .filter((n) => n?.kind === 'document')
      .map((n) => n.doc),
  );
  const available = docs.filter((d) => d.blocks.length && !connected.has(d.id));
  const picked = available.filter((d) => selection.includes(d.id));
  const all = available.length > 0 && picked.length === available.length;
  return (
    <Dialog title="Документы для преобразования" close={close}>
      <p>
        Выберите один или несколько файлов. В преобразование войдут все их блоки в порядке списка.
        Отдельный блок можно перетащить из библиотеки прямо на узел преобразования.
      </p>
      <div className="row">
        <button className="outline" disabled={uploading} onClick={() => picker.current.click()}>
          <Upload />
          {uploading ? 'Загрузка…' : 'Загрузить DOCX'}
        </button>
        <input
          ref={picker}
          hidden
          type="file"
          multiple
          accept=".docx"
          aria-label="Загрузить документы в проект"
          onChange={async (ev) => {
            const files = [...ev.target.files];
            ev.target.value = '';
            setUploading(true);
            try {
              await onFiles(files);
            } finally {
              setUploading(false);
            }
          }}
        />
        <div className="grow" />
        <button
          disabled={!available.length}
          onClick={() => setSelection(all ? [] : available.map((d) => d.id))}
        >
          {all ? 'Снять выбор' : 'Выбрать все'}
        </button>
      </div>
      <div className="doc-options">
        {!docs.length && <p className="pad">В проекте пока нет исходных документов.</p>}
        {docs.map((doc, i) => {
          const added = connected.has(doc.id);
          const chosen = selection.includes(doc.id);
          return (
            <label key={doc.id} className={'row' + (chosen || added ? ' picked' : '')}>
              <input
                type="checkbox"
                aria-label={doc.name}
                checked={chosen || added}
                disabled={added || !doc.blocks.length}
                onChange={() =>
                  setSelection(chosen ? selection.filter((id) => id !== doc.id) : [...selection, doc.id])
                }
              />
              <FileText />
              <span className="grow clip" title={doc.name}>
                {i + 1}. {doc.name}
              </span>
              <small>
                {added ? 'Подключён' : doc.blocks.length ? 'Блоков ' + doc.blocks.length : 'Нет блоков'}
              </small>
            </label>
          );
        })}
      </div>
      <div className="row end">
        <button onClick={close}>Отмена</button>
        <button
          className="primary"
          onClick={() => submit(picked)}
          disabled={!picked.length || uploading}
        >
          Подключить{picked.length ? ' · ' + picked.length : ''}
        </button>
      </div>
    </Dialog>
  );
}
