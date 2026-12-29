import { createHostConnections } from '../../web/host-connection.mjs';
import { createSettingsTargets } from '../../web/ui/data/settings-target.mjs';
import { createSettingsConnection } from '../../web/ui/data/settings-connection.mjs';

export const name = 'settings-target';
export const title = '設定の宛先と返事、変更の知らせをホストごとに分ける';

function link() {
  const listeners = new Set();
  return {
    state: 'ready',
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    emit(type) { for (const fn of listeners) fn({ kind: 'event', event: { type } }, 1); },
    size: () => listeners.size,
  };
}

export default async function (t) {
  const a = 'a'.repeat(26), b = 'b'.repeat(26);
  const hosts = { [a]: link(), [b]: link() };
  const sent = [];
  let own;
  const reply = Promise.withResolvers();
  const store = { invalidate() {} };
  const connection = createSettingsConnection({
    hostConnections: { hostConnection: id => hosts[id] }, ownHostId: () => own,
    accounts: { accounts: store, endpoints: store, claude: store },
    transport: { ...hosts[a], request(command, args) {
      sent.push(args.hostId);
      return command === 'prefs' ? reply.promise : Promise.resolve();
    } },
  });
  const request = connection.requestFor('input');
  const code = error => error.code;
  t.ok('宛先が無ければ送らない', await request('setPref').catch(code) === 'NO_HOST' && !sent.length);
  own = a;
  const old = request('prefs');
  const target = connection.settingsTarget(b);
  t.ok('宛先を用意しただけでは読まない', !hosts[b].size() && target === connection.settingsTarget(b));
  const events = [];
  connection.subscribe(event => events.push(event.type));
  connection.chooseHost(b);
  await request('setPref', { hostId: a, key: 'x', value: true });
  await target.invoke('settings.get');
  t.ok('この PC と選んだホストへ送る', sent.join() === [a, b, b].join());
  const types = ['settingsChanged', 'secretsChanged', 'agentAccountsChanged', 'compatEndpointsChanged'];
  for (const type of types) { hosts[a].emit(type); hosts[b].emit(type); }
  hosts[b].emit('rowsChanged');
  t.ok('選んだホストの設定だけを受け取る', events.join() === types.join());
  connection.chooseHost();
  reply.resolve({});
  t.ok('元の画面に戻っても以前の返事を反映しない', await old.catch(code) === 'SETTINGS_HOST_CHANGED');
  t.ok('離れたホストの購読を外す', !hosts[b].size());
  connection.dispose();
  t.ok('購読を残さない', !hosts[a].size());

  const plus = { ...link(), status: { state: 'cloud-stopped', host: { id: b, kind: 'cloud' } },
    subscribeStatus: () => () => {} };
  const hostConnections = createHostConnections({ local: plus, plus });
  const wake = Promise.withResolvers();
  const pool = createSettingsTargets({ hostConnections, settle: () => wake.promise, send: () => sent.push(b) });
  const cloud = pool.settingsTarget(b);
  const save = cloud.request('setPref', { key: 'enabled', value: true }).catch(() => false);
  hostConnections.closeHost(b);
  t.ok('登録を外した時点で失敗として残す', Boolean(cloud.pending.getSnapshot().jobs[0]?.error));
  wake.resolve();
  await save;
  cloud.pending.getSnapshot().jobs[0]?.retry();
  t.ok('削除したホストに再送しない', sent.length === 3 && pool.pendingCounts().total === 1);
  pool.dispose();
}
