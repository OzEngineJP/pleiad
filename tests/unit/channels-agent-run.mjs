import { waitFor } from '@testing-library/dom';
import { withChannel, withPage } from '../lib/channels-page.mjs';
// bot の画面の「どのエージェント・モデルで動いているか」（web/channels/agent-run.mjs。承認済み 2026-12-01）。
// 読み先（会話の行 → 最後の返答の記録 → bot の定義）・返答の頭・上限の切り替えの知らせの文・入力欄の読むだけの札・配線。
// 画面（1280 / 360 / ダーク）は tests/browser/channels-agent-run.cjs と目視（temporary/mockups/bot-agent-usage-impl/）。
import enChannels from '../../web/locales/en/channels.json' with { type: 'json' };
import { N, installDomStub } from '../lib/dom-stub.mjs';
import { t as tr } from '../../web/i18n.mjs';
import {
  sessionRun, turnRun, botRun, liveRun, postRun, usageArg, runModelLabel, postModelLabel,
  runVocab, backendLabelOf, paintRunChip, openBotRun, noticeParts, noticeText, noticeNodes,
} from '../../web/channels/agent-run.mjs';

export const name = 'channels-agent-run';
export const title = 'bot の画面のエージェント・モデル: 読み先（会話の行→返答の記録→定義）・返答の頭・上限の切り替えの文・読むだけの札・配線';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const json = (v) => JSON.stringify(v);

