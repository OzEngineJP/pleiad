import { hostAccessLost } from '../../host-connection.mjs';
import { isNoHost } from '../../host-ref.mjs';
import { t } from '../../i18n.mjs';
import { stoppedTreatment, isWakingQuery } from '../../stopped-treatment.mjs';

// 画面に渡すのは行の識別子と表示用の値だけ。保存内容（秘密情報を含む）は送信関数が閉じ込める。
function describe(command, args) {
  const op = command === 'invoke' ? args.op : command;
  const a = command === 'invoke' ? args.args ?? {} : args;
  if (op === 'setNotifyPc') return { row: Object.keys(a)[0], value: Object.values(a)[0] };
  if (op === 'setNotifyDevice') return { row: a.id, value: !a.muted };
  if (op === 'setPref') return { row: a.key, value: typeof a.value === 'boolean' || a.key === 'locale' ? a.value : undefined };
  if (op === 'settings.set' || op === 'settings.reset') {
    const { key, value } = a;
    if (key === 'shellTool' && value) {
      const agent = Object.keys(value)[0];
      return { row: key + '.' + agent, value: value[agent] === 'ply' };
    }
    if (key === 'voice' || key === 'compaction.auto' || key === 'delegationRouting') {
      const field = a.item ?? Object.keys(value ?? {})[0];
      const part = value?.[field];
      return { row: key + '.' + field, value: part?.enabled ?? part,
        separate: key === 'delegationRouting' && field !== 'enabled' };
    }
    return { row: key, value, separate: key === 'browserSites' };
  }
  // 接続先の既定（このクラウドだけの値）。互換の接続先は id で指すので、アカウントの value とは分けて持つ
  if (op === 'compatEndpointDefault') return { row: 'account', scope: 'host', backend: a.agent, value: a.account, endpoint: a.id };
  if (op === 'setApiKey') return { label: a.label || a.provider || '', addition: !a.id };
  if (op === 'setPlyInstructions' && a.action === 'save' || op === 'context.savePleiadSkill'
    || op === 'savePlyMcp' || op === 'secrets.save') {
    return { label: a.name || a.label || '', addition: !a.id && a.mode !== 'edit'
      && (op !== 'context.savePleiadSkill' || a.on === true) };
  }
  if (op === 'setApiKeyUse') return { row: a.use, value: a.id, separate: true };
  if (typeof a.on === 'boolean' && (a.id || a.name || a.key)) return { row: [a.id ?? a.name ?? a.key, a.agent].filter(Boolean).join('/'), value: a.on };
  return {};
}

function writes(command, args) {
  if (command !== 'invoke') return /^(set|delete|rename|save|remove|revert|resolve|mcpReconnect|compatEndpointDefault$)/.test(command);
  return stoppedTreatment(args.op, args.args) === 'wake' && !isWakingQuery(args.op)
    || ['apiKeys.check', 'compatEndpoints.recheck'].includes(args.op);
}

const unavailable = () => t('app.hostNotice.capacity.title');

