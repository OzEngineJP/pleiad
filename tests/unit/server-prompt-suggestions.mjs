// 次の発言の候補と、入力欄の ↑ の呼び出しをサーバー越しに（fake バックエンド。LLM は呼ばない）。
//   - ターンが成功で終わると、候補を作って promptSuggestion の出来事で流す（fake は要約の最後の「suggest:<文>」を返す）
//   - 候補が無ければ（null）流さない
//   - 設定 composer.suggestions をオフにすると作らない。composer.historyRecall と並んで設定の一覧にあり、既定はどちらもオン
//   - sessions.sentMessages: 指定の会話の送信済みのメッセージを先に、新しい順に返す
//   - 画面の配線（client.mjs）: 出来事を受ける・送ったら捨てる・↑ の呼び出しと候補をキーに足す・設定 › 入力のページ
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import * as P from '../../core/protocol.mjs';
import { settingsPages } from '../../web/frame-settings.mjs';
import { readClient } from '../lib/cut-source.mjs';

export const name = 'server-prompt-suggestions';
export const title = '次の発言の候補（ターンの後に作って流す・オフなら作らない）と、送信済みのメッセージの呼び出し（sessions.sentMessages）';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

export default async function (t) {
  t.ok('promptSuggestion は EVENTS に登録されている', P.EVENTS.has('promptSuggestion'));
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-prompt-suggestions-'));
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-prompt-suggestions-work-'));
  const server = await startServer({ env: { AGENT_HOST_BACKENDS: 'fake' }, dataDir: scratch });
  const c = await open({ port: server.port, token: server.token });
  try {
    const recall = await c.cmd('invoke', { op: 'settings.get', args: { key: 'composer.historyRecall' } });
    const suggest = await c.cmd('invoke', { op: 'settings.get', args: { key: 'composer.suggestions' } });
    t.ok('設定の一覧に ↑ の呼び出しと候補があり、既定はどちらもオン', recall.value === true && recall.default === true && suggest.default === true, JSON.stringify({ recall, suggest }));
    // 試験のサーバーは候補を止めて起動する（tests/lib/server.mjs）。ここでオンにする
    t.ok('試験のサーバーは候補を止めて起動している', suggest.value === false);
    await c.cmd('setPref', { key: 'composer.suggestions', value: true });

    const first = await c.runTurn({ cwd: work, prompt: 'echo:直しました suggest:テストを流して' }, { ms: 20_000 });
    const sessionId = first.sessionId;
    t.ok('ターンが成功で終わる', first.outcome === 'ok' && Boolean(sessionId), JSON.stringify(first.outcome));
    const hit = await c.waitFor((e) => e.type === 'promptSuggestion' && e.sessionId === sessionId, { ms: 10_000 }).catch(() => null);
    t.ok('ターンの後に候補を作って流す', hit?.text === 'テストを流して', JSON.stringify(hit));

    let from = c.mark();
    const plain = await c.runTurn({ sessionId, prompt: 'echo:候補なし' }, { ms: 20_000 });
    await sleep(800);
    t.ok('候補が無ければ流さない', plain.outcome === 'ok' && !c.since(from).some((e) => e.type === 'promptSuggestion'));

    await c.cmd('setPref', { key: 'composer.suggestions', value: false });
    t.ok('設定でオフにできる（prefs の composerSuggestions）', (await c.cmd('invoke', { op: 'settings.get', args: { key: 'composer.suggestions' } })).value === false);
    from = c.mark();
    const off = await c.runTurn({ sessionId, prompt: 'echo:オフ suggest:出ないはず' }, { ms: 20_000 });
    await sleep(800);
    t.ok('オフの間は作らない', off.outcome === 'ok' && !c.since(from).some((e) => e.type === 'promptSuggestion'));
    await c.cmd('setPref', { key: 'composer.suggestions', value: true });
    await c.cmd('setPref', { key: 'composer.historyRecall', value: false });
    t.ok('↑ の呼び出しもオフにできる（prefs の composerHistoryRecall）', (await c.cmd('prefs')).composerHistoryRecall === false);

    // 送信済みのメッセージ（検索の写しはターンの終わりに裏で読み直す。追いつくまで待つ）
    let items = [];
    for (let i = 0; i < 60; i++) {
      items = (await c.cmd('invoke', { op: 'sessions.sentMessages', args: { sessionId } })).items;
      if (items.length >= 3) break;
      await sleep(100);
    }
    const texts = items.map((r) => r.text);
    t.ok('sessions.sentMessages は送信済みのメッセージを新しい順に返す', JSON.stringify(texts.slice(0, 3)) === JSON.stringify(['echo:オフ suggest:出ないはず', 'echo:候補なし', 'echo:直しました suggest:テストを流して']), JSON.stringify(texts));
    t.ok('会話の id と時刻を添える', items.every((r) => r.sessionId === sessionId && typeof r.at === 'string'));
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }

  // OpenCode has no native suggestion notification. Verify the covered path uses an isolated,
  // read-only session, emits a suggestion, and removes that temporary history afterwards.
  const opencodeScratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-prompt-suggestions-opencode-'));
  const opencodeData = path.join(opencodeScratch, 'opencode-data');
  const opencodeConfig = path.join(opencodeScratch, 'opencode-config');
  const opencodeState = path.join(opencodeScratch, 'opencode-state');
  const opencodeLog = path.join(opencodeScratch, 'opencode.log');
  const opencodeServer = await startServer({ env: {
    AGENT_HOST_BACKENDS: 'opencode',
    AGENT_HOST_OPENCODE_BIN: `node "${path.resolve('tests/lib/fake-opencode.mjs')}"`,
    XDG_DATA_HOME: opencodeData, XDG_CONFIG_HOME: opencodeConfig, XDG_STATE_HOME: path.join(opencodeScratch, 'opencode-state-home'),
    FAKE_OPENCODE_STATE_DIR: opencodeState, FAKE_OPENCODE_LOG: opencodeLog,
  }, dataDir: path.join(opencodeScratch, 'pleiad-data') });
  const oc = await open({ port: opencodeServer.port, token: opencodeServer.token });
  try {
    await oc.cmd('setPref', { key: 'composer.suggestions', value: true });
    const turn = await oc.runTurn({ cwd: opencodeScratch, prompt: '終わりました' }, { ms: 20_000 });
    const suggestion = await oc.waitFor(e => e.type === 'promptSuggestion' && e.sessionId === turn.sessionId, { ms: 10_000 }).catch(() => null);
    const saved = JSON.parse(await fs.readFile(path.join(opencodeState, 'sessions.json'), 'utf8'));
    const log = String(await fs.readFile(opencodeLog, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const suggestionSession = log.find(row => row.event === 'turn' && row.user.includes('This is an app-generated request'))?.session;
    // OpenCode は使い捨て DB の内部呼出しで候補を作る。本体の会話の置き場には元の会話だけが残る（Issue #180）
    t.ok('OpenCode は分離した内部呼出しで候補を作り、本体の会話一覧に残さない',
      turn.outcome === 'ok' && suggestion?.text === 'テストを流して'
      && Object.keys(saved).length === 1 && Object.hasOwn(saved, turn.sessionId)
      && Boolean(suggestionSession) && suggestionSession !== turn.sessionId && !Object.hasOwn(saved, suggestionSession),
      JSON.stringify({ outcome: turn.outcome, suggestion, sessions: Object.keys(saved).length, suggestionSession, log: log.map(row => ({ event: row.event, session: row.session, user: row.user?.slice(0, 70) })) }));
    const announced = (await oc.cmd('backends')).find((b) => b.id === 'opencode');
    t.ok('候補を出せる印（promptSuggestions: covered・internalCall: isolated）を持つ',
      announced?.suggestionsStopped === false && announced?.capabilities?.promptSuggestions === true && announced?.capabilities?.internalCall === 'isolated', JSON.stringify(announced));
  } finally {
    oc.close(); await opencodeServer.stop();
    const { stopOpencodeServer } = await import('../../core/backends/opencode.mjs');
    await stopOpencodeServer().catch(() => {});
    await fs.rm(opencodeScratch, { recursive: true, force: true }).catch(() => {});
  }

  // ---- 画面の配線
  const client = readClient();
  const composer = read('web/composer/main-composer.mjs');
  const delivery = read('web/composer/chat-delivery.mjs');
  const shell = read('web/composer/chat-shell.mjs');
  const writes = read('web/ui/data/conversation-writes.mjs');
  t.ok('画面は promptSuggestion を会話ごとに覚え、開いている会話なら出す', client.includes("ev.type === 'promptSuggestion'") && composer.includes('suggestions.set(ev.sessionId, ev.text)'));
  t.ok('送ったら候補を捨て、↑ の並びは読み直さず送った文を足す（読み直しは送信の準備と取り合う）',
    /const sent = ports\.noteSent\(id, draft\?\.text \?\? text\);\s*if \(ports\.current === id\) \{[^}]*chatRecall\.sent\(sent\);\s*\}\s*ports\.dropSuggestion\(id\);/.test(delivery)
    && shell.includes('chatRecall.sent(ports.noteSent(sessionId, command, true));') && (writes.match(/chatRecall\.reset\(\)/g) ?? []).length === 1 && !/chatRecall\.reset\(\)/.test(client));
  t.ok('候補の Tab と ↑ の呼び出しは、`!`・「/」の候補の後にキーを取る', composer.includes('(e) => ports.slashSkills.keydown(e), (e) => chatSuggestion.keydown(e), (e) => chatRecall.keydown(e)'));
  t.ok('Esc で消した候補は、会話ごとの候補からも捨てる（次の返答まで出さない）', composer.includes('dismiss: () => suggestions.delete(ports.current)'));
  t.ok('タッチの履歴のボタンは、候補のボタンが出ている間は譲り、候補の出し入れのたびに決め直す', composer.includes('covered: () => chatSuggestion.visible') && composer.includes('painted: () => chatRecall.refresh()'));
  // 会話を選ぶ関数は web/ui/data/conversation-writes.mjs へ移った（入口の分割）
  const select = writes.slice(writes.indexOf('async function select('), writes.indexOf('function canEditDraft('));
  t.ok('会話を替える前に、呼び出し中なら下書きへ戻してから保存する',
    select.length > 0 && /chatRecall\.release\(\);[\s\S]*?if \(!fresh\) ports\.saveDraft\(\)[\s\S]*?state\.current = id;/.test(select));
  t.ok('共通設定の「入力」から入力欄の設定を開ける',
    settingsPages.some(([page, tab, panel]) => page === 'input' && tab === 'inputTab' && panel === 'inputPanel') &&
    read('web/ui/frame/desktopSettings.tsx').includes("import('./settings/InputSettings')"));
}