export default async function (t) {
  // ---- 会話の行（チャットの入力欄と同じ読み方: 予約があれば次のターンの先）
  const row = { id: 's1', backend: 'claude', model: 'claude-opus-5-5', claudeAccount: 'work', compatEndpoint: '' };
  t.ok('会話の行: エージェント・アカウント・モデルを読む', json(sessionRun(row)) === json({ backend: 'claude', account: 'work', endpoint: '', model: 'claude-opus-5-5' }), json(sessionRun(row)));
  t.ok('会話が無い・エージェントが空なら null', sessionRun(null) === null && sessionRun({}) === null);
  t.ok('予約のモデルが先（同じエージェントならアカウントは引き継ぐ）', json(sessionRun({ ...row, nextSettings: { model: 'claude-sonnet-5-5' } })) === json({ backend: 'claude', account: 'work', endpoint: '', model: 'claude-sonnet-5-5' }));
  t.ok('予約の model: "" は「既定に従う」（前のモデルを残さない）', sessionRun({ ...row, nextSettings: { model: '' } }).model === '');
  const moved = sessionRun({ ...row, nextSettings: { backend: 'codex', model: 'gpt-5' } });
  t.ok('エージェントが替わる予約は、前のアカウント・接続先を引き継がない', moved.backend === 'codex' && moved.account === '' && moved.endpoint === '' && moved.model === 'gpt-5', json(moved));
  t.ok('互換の接続先の会話はアカウントを持たない（サーバーは接続先を先に見る）', json(sessionRun({ ...row, backend: 'claude', compatEndpoint: 'http://x' })) === json({ backend: 'claude', account: '', endpoint: 'http://x', model: 'claude-opus-5-5' }));

  // ---- 返答の記録・bot の定義
  t.ok('返答の記録: backend・model・account。backend が無ければ null（古い投稿）', json(turnRun({ turn: { botId: 'b', backend: 'codex', model: 'gpt-5', account: 'a' } })) === json({ backend: 'codex', account: 'a', endpoint: '', model: 'gpt-5' })
    && turnRun({ turn: { botId: 'b', sessionId: 's' } }) === null && turnRun({}) === null);
  const bot = { id: 'b_owl', name: 'Owl', backend: 'claude', model: 'claude-opus-5-5', account: 'work', endpoint: '' };
  t.ok('bot の定義: エンドポイントがあればアカウントは空', json(botRun(bot)) === json({ backend: 'claude', account: 'work', endpoint: '', model: 'claude-opus-5-5' })
    && botRun({ ...bot, endpoint: 'http://x' }).account === '' && botRun({ id: 'b' }) === null && botRun(null) === null);

  // ---- 使用量の札・入力欄の札が読む run（会話の行 → 最後の返答の記録 → 定義）
  const limited = { id: 'p1', author: { kind: 'bot', botId: 'b_owl' }, turn: { botId: 'b_owl', sessionId: 's1', backend: 'claude', model: 'claude-opus-5-5' } };
  const second = { id: 'p2', author: { kind: 'bot', botId: 'b_owl' }, turn: { botId: 'b_owl', sessionId: 's1', backend: 'codex', model: 'gpt-5' } };
  const switchedRow = { ...row, backend: 'codex', model: 'gpt-5', claudeAccount: '' };
  t.ok('会話の行があれば、それが先（定義の 1 番目の候補ではなく、実際に動いている先。承認済みのバグ修正）', liveRun({ bot, row: switchedRow, posts: [limited] }).backend === 'codex');
  t.ok('会話の行が無ければ、最後の返答の記録（上限で替わった後の返答）', liveRun({ bot, row: null, posts: [limited, second] }).backend === 'codex');
  t.ok('返答の記録も無ければ bot の定義', liveRun({ bot, row: null, posts: [] }).backend === 'claude' && liveRun({ bot, posts: [{ id: 'h', author: { kind: 'human' } }] }).backend === 'claude');
  t.ok('ほかの bot の返答・消した返答・記録の無い返答は読まない', liveRun({ bot, posts: [second, { ...limited, turn: { ...limited.turn, botId: 'b_other', backend: 'grok' } }] }).backend === 'codex'
    && liveRun({ bot, posts: [limited, { ...second, deletedAt: 5 }] }).backend === 'claude' && liveRun({ bot, posts: [limited, { ...second, turn: { botId: 'b_owl', sessionId: 's' } }] }).backend === 'claude');
  t.ok('bot が無ければ null', liveRun({ bot: null, row }) === null);

  // ---- 返答 1 件の run（その返答の記録 → 会話の行 → 定義。古い投稿のため）
  t.ok('返答の記録が先（あとで会話の設定が替わっても、書いたときの先のまま）', postRun(limited, { row: switchedRow, bot }).backend === 'claude' && postRun(second, { row, bot }).backend === 'codex');
  t.ok('記録の無い古い投稿は会話の行 → 定義', postRun({ turn: { botId: 'b_owl', sessionId: 's1' } }, { row: switchedRow, bot }).backend === 'codex'
    && postRun({ turn: { botId: 'b_owl', sessionId: 's1' } }, { row: null, bot }).backend === 'claude' && postRun({}, {}) === null);

  // ---- 使用量の札へ渡す形
  const models = { '': { label: '既定', resolvesTo: 'claude-opus-5-5' }, 'claude-opus-5-5': { label: 'Opus 5.5' }, 'claude-sonnet-5-5': { label: 'Sonnet 5.5' } };
  t.ok('使用量の札へ: run が無ければ空（札を隠す）。あれば 4 つの値（models は一覧があるときだけ）', json(usageArg(null)) === '{}'
    && json(usageArg(botRun(bot))) === json({ backend: 'claude', account: 'work', endpoint: '', model: 'claude-opus-5-5' })
    && usageArg(botRun(bot), models).models === models);

  // ---- モデルの表示名・返答の頭に添えるモデル（既定と違うときだけ）
  const opus = { backend: 'claude', account: '', endpoint: '', model: 'claude-opus-5-5' }, sonnet = { ...opus, model: 'claude-sonnet-5-5' }, dflt = { ...opus, model: '' };
  t.ok('モデルの表示名: 一覧の名前・一覧が無ければ Claude の id を読む・"" は既定が当たる先の名前', runModelLabel(sonnet, models) === 'Sonnet 5.5' && runModelLabel(sonnet, null) === 'Sonnet 5.5'
    && runModelLabel(dflt, models) === 'Opus 5.5' && runModelLabel(dflt, null) === '' && runModelLabel(null, models) === '');
  t.ok('互換の接続先のモデルは一覧を引かず、接続先のモデル名（無ければエージェントの名前）', runModelLabel({ ...opus, endpoint: 'http://x', model: 'glm-4.6' }, models, 'Claude') === 'glm-4.6'
    && runModelLabel({ ...opus, endpoint: 'http://x', model: '' }, models, 'Claude') === 'Claude');
  t.ok('返答の頭のモデル: 既定と同じなら出さない・違えば名前・モデルが無ければ出さない', postModelLabel(opus, models) === '' && postModelLabel(sonnet, models) === 'Sonnet 5.5'
    && postModelLabel(dflt, models) === '' && postModelLabel(sonnet, null) === 'Sonnet 5.5' && postModelLabel({ ...sonnet, endpoint: 'http://x' }, models) === '');

  // ---- モデルの一覧（実際に動いているエージェント・アカウントごとに 1 度だけ取る）
  const calls = [];
  let reply = () => Promise.resolve(models);
  const host = { state: { backends: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }] }, loadModels: (a) => { calls.push(a); return reply(a); } };
  const vocab = runVocab(host);
  t.ok('同じ host には同じ部品（札・返答の頭・知らせで一覧を分け合う）', runVocab(host) === vocab);
  let changed = 0;
  vocab.onChange(() => changed++);
  t.ok('最初は一覧が無い（null）', vocab.models(opus) === null);
  vocab.want(opus); vocab.want(opus);
  await tick();
  t.ok('取れたら覚え、onChange へ知らせる。同じ鍵で重ねて取らない', vocab.models(opus) === models && changed === 1 && calls.length === 1 && json(calls[0]) === json({ backend: 'claude' }), json(calls));
  vocab.want(opus);
  t.ok('覚えていれば取り直さない', calls.length === 1);
  vocab.want({ ...opus, account: 'work' }); await tick();
  t.ok('アカウントが違えば別の鍵（account を添えて取る）', calls.length === 2 && json(calls[1]) === json({ backend: 'claude', account: 'work' }));
  vocab.want({ ...opus, endpoint: 'http://x' });
  t.ok('互換の接続先は一覧を持たない（取りに行かない）', calls.length === 2 && vocab.models({ ...opus, endpoint: 'http://x' }) === null);
  reply = () => Promise.reject(new Error('offline'));
  const codex = { backend: 'codex', account: '', endpoint: '', model: 'gpt-5' };
  vocab.want(codex); await tick(); vocab.want(codex); await tick();
  t.ok('取れなかったら null のまま・15 秒は取り直さない', vocab.models(codex) === null && calls.length === 3 && changed === 2, `${calls.length} ${changed}`);
  t.ok('エージェントの名前は host の一覧から（無ければ id）', backendLabelOf(host, 'codex') === 'Codex' && backendLabelOf(host, 'unknown') === 'unknown' && backendLabelOf({}, 'x') === 'x');

  // ---- 上限の切り替えの知らせ（チャットの設定の跡と同じ文型。値はロゴつきの太字）
  const label = (id) => backendLabelOf(host, id);
  const modelsOf = (run) => (run.backend === 'claude' ? models : null);
  const sw = noticeParts({ kind: 'limitSwitched', botId: 'b_owl', from: { backend: 'claude', model: 'claude-opus-5-5' }, to: { backend: 'codex', model: 'gpt-5' } }, { botName: 'Owl', modelsOf, backendLabel: label });
  t.ok('切り替えの文: 「使用量の上限のため {{from}} から {{to}} に切り替えました」（値はモデルの名前）', noticeText(sw.parts) === '使用量の上限のため Opus 5.5 から gpt-5 に切り替えました', noticeText(sw.parts));
  t.ok('値は { logo, value }・地の文は文字列', sw.parts.filter((p) => typeof p !== 'string').map((p) => `${p.logo}:${p.value}`).join() === 'claude:Opus 5.5,codex:gpt-5' && sw.kind === 'limitSwitched');
  const from = { backend: 'claude', model: 'claude-opus-5-5', account: 'a', accountLabel: 'A' };
  for (const [to, expected] of [
    [{ ...from, account: 'b', accountLabel: 'B' }, 'Opus 5.5（A） から Opus 5.5（B）'],
    [{ backend: 'claude', model: from.model }, 'Opus 5.5（A） から Opus 5.5（既定）'],
    [{ backend: 'claude', model: 'other', account: 'b' }, 'Opus 5.5 から other'],
    [{ backend: 'codex', model: from.model }, 'Opus 5.5 から Opus 5.5'],
  ]) {
    const result = noticeParts({ kind: 'limitSwitched', from, to }, { modelsOf, backendLabel: label });
    t.ok('切り替えの文: ' + expected, noticeText(result.parts) === '使用量の上限のため ' + expected + ' に切り替えました', noticeText(result.parts));
  }
  const noModel = noticeParts({ kind: 'limitSwitched', from: { backend: 'claude' }, to: { backend: 'codex' } }, { modelsOf, backendLabel: label });
  t.ok('モデルが無い側はエージェントの名前', noticeText(noModel.parts) === '使用量の上限のため Claude Code から Codex に切り替えました', noticeText(noModel.parts));
  const stopped = noticeParts({ kind: 'limitStopped', botId: 'b_owl', from: { backend: 'claude', model: 'claude-opus-5-5' }, to: { backend: 'codex', model: 'gpt-5' } }, { botName: 'Owl', modelsOf, backendLabel: label });
  t.ok('止めた知らせ: 止めた側と、次から使う側の名前が入る（止めた側は常にエージェントの名前）', noticeText(stopped.parts) === 'Owl は Claude Code の使用量の上限に達したため、この応答を止めました。次の応答から gpt-5 を使います。', noticeText(stopped.parts));
  // ログイン切れで切り替えた知らせ: 記録の reason（login_expired）と loginExpired.name を読んで、理由と切れた接続先の名前を出す
  const authFrom = { backend: 'claude', model: 'claude-opus-5-5', account: 'acct_a', accountLabel: 'private' };
  const authNotice = { kind: 'limitSwitched', botId: 'b_owl', from: authFrom, to: { ...authFrom, account: 'acct_b', accountLabel: '仕事' }, reason: 'login_expired', loginExpired: { backend: 'claude', account: 'acct_a', name: 'private' } };
  const authSw = noticeParts(authNotice, { botName: 'Owl', modelsOf, backendLabel: label });
  t.ok('ログイン切れの切り替えの文: 「ログインが切れたため Opus 5.5（private） から Opus 5.5（仕事） に切り替えました」（同じモデルでアカウントだけ替わったときは名前を添える）',
    noticeText(authSw.parts) === 'ログインが切れたため Opus 5.5（private） から Opus 5.5（仕事） に切り替えました' && authSw.kind === 'limitSwitched', noticeText(authSw.parts));
  const authStop = noticeParts({ kind: 'limitStopped', botId: 'b_owl', from: { backend: 'claude', model: 'claude-opus-5-5', account: 'acct_a' }, to: { backend: 'codex', model: 'gpt-5' }, reason: 'login_expired', loginExpired: { backend: 'claude', account: 'acct_a', name: 'private' } }, { botName: 'Owl', modelsOf, backendLabel: label });
  t.ok('ログイン切れで止めた知らせ: 切れた接続先の名前と、次に使う側の名前が入る',
    noticeText(authStop.parts) === 'Owl は接続先「private」のログインが切れたため、この応答を止めました。次の応答から gpt-5 を使います。', noticeText(authStop.parts));
  t.ok('ログイン切れの失敗の知らせ（from/to を持たない kind: loginExpired）は null（本文をそのまま出す）',
    noticeParts({ kind: 'loginExpired', botId: 'b_owl', loginExpired: { backend: 'claude', account: 'acct_a', name: 'private' } }, { botName: 'Owl', modelsOf, backendLabel: label }) === null);
  t.ok('記録が読めない知らせは null（今までの本文を出す）', noticeParts({ kind: 'limitSwitched', from: { backend: 'claude' } }, { backendLabel: label }) === null && noticeParts(null, { backendLabel: label }) === null);
  t.ok('文言は channels の辞書（ja・en とも）にある', ['limitSwitched', 'limitStopped', 'limitSwitchedAuth', 'limitStoppedAuth', 'chip', 'chipLoading', 'post'].every((k) => tr(`channels:agentRun.${k}`, { from: 'a', to: 'b', bot: 'c', name: 'd', backend: 'e', model: 'f' }) !== `channels:agentRun.${k}`)
    && ['limitSwitched', 'limitStopped', 'limitSwitchedAuth', 'limitStoppedAuth', 'chip', 'chipLoading', 'post'].every((k) => enChannels.agentRun?.[k]));

  // ---- 描画（DOM の代役）
  const prevDoc = globalThis.document, prevLoc = globalThis.location;
  try {
    installDomStub();
    const chip = new N('button'); chip.hidden = true;
    const ctxBot = { id: 'b_owl', name: 'Owl' };
    paintRunChip(chip, { bot: ctxBot, run: sonnet, models, backendLabel: 'Claude Code' });
    t.ok('入力欄の札: ロゴ + モデルの名前。▾ は無い・押せる（button）', chip.hidden === false && chip.querySelector('.v')?.textContent === 'Sonnet 5.5' && !chip.querySelector('.caret') && !chip.outerHTML.includes('▾'), chip.outerHTML);
    t.ok('札の title・aria-label は「Owl は今 Claude Code · Sonnet 5.5 で動いています。押すと bot のページの「動かし方」を開きます」', chip.attrs.title === 'Owl は今 Claude Code · Sonnet 5.5 で動いています。押すと bot のページの「動かし方」を開きます' && chip.attrs['aria-label'] === chip.attrs.title, chip.attrs.title);
    t.ok('ポップアップは持たない（aria-controls・aria-expanded を付けない）', !chip.hasAttribute('aria-controls') && !chip.hasAttribute('aria-expanded'));
    paintRunChip(chip, { bot: ctxBot, run: sonnet, models: null, backendLabel: 'Claude Code' });
    t.ok('モデルを指定していれば、一覧が無くても Claude の id から名前を読み、取得中の印は出さない', chip.querySelector('.mn')?.textContent === 'Sonnet 5.5' && !chip.classList.contains('checking') && !chip.hasAttribute('aria-busy'));
    paintRunChip(chip, { bot: ctxBot, run: dflt, models: null, backendLabel: 'Claude Code' });
    t.ok('既定のモデルは一覧が来るまで … ・取得中', chip.querySelector('.mn')?.textContent === '…' && chip.classList.contains('checking') && chip.attrs['aria-busy'] === 'true');
    paintRunChip(chip, { bot: ctxBot, run: dflt, models, backendLabel: 'Claude Code' });
    t.ok('一覧が来たら既定が当たる先の名前に・取得中の印が外れる', chip.querySelector('.mn')?.textContent === 'Opus 5.5' && !chip.classList.contains('checking') && !chip.hasAttribute('aria-busy'));
    paintRunChip(chip, { bot: ctxBot, run: { ...opus, endpoint: 'http://x', model: 'glm-4.6' }, models: null, backendLabel: 'Claude Code' });
    t.ok('互換の接続先: ◇ とモデル名', chip.querySelector('.compat-mark')?.textContent === '◇' && chip.querySelector('.mn')?.textContent === 'glm-4.6');
    paintRunChip(chip, { bot: ctxBot, run: null, models: null, backendLabel: '' });
    t.ok('run が無ければ札ごと隠す（会話も定義も届かないとき）', chip.hidden === true && chip.children.length === 0);
    paintRunChip(chip, { bot: null, run: opus, models, backendLabel: '' });
    t.ok('bot が無ければ札ごと隠す', chip.hidden === true);

    const nodes = noticeNodes(sw.parts);
    const holder = new N('span'); holder.append(...nodes);
    t.ok('知らせの要素: 地の文はテキスト・値は <b class="st-v">（ロゴ + 名前）', holder.querySelectorAll('.st-v').length === 2 && holder.textContent.replaceAll('◇', '') === '使用量の上限のため Opus 5.5 から gpt-5 に切り替えました' && holder.querySelectorAll('.row-be').length === 2, holder.outerHTML);
    t.ok('ロゴは飾り（読み上げない: aria-hidden・名前も役割も持たない）', holder.querySelectorAll('.row-be').every((n) => n.attrs['aria-hidden'] === 'true' && !n.hasAttribute('aria-label') && !n.hasAttribute('role') && !n.hasAttribute('title')), holder.outerHTML);
  } finally {
    globalThis.document = prevDoc; globalThis.location = prevLoc;
  }

  // ---- bot のページへ（host.navigate は kind と id しか運ばないので、一度だけの印を host に置く）
  const nav = [], h = { navigate: (v) => nav.push(v) };
  openBotRun(h, 'b_owl');
  t.ok('「動かし方」を開く: botFocus を置いてから bot のページへ移る', json(h.botFocus) === json({ botId: 'b_owl', section: 'run' }) && json(nav) === json([{ kind: 'bot', id: 'b_owl' }]));

  await withChannel(({ composers }) => {
    const post = document.querySelector('#chFeed [data-post-id="p2"]');
    t.ok('返答の頭には定義より実行時のモデルを優先する', post?.querySelector('.post-model')?.textContent.includes('gpt-5'));
    t.ok('削除された bot のスレッドは読むだけ', composers[1].view.input.disabled);
  }, { bots: [bot], posts: [{ ...second, text: 'reply', at: 100 }],
    thread: { sessions: { gone: 'old' }, deletedBot: { id: 'gone', name: 'Gone' } } });

  await withChannel(({ host }) => {
    const visits = [];
    host.navigateHere = view => visits.push(view);
    const notice = document.querySelector('[data-post-id="missing"]');
    const choose = notice?.querySelector('.post-acts button');
    choose?.click();
    t.ok('使える候補がない理由と、投稿したホストの動かし方を開くボタンを出す',
      notice?.querySelector('.post-state.waiting')?.textContent.includes('使える候補') &&
      choose?.textContent === tr('channels:bot.hosts.choose') && visits[0]?.id === 'owl' && host.botFocus?.section === 'run');
  }, { posts: [{ id: 'P', author: { kind: 'human' }, at: 90, text: '@Owl' }, { id: 'missing', threadId: 'P', author: { kind: 'system' }, at: 100, text: 'Owl はこのホストで使える候補がありません。',
    notice: { kind: 'noCandidate', botId: 'owl' } }] });

  const threadUsage = [];
  await withChannel(async ({ composers, host, pane }) => {
    const visits = [];
    host.navigateHere = view => visits.push(view);
    const chip = composers[1].view.work.runChip;
    host.state.sessions = [{ ...switchedRow, sessionId: 's1' }];
    pane.onEvent({ type: 'sessionsChanged' });
    await new Promise(resolve => setImmediate(resolve));
    t.ok('会話の更新で使用中のモデルを再表示する', !chip.hidden && chip.textContent.includes('gpt-5'), chip.outerHTML);
    t.ok('スレッドの使用量も会話のモデルに合わせる', threadUsage.at(-1)?.model === 'gpt-5');
    host.state.sessions = [row];
    pane.onEvent({ type: 'nextSettings' });
    await new Promise(resolve => setImmediate(resolve));
    t.ok('予約の変更でも使用量の対象を替える', threadUsage.at(-1)?.model === row.model);
    chip.click();
    t.ok('札から同じ面の受信先の動かし方へ移る', visits[0]?.kind === 'bot' && visits[0].id === 'owl'
      && host.botFocus?.section === 'run' && host.botFocus.botId === 'owl');
  }, { services: { composerUsage: () => ({
    show: value => { threadUsage.push(value); }, currentPercent: () => null,
  }) } });

  await withChannel(async ({ host }) => {
    let target;
    host.navigateHere = view => { target = view; };
    document.querySelector('button.ch-nm')?.click();
    t.ok('DM の名前から同じ面の bot を開く', target?.kind === 'bot' && target.id === 'owl');
  }, { channel: { kind: 'dm', botId: 'owl' }, bots: [{ id: 'owl', name: 'Owl', backend: 'claude' }] });

  await withPage(async () => {
    const { createMemoryList } = await import('../../web/channels/memory-list.mjs');
    const entries = [
      { id: 'rule1', use: 'rule', text: '要点を先に書く', otherHost: { id: 'abcd', name: 'MacBook Pro' } },
      { id: 'rule2', use: 'rule', text: '日付には曜日を添える', otherHost: { id: 'efgh' } },
    ];
    const host = {
      ownHostId: () => 'hostownzzzzzzzzzzzzl56od73',
      remoteHosts: () => ({ pcbzzzzzzzzzzzzzzzzc7vwhhi: { name: 'MacBook Pro', online: true } }),
      invoke: async () => entries,
    };
    const memory = createMemoryList(host, {});
    memory.setBot({ id: 'owl', name: 'Owl' });
    await tick();
    const labels = () => [...memory.el.querySelectorAll('.mem-origin')].map(el => el.textContent).join(' ');
    t.ok('別のホストで覚えた記憶は名前を出し、不明でも識別子を出さない',
      labels().includes('MacBook Pro') && labels().includes('不明なホスト') && !labels().includes('efgh'), labels());
    host.remoteHosts = () => ({});
    memory.repaint();
    t.ok('1 台だけなら以前の記憶にもホストの表示を足さない', !labels().includes('で覚えた'), labels());
  });

  await withPage(async ui => {
    let target;
    const host = {
      navigateHere(view) { target = view; },
      state: { backends: [], sessions: [] },
      botFocus: { botId: 'owl', section: 'run' },
      async invoke(op) {
        if (op === 'bots.routing') return null;
        if (op === 'bots.get') return { id: 'owl', dmChannelId: 'dm-owl', name: 'Owl', backend: 'claude' };
        if (op === 'bots.list') return { bots: [] };
        return {};
      },
    };
    const page = ui.createBotPage(host, document.getElementById('channelsBody'));
    try {
      page.show({ kind: 'bot', id: 'owl' });
      await waitFor(() => {
        if (document.activeElement.tagName !== 'H4') throw new Error('動かし方へ移っていない');
      });
      t.ok('動かし方の見出しへ一度だけ移って指定を消す', !host.botFocus && document.activeElement.textContent === tr('channels:bot.run.title'),
        document.activeElement.tagName);
      await waitFor(() => {
        if (!document.querySelector('.bp-dm:enabled')) throw new Error('DM が開けない');
      });
      document.querySelector('.bp-dm').click();
      t.ok('bot から同じ面の DM に戻る', target?.kind === 'channel' && target.id === 'dm-owl');
    } finally { page.dispose(); }
  });

}
