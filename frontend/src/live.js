import { useEffect, useRef, useState } from 'react';
import { createClient } from '@supabase/supabase-js';
import { id } from './model';
import { shareProject, sameFields } from './canvas';
import { peerStream } from './hooks';
import { inspect } from './local';
import { normalizeAI, protectKey } from './ai';

export let config, cloud;
const workspace = (localStorage.workspace ||= id() + id());
const client = id();
let bearer = '';
export const notify = (message) =>
  window.dispatchEvent(new CustomEvent('notice', { detail: String(message?.message || message) }));
export async function aiSettingsForRequest(settings, action) {
  const cfg = normalizeAI(settings);
  if (cfg.provider !== 'personal' || !cfg.key || !config.server || window.isSecureContext) return cfg;
  const { recipient } = await api('ai-key', {});
  try {
    return protectKey(cfg, action, recipient);
  } catch {
    throw Error('Не удалось зашифровать ключ ИИ. Обновите страницу и повторите запрос.');
  }
}

export async function api(route, body, pid, method) {
  const form = body instanceof FormData;
  let resp;
  try {
    resp = await fetch('/api/' + route, {
      method: method || (body ? 'POST' : 'GET'),
      headers: {
        'X-Workspace': workspace,
        ...(pid ? { 'X-Project': pid } : {}),
        ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}),
        ...(body && !form ? { 'Content-Type': 'application/json' } : {}),
      },
      body: form ? body : JSON.stringify(body),
    });
  } catch {
    throw Object.assign(Error('Не удалось связаться с сервером. Проверьте подключение.'), {
      network: true,
    });
  }
  if (!resp.ok) {
    const detail = await resp.json().catch(() => ({}));
    throw Object.assign(Error(detail.detail || 'Не удалось выполнить запрос'), { status: resp.status });
  }
  return resp.headers.get('content-type')?.includes('json') ? resp.json() : resp.blob();
}
export async function boot() {
  config = await api('config');
  if (config.supabase) {
    cloud = createClient(config.supabase, config.publishable);
    bearer = (await cloud.auth.getSession()).data.session?.access_token || '';
    cloud.auth.onAuthStateChange((_, s) => {
      bearer = s?.access_token || '';
    });
  } else if (config.server) bearer = localStorage.session || '';
  if (!config.server && location.hash.startsWith('#connect=')) {
    const nonce = location.hash.slice(9);
    history.replaceState(null, '', '/');
    const resp = await fetch('/api/connect', { method: 'POST', headers: { 'X-Setup': nonce } });
    if (resp.ok) sessionStorage.aiKey = (await resp.json()).key;
  }
  return !config.server || !!bearer;
}
export async function sign(body) {
  if (cloud) {
    const { data, error } = await cloud.auth.signInWithPassword(body);
    if (error || !data.session) throw Error('Не удалось войти. Проверьте почту и пароль.');
    bearer = data.session.access_token;
  } else localStorage.session = bearer = (await api('login', body)).token;
}
export async function logout() {
  if (cloud) await cloud.auth.signOut();
  else await api('logout', {});
  for (const store of [localStorage, sessionStorage]) {
    store.removeItem('aiKey');
    store.removeItem('session');
    store.removeItem('settings');
  }
  location.assign('/');
}
export function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
export async function upload(file, pid, preview = () => {}) {
  if (!file.name.toLowerCase().endsWith('.docx')) throw Error('Поддерживается только DOCX');
  const index = await inspect(file).catch(() => []);
  preview(index);
  const data = new FormData();
  data.set('file', file);
  if (index.length) data.set('local_index', JSON.stringify(index.map((b) => b.title)));
  const doc = await api('docs', data, pid);
  if (!doc.blocks.length) notify(file.name + ' · Заголовки не найдены');
  else if (doc.corrected) notify(file.name + ' · Сервер уточнил список заголовков');
  return doc;
}
export async function projectState(pid) {
  return api('projects/' + pid);
}
export function save(pid, state) {
  return api('projects/' + pid, state, pid, 'PUT');
}
// The server accepts exactly one successor to a revision. On conflict only replay
// pending edits over the authoritative snapshot, in their original order.
export function useProject(pid, user) {
  const [state, setState] = useState(null),
    [files, setFiles] = useState({}),
    [status, setStatus] = useState('Подключение…'),
    [peers, setPeers] = useState([]),
    [tick, refresh] = useState(0);
  const [stream] = useState(peerStream);
  const self = useRef({
    base: null,
    pending: [],
    cache: {},
    info: {},
    rev: -1,
    running: false,
    alive: true,
  }).current;
  // Only ids and the saved graph, never document text or AI credentials.
  const snapshotKey = 'project:' + user.id + ':' + pid;
  function snapshot(state) {
    try {
      sessionStorage.setItem(snapshotKey, JSON.stringify(state));
    } catch {
      sessionStorage.removeItem(snapshotKey);
    }
  }
  function show() {
    const draft = structuredClone(self.base);
    for (const op of self.pending) {
      try {
        op.edit(draft);
      } catch {
        /* A concurrent deletion is resolved on commit. */
      }
    }
    setState((prev) => shareProject(prev, draft));
  }
  async function load() {
    const next = await projectState(pid);
    if (!self.alive) return;
    const needed = [...new Set([...next.docs, ...next.sheets.map((s) => s.template).filter(Boolean)])];
    await Promise.all(
      needed
        .filter((d) => !self.cache[d])
        .map(async (d) => {
          self.cache[d] = await api('docs/' + d, undefined, pid);
        }),
    );
    if (next.rev > self.rev) {
      self.base = next;
      if (self.rev < 0) {
        try {
          const cached = JSON.parse(sessionStorage.getItem(snapshotKey));
          if (cached?.rev === next.rev && JSON.stringify(cached) === JSON.stringify(next))
            self.base = cached;
        } catch {}
      }
      snapshot(self.base);
      self.rev = next.rev;
      setFiles((prev) => (sameFields(prev, self.cache) ? prev : { ...self.cache }));
      show();
    }
  }
  async function flush() {
    if (self.running) return self.running;
    self.running = (async () => {
      try {
        while (self.pending.length) {
          const batch = self.pending.slice();
          const next = structuredClone(self.base);
          try {
            for (const op of batch) op.edit(next);
            const { rev } = await save(pid, next);
            self.pending.splice(0, batch.length);
            if (rev >= self.rev) {
              self.base = { ...next, rev };
              self.rev = rev;
              snapshot(self.base);
            }
            self.send?.({ rev });
            show();
          } catch (e) {
            if (e.status === 409) {
              await load();
              continue;
            }
            if (e.network || e.status >= 500 || [408, 429].includes(e.status)) throw e;
            self.pending.splice(0, batch.length);
            show();
            notify(e);
            throw e;
          }
        }
        setStatus('Сохранено');
        return self.rev;
      } catch (e) {
        setStatus('Не сохранено');
        throw e;
      } finally {
        self.running = null;
      }
    })();
    try {
      return await self.running;
    } finally {
      self.running = null;
    }
  }
  function change(edit) {
    const copy = structuredClone(self.base);
    try {
      for (const pending of self.pending) pending.edit(copy);
      edit(copy);
    } catch (e) {
      notify(e);
      return;
    }
    self.pending.push({ edit });
    setState((prev) => shareProject(prev, copy));
    setStatus('Сохранение…');
    clearTimeout(self.timer);
    self.timer = setTimeout(() => {
      if (self.pending.length) flush().catch(notify);
    }, 90);
  }
  function keep(doc) {
    self.cache[doc.id] = doc;
    setFiles({ ...self.cache });
  }
  function presence(patch) {
    Object.assign(self.info, patch);
    if (!self.raf)
      self.raf = setTimeout(() => {
        self.raf = null;
        self.send?.({ name: user.name, client, ...self.info });
      }, 40);
  }
  useEffect(() => {
    let closed = false,
      socket,
      channel,
      ready = false,
      retry,
      remote = {},
      last = 0;
    // Frequent coordinates go only to overlays. Keep the editor independent of
    // pointer traffic, including heartbeats with unchanged selections.
    let members = [];
    function publish() {
      const current = Object.values(remote);
      stream.publish(current);
      const next = current.map(({ client, name, sheet, view, selected, editing }) => ({
        client,
        name,
        sheet,
        view,
        selected,
        editing,
      }));
      if (members.length !== next.length || next.some((p, i) => !sameFields(members[i], p))) {
        members = next;
        setPeers(next);
      }
    }
    function receive(data) {
      if (!data || typeof data !== 'object') return;
      if (typeof data.left === 'string') {
        delete remote[data.left];
        publish();
        return;
      }
      if (Number.isSafeInteger(data.rev) && data.rev > self.rev) {
        last = Math.max(last, data.rev);
        sync();
        return;
      }
      if (
        typeof data.client !== 'string' ||
        data.client === client ||
        !data.client.match(/^[a-f0-9]{32}$/)
      )
        return;
      if (typeof data.name !== 'string') return;
      for (const pos of [data.point, data.wire, data.mapPoint, data.drag?.position]) {
        if (pos && (!Number.isFinite(pos.x) || !Number.isFinite(pos.y))) return;
      }
      remote[data.client] = { ...data, seen: Date.now() };
      publish();
    }
    async function sync(force = false) {
      if (closed || self.running || self.loading) return;
      self.loading = true;
      try {
        if (force || last > self.rev) await load();
        if (self.pending.length) await flush();
        else setStatus('Сохранено');
      } catch (e) {
        setStatus('Нет соединения');
        notify(e);
      } finally {
        self.loading = false;
      }
    }
    function connect() {
      socket = new WebSocket(
        (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/live/' + pid,
      );
      socket.onopen = () =>
        socket.send(JSON.stringify({ workspace, authorization: 'Bearer ' + bearer }));
      socket.onmessage = ({ data }) => {
        const msg = JSON.parse(data);
        if (msg.hello) {
          sync(true);
          presence({});
          return;
        }
        if (msg.jobs) refresh((n) => n + 1);
        if (msg.rev) receive(msg);
        if (msg.presence) receive({ ...msg.presence, socket: msg.client });
        if (msg.left) {
          for (const [id, p] of Object.entries(remote)) if (p.socket === msg.left) delete remote[id];
          publish();
        }
      };
      socket.onclose = () => {
        if (!closed) {
          setStatus('Переподключение…');
          retry = setTimeout(connect, 1800);
        }
      };
    }
    self.send = (data) => {
      if (ready) channel.send({ type: 'broadcast', event: 'live', payload: data });
      else if (socket.readyState === 1) socket.send(JSON.stringify(data));
    };
    connect();
    sync(true);
    if (cloud)
      api('projects/' + pid + '/channel', {})
        .then(async ({ enabled }) => {
          if (closed) return;
          if (!enabled) {
            notify(
              'Курсоры работают через сервер приложения. Проверьте конфигурацию Supabase Realtime.',
            );
            return;
          }
          await cloud.realtime.setAuth(bearer);
          channel = cloud.channel('docproc:' + pid, { config: { private: true } });
          channel
            .on('broadcast', { event: 'live' }, ({ payload }) => receive(payload))
            .subscribe((status) => {
              ready = status === 'SUBSCRIBED';
            });
        })
        .catch(() => notify('Курсоры подключены через сервер приложения'));
    const timer = setInterval(() => {
      if (!self.base || self.pending.length || last > self.rev) sync(!self.base);
      if (Object.keys(remote).some((k) => remote[k].seen < Date.now() - 7300)) {
        remote = Object.fromEntries(
          Object.entries(remote).filter(([, v]) => v.seen > Date.now() - 7300),
        );
        publish();
      }
      presence({});
    }, 1800);
    const resync = setInterval(() => sync(true), 18000);
    function beforeUnload(e) {
      if (self.pending.length) {
        e.preventDefault();
        e.returnValue = true;
      }
    }
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      closed = true;
      self.alive = false;
      clearInterval(timer);
      clearInterval(resync);
      clearTimeout(retry);
      clearTimeout(self.raf);
      window.removeEventListener('beforeunload', beforeUnload);
      self.send({ left: client });
      if (channel) cloud.removeChannel(channel);
      socket.close();
    };
  }, [pid]);
  return { state, files, keep, change, flush, load, status, peers, stream, presence, tick };
}
