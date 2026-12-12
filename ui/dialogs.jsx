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
import { api, download, notify } from './live';
import { rules, heading, block, node, sources, editText, mergeText, graphIndex } from './model';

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
export function EdgeEditor({ sheet, docs, template, edge, update, close, graph }) {
  const from = node(sheet, edge.source);
  const [edits, setEdits] = useState({});
  const shared = from.kind === 'transform' && edge.rule === 'direct';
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
            ? heading(template?.blocks[edge.section]) || 'Выберите раздел'
            : 'Итоговый документ'}
      </p>
      {from.kind === 'transform' && (
        <>
          <p>
            {shared
              ? 'Правило меняется в узле преобразования сразу для всех его выходов.'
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
          value={draft.section ?? ''}
          onChange={(e) => patch({ section: e.target.value === '' ? null : Number(e.target.value) })}
        >
          <option value="">Назначить раздел</option>
          {template?.blocks.map((b, i) => (
            <option key={i} value={i}>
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
          onClick={() => {
            if (draft.rule === 'custom' && !draft.instruction?.trim())
              return notify('Введите правило преобразования');
            update((s) => {
              const t = s.edges.find((e) => e.id === edge.id);
              if (!t) throw Error('Связь уже удалена');
              const r = shared ? node(s, t.source) : t;
              const { rule, instruction, ytext, ...overrides } = edits;
              if (rule) r.rule = rule;
              if (ytext) Object.assign(r, mergeText(r, { instruction, ytext }));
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
export function Settings({ settings, save, close }) {
  const [cfg, set] = useState(settings),
    [remember, keep] = useState(!!localStorage.aiKey),
    [models, setModels] = useState([]),
    [status, info] = useState(''),
    [ok, check] = useState(false);
  function patch(v) {
    set({ ...cfg, ...v });
    check(false);
    info('');
  }
  async function test(list) {
    info('Подключение…');
    try {
      const result = await api(list ? 'models' : 'test', cfg);
      if (list) {
        setModels(result);
        info('Доступно моделей · ' + result.length);
      } else {
        info(result.answer);
        check(true);
      }
    } catch (e) {
      info(e.message);
      check(false);
    }
  }
  return (
    <Dialog title="Настройки ИИ" close={close}>
      <p>
        На выбранный адрес отправляются фрагменты текста и ключ доступа. Прямой перенос работает без ИИ.
      </p>
      <label>
        Адрес службы ИИ
        <input value={cfg.url} onChange={(e) => patch({ url: e.target.value, key: '' })} />
      </label>
      <label>
        Модель
        <div className="row">
          <input list="models" value={cfg.model} onChange={(e) => patch({ model: e.target.value })} />
          <button className="outline" onClick={() => test(true)}>
            Список
          </button>
        </div>
      </label>
      <datalist id="models">
        {models.map((m) => (
          <option key={m}>{m}</option>
        ))}
      </datalist>
      <label>
        Ключ доступа
        <input
          type="password"
          autoComplete="off"
          value={cfg.key}
          onChange={(e) => patch({ key: e.target.value })}
        />
      </label>
      <label>
        <input type="checkbox" checked={remember} onChange={(e) => keep(e.target.checked)} /> Запомнить
        ключ в этом браузере
      </label>
      <label>
        <input
          type="checkbox"
          checked={cfg.no_thinking}
          onChange={(e) => patch({ no_thinking: e.target.checked })}
        />{' '}
        Отключить рассуждения, если модель поддерживает
      </label>
      {status && <p>{status}</p>}
      <div className="row end">
        <button className="outline" onClick={() => test(false)}>
          Проверить подключение
        </button>
        <button
          className="primary"
          onClick={() => {
            const { key, ...data } = cfg;
            localStorage.settings = JSON.stringify(data);
            localStorage.removeItem('aiKey');
            sessionStorage.removeItem('aiKey');
            if (remember) localStorage.aiKey = key;
            save(cfg, ok);
            close();
          }}
        >
          Сохранить
        </button>
      </div>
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
                  ? ' · ' + j.done + ' / ' + j.total
                  : ''}
            </p>
            {busy(j) && <progress value={j.done} max={j.total || 1} />}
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