/** 設定を離れても残る、接続ごとの待ち行列。起動と送信を分け、起動待ちの先頭も差し替えられるようにする。 */
export function createStoppedSettings({ host, settle, send, reason = unavailable, reconnectForRetry = undefined }) {
  const listeners = new Set();
  const jobs = new Map();
  const reads = new Map();
  let offState;
  let flight;
  let serial = 0;
  let revision = 0;
  let wasStopped = false;
  let snapshot = { revision, jobs: [], reads: new Map(), stopped: false };
  function publish() {
    snapshot = { revision, jobs: [...jobs.values()].map(job => job.view), reads: new Map(reads),
      stopped: host?.state === 'cloud-stopped' || Boolean(flight && host?.state !== 'ready') };
    for (const listener of listeners) listener();
  }
  function sync() {
    // 1 つの行列は最後まで同じホストを受け持つ。画面で選ぶホストが替わっても捨てない
    if (!offState) offState = host?.onState?.(sync);
    if (!host || hostAccessLost(host.state)) {
      flight = null;
      for (const job of jobs.values()) if (!job.started && !job.view.error) fail(job, unavailable());
    }
    if (host?.state === 'cloud-stopped') wasStopped = true;
    if (host?.state === 'ready' && wasStopped) {
      wasStopped = false;
      reads.clear();
      revision++;
    }
    publish();
  }
  function fail(job, message) {
    if (jobs.get(job.key) === job) {
      job.view = { ...job.view, value: undefined, error: message };
      // 追加は行が下書きを持つ。再試行で元の Promise も完了させ、登録後の処理（使い道の保存など）まで続ける。
      if (job.view.addition) {
        job.started = false;
        return;
      }
    }
    job.reject(Object.assign(new Error(message), { settingFailed: true, commandRejected: true }));
  }
  async function drain(token) {
    try {
      if (!hostAccessLost(host.state) && host.state !== 'ready') await settle(host);
    } catch { /* 接続状態で判定する */ }
    if (flight !== token) return;
    if (host.state !== 'ready') {
      for (const job of jobs.values()) if (!job.view.error) fail(job, reason(host));
    } else {
      const versions = new Map();
      while (flight === token) {
        const job = [...jobs.values()].find(item => !item.view.error);
        if (!job) break;
        if (host.state !== 'ready') {
          fail(job, unavailable());
          continue;
        }
        job.started = true;
        try {
          const reply = await job.run(versions);
          if (jobs.get(job.key) === job) jobs.delete(job.key);
          job.resolve(reply);
          if (job.retrying || job.view.addition) revision++;
        } catch {
          fail(job, t('stopped.rejected'));
        }
        publish();
      }
    }
    if (flight === token) {
      flight = null;
      publish();
    }
  }
  function enqueue(key, view, run, retrying = false) {
    const previous = jobs.get(key);
    const promise = new Promise((resolve, reject) => {
      jobs.set(key, { key, view: { ...view, key, retry: () => {
        if (!host) reconnectForRetry?.();
        if (host && jobs.get(key)?.view.error) void enqueue(key, view, run, true).catch(() => {});
      } }, run, resolve, reject, retrying });
    });
    if (previous && !previous.started) previous.resolve(promise);
    if (!flight) {
      flight = {};
      void drain(flight);
    }
    publish();
    return promise;
  }
  const waiting = () => Boolean(flight || host?.state === 'cloud-stopped');
  function refresh(section) {
    if (!waiting()) {
      reads.delete(section);
      revision++;
      publish();
      return Promise.resolve();
    }
    return enqueue('read/' + section, { section, refresh: true }, () => undefined);
  }
  function forSection(section) {
    return async (command, args = {}, options) => {
      const a = command === 'invoke' ? args.args ?? {} : args;
      // 場所を place（フォルダーのパス。共通の範囲は null か 'default'）だけで渡す操作がある
      const folder = a.folder ?? a.cwd ?? (a.place && a.place !== 'default' ? a.place : undefined);
      const scope = JSON.stringify([a.scope ?? a.place, folder, a.backend ?? (command === 'compatEndpointDefault' ? a.agent : undefined)]);
      if (host && (waiting() || jobs.size) && writes(command, args)) {
        const view = describe(command, args);
        const key = JSON.stringify([section, scope, view.row ?? ++serial]);
        const toggle = view.row && typeof a.on === 'boolean' ? () => {
          const patch = { ...a, on: !a.on };
          void forSection(section)(command, command === 'invoke' ? { ...args, args: patch } : patch, options).catch(() => {});
        } : undefined;
        if (!waiting() && !jobs.has(key)) return send(command, args, options);
        return enqueue(key, { backend: a.backend, ...view, section, scope: a.scope ?? view.scope, folder, toggle }, async versions => {
          // 同じ起動待ちに並んだ委譲の差分だけ、直前に自分で保存した版を引き継ぐ。
          const routing = a.key === 'delegationRouting' && a.version;
          const payload = routing && versions.has(scope)
            ? { ...args, args: { ...a, version: versions.get(scope) } } : args;
          const result = await send(command, payload, options);
          if (routing && result?.version) versions.set(scope, result.version);
          return result;
        });
      }
      try {
        const result = await send(command, args, options);
        if (host && host.state !== 'ready' && (result?.lastReadAt || result?.devicesUnknown)) {
          reads.set(section, { at: result.lastReadAt, unknown: result.devicesUnknown });
          publish();
        }
        return result;
      } catch (error) {
        if (isNoHost(error) || error?.code === 'stopped-unavailable') {
          const message = isNoHost(error) ? unavailable() : error.messageKey === 'stopped.background'
            ? t('stopped.background') : t('stopped.unavailable');
          if (section && !writes(command, args)) {
            if (host?.state !== 'ready') {
              const optional = a.key === 'shellTool' || command === 'efforts' || args.op === 'mcp.authStatus';
              // 推論の深さだけが読めないときは、理由をその行に出す
              reads.set(section, { ...reads.get(section), missing: !optional, unknown: optional, message, scope: a.scope, folder,
                item: command === 'efforts' ? 'effort' : undefined });
            }
            publish();
          }
          throw Object.assign(new Error(message), { code: error.code });
        }
        throw error;
      }
    };
  }
  sync();
  function reconnect(next) {
    offState?.();
    offState = null;
    host = next;
    reads.clear();
    revision++;
    sync();
  }
  return { forSection, refresh, sync, reconnect, waiting, dispose: () => offState?.(), getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } };
}
