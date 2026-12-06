// 自動圧縮の入切は、範囲の層に「変えた項目だけ」を置く（全体を写さない）。
//   (a) アカウントで 1 つのエージェントだけ切っても、この PC の層には何も写らず、ほかの項目は今までどおりアカウントに従う
//   (b) この PC で 1 つだけ変えると、その項目だけがこの PC の層に入る（ほかの項目は上の層のまま）
//   (c) ↺（item を付けた reset）は、その層のその項目だけを外す。ほかの項目と上の層の値は変えない
//   (d) settings.get の items は、項目ごとにどの層の値かを返す
//   (e) 同期（アカウントの層を全体で書く）の後も、この PC の層は変わらない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { DEFAULT_COMPACTION_SETTINGS as dflt } from '../../core/compaction-settings.mjs';

export const name = 'compaction-scope-items';
export const title = '自動圧縮の入切は、範囲の層に変えた項目だけを置き、↺ は項目ごとに戻す';

const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));

export default async function (t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-compaction-items-'));
  const server = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake' }, timeoutMs: 30_000 });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const file = path.join(dataDir, 'prefs.json');
  const op = (name, args) => c.cmd('invoke', { op: name, args });
  const set = (value, scope) => op('settings.set', { key: 'compaction.auto', value, scope });
  const reset = (scope, item) => op('settings.reset', { key: 'compaction.auto', scope, ...(item ? { item } : {}) });
  const get = scope => op('settings.get', { key: 'compaction.auto', scope });
  const layers = async () => (await readJson(file)).scopes ?? {};
  const effective = async () => (await c.cmd('prefs')).autoCompaction;
  try {
    // (a) アカウントで claude だけ切る
    await set({ claude: { enabled: false } }, 'account');
    let l = await layers();
    t.ok('アカウントの層には、変えた項目だけが入る', JSON.stringify(l.account?.autoCompaction) === JSON.stringify({ claude: { enabled: false } }), JSON.stringify(l.account));
    t.ok('この PC の層には何も写らない', l.host?.autoCompaction === undefined, JSON.stringify(l.host));
    let eff = await effective();
    t.ok('この PC の効く値はアカウントに従い、切った項目だけが変わる（ほかは既定のまま）', eff.claude.enabled === false && eff.enabled === true && eff.codex.enabled === dflt.codex.enabled, JSON.stringify(eff));

    // (b) この PC で codex だけ切る
    await set({ codex: { enabled: false } }, 'host');
    l = await layers();
    t.ok('この PC の層には、変えた項目（codex）だけが入る', JSON.stringify(l.host?.autoCompaction) === JSON.stringify({ codex: { enabled: false } }), JSON.stringify(l.host));
    t.ok('アカウントの層は変わらない', JSON.stringify(l.account?.autoCompaction) === JSON.stringify({ claude: { enabled: false } }), JSON.stringify(l.account));
    eff = await effective();
    t.ok('効く値: アカウントの claude も、この PC の codex も切れている', eff.claude.enabled === false && eff.codex.enabled === false && eff.enabled === true, JSON.stringify(eff));

    // (d) 項目ごとの出どころ
    const got = await get('host');
    const items = got?.result?.items ?? got?.items;
    t.ok('items は項目ごとにどの層の値かを返す', items?.codex === 'host' && items?.claude === 'account' && (items?.enabled === 'default' || items?.enabled === undefined), JSON.stringify(got));

    // (c) アカウントの値が上にある間、この PC で claude を既定側へ上書きし、↺ で外す
    await set({ claude: { enabled: true } }, 'host');
    eff = await effective();
    l = await layers();
    t.ok('この PC で上書きした項目は、アカウントの値より優先される', eff.claude.enabled === true && l.host.autoCompaction.claude?.enabled === true, JSON.stringify([eff.claude, l.host]));
    await reset('host', 'claude');
    l = await layers();
    eff = await effective();
    t.ok('↺ はその項目だけを外し、ほかの項目（codex）は残る', JSON.stringify(l.host?.autoCompaction) === JSON.stringify({ codex: { enabled: false } }), JSON.stringify(l.host));
    t.ok('外した項目はアカウントの値に戻る（墓標を残さない）', eff.claude.enabled === false && eff.codex.enabled === false, JSON.stringify(eff));
    await reset('host', 'codex');
    l = await layers();
    eff = await effective();
    t.ok('最後の項目を外すと、この PC の圧縮の層は無くなる', l.host?.autoCompaction === undefined &&eff.codex.enabled === dflt.codex.enabled && eff.claude.enabled === false, JSON.stringify([l.host, eff]));

    // (e) アカウントを全体で書き直す（同期）。この PC の層は変わらない
    await set({ codex: { enabled: false } }, 'host');
    await set({ enabled: true, claude: { enabled: true }, codex: { enabled: true } }, 'account');
    l = await layers();
    t.ok('アカウントの変更はこの PC の層を動かさない', JSON.stringify(l.host?.autoCompaction) === JSON.stringify({ codex: { enabled: false } }), JSON.stringify(l.host));
    eff = await effective();
    t.ok('この PC で切った項目だけが、アカウントの入れ直し後も切れたまま', eff.codex.enabled === false && eff.claude.enabled === true, JSON.stringify(eff));
  } finally { c.close(); await server.stop(); }
}
