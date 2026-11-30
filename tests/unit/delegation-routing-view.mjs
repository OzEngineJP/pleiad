import { createCandidateUsage } from '../lib/routing-candidate-usage-stub.mjs';
import { createChannelActions } from '../../web/ui/data/channel-actions.mjs';
// 委譲カードの振り分けの理由と設定 › 委譲の組み立て（web/delegation-routing-view.mjs・web/delegation-settings.mjs）。DOM の大半は触らず、文と並びだけ見る
import assert from 'node:assert/strict';
import { lang, setLanguage, fmt } from '../../web/i18n.mjs';
import { routingLine, skippedPhrase, judgeLine, tierLine, yesSignals, fallbackText, retryCandidates, retryPanel, usageRows, usageSummary, isAutoRouting, fallbackName, routingDetail, pinnedDetail, compactionLine,
  skipText, parseRoutingFailure, groupSkipped, groupText, routingFailureParts } from '../../web/delegation-routing-view.mjs';
import { diffFromDefaults, setupDelegationSettings } from '../../web/delegation-settings.mjs';
import { el } from '../../web/dom.mjs';
import { N, stubPickerGeometry } from '../lib/dom-stub.mjs';
import { readFileSync } from 'node:fs';

export const name = 'delegation-routing-view';
export const title = '委譲カードの理由・内訳の文、やり直しの候補の並び、設定の差分と自動選択の面の描き直し';

export default async function(t) {
  // These assertions require Japanese, regardless of the host or preceding suite.
  const previousLanguage = lang;
  try {
    await setLanguage("ja");
    await japaneseCases(t);
  } finally {
    await setLanguage(previousLanguage);
  }
}

const JUDGE_MODEL = 'perplexity/pplx-decider-v1.2';

async function japaneseCases(t) {
  const names = { backend: id => ({ codex: 'Codex', claude: 'Claude Code' })[id] ?? id, model: (_b, m) => ({ sonnet: 'Sonnet', 'gpt-6-sol': 'gpt-6-sol' })[m] ?? m };
  const routing = { mode: 'auto', kind: 'implement', judge: 'jev', signals: { diagnose: false, choose: true, long_procedure: false, many_parts: false, writes_shared: true, security_gate: false },
    difficulty: 'mid', baseTier: 't3', tier: 't3', target: { backend: 'codex', model: 'gpt-6-sol', account: null },
    skipped: [{ candidate: 'claude:sonnet', tier: 't3', reason: 'quota_high', window: { label: '週次', minutes: 10080, usedPercent: 73.4 } }], usageAt: '2026-09-26T05:32:08.000Z', fallback: null };
  assert.equal(routingLine(routing, names), '実装・中 → Codex gpt-6-sol · Sonnet は週次 73% で飛ばした');
  assert.equal(routingLine({ ...routing, skipped: [] }, names), '実装・中 → Codex gpt-6-sol');
  assert.equal(routingLine({ ...routing, selectedWithLowHeadroom: { reason: 'quota_high', window: { label: '週次', usedPercent: 83 }, avoidPercent: 70 } }, names),
    '実装・中 → Codex gpt-6-sol · 使用量が多いが選んだ（週次 83%・線 70%）');
  assert.equal(routingLine({ ...routing, baseTier: 't4', tier: 't3', skipped: [] }, names), '実装・中 → Codex gpt-6-sol · 下のレベルから選んだ');
  assert.equal(skippedPhrase({ candidate: 'claude:sonnet', reason: 'pace_high', window: { label: '週次', pace: 1.83 } }, names), 'Sonnet は週次のペースが 1.83 倍で飛ばした');
  assert.equal(skippedPhrase({ candidate: 'claude:sonnet', reason: 'unavailable' }, names), 'Sonnet は使えないため飛ばした');
  // 上限で止まった枠は、日次・週次が 0% でも止まっている。いつまで飛ばすかを出す（Issue #111）
  const heldUntil = '2026-10-21T07:36:12.000Z';
  assert.equal(skippedPhrase({ candidate: 'claude:sonnet', reason: 'recently_limited', until: heldUntil }, names),
    `Sonnet は上限に当たって解除を待っているため ${fmt.time(new Date(heldUntil))} まで飛ばす`);
  assert.equal(skippedPhrase({ candidate: 'claude:sonnet', reason: 'recently_limited', until: 'x' }, names), skippedPhrase({ candidate: 'claude:sonnet', reason: 'recently_limited' }, names), '読めない時刻は添えない');
  t.ok('1 行の理由は「種類・難しさ → 委譲先」と、飛ばした最初の候補と理由', true);

  assert.equal(judgeLine(routing), 'Jev');
  assert.equal(judgeLine({ ...routing, judge: 'cerebras', fallback: 'timeout' }), 'Cerebras · Jev: 時間切れ');
  assert.equal(judgeLine({ ...routing, judge: 'cerebras', escalated: true }), 'Cerebras（Jev が迷ったので聞き直した）', '廃止前の記録は Cerebras のまま読む');
  assert.equal(judgeLine({ ...routing, judge: 'qwen', fallback: 'http_503' }), 'Qwen · Jev: HTTP 503');
  assert.equal(judgeLine({ ...routing, judge: 'jev', fallback: 'timeout' }), 'Jev · Qwen: 時間切れ');
  assert.equal(judgeLine({ ...routing, judge: 'qwen', escalated: true }), 'Qwen（Jev が迷ったので聞き直した）');
  assert.equal(judgeLine({ ...routing, judge: 'none', fallback: 'judge_none' }), '判定しない（難しさは中）');
  assert.equal(judgeLine({ ...routing, judge: 'none', fallback: 'same_level' }), '難しさによらず同じレベルのため、判定を省略');
  const sameLevel = { ...routing, judge: 'none', fallback: 'same_level', skipped: [] };
  assert.equal(routingLine(sameLevel, names), '実装 → Codex gpt-6-sol');
  assert.ok(!routingDetail(sameLevel, { names }).textContent.includes('難しさ中'), '判定を省略した会話に難しさを判定したような表示を出さない');
  assert.equal(judgeLine({ ...routing, judge: 'none', fallback: 'no_key' }), '自動選択できなかった: キーが無い（難しさは中）');
  assert.equal(fallbackText('http_503'), 'HTTP 503');
  assert.equal(fallbackText('something_new'), 'something_new', '知らない理由はコードのまま');
  assert.deepEqual(yesSignals(routing), ['やり方の選択', '共有物への書き込み']);
  assert.equal(tierLine({ ...routing, tier: 't4' }), 'レベル 4（表では レベル 3。余裕ありの候補が無く上げた）');
  assert.equal(tierLine({ ...routing, baseTier: 't4' }), 'レベル 3（表では レベル 4。下のレベルから選んだ）');
  t.ok('難しさを決めたモデルの一行（使ったモデル・もう一方に落ちた・聞き直した・自動選択しない・失敗）と手がかり・段', true);

  assert.equal(isAutoRouting(routing), true);
  assert.equal(isAutoRouting({ ...routing, mode: 'pinned' }), false);
  assert.equal(isAutoRouting({ ...routing, mode: 'manual' }), false, '人が選び直したものは「自動」ではない');
  assert.equal(isAutoRouting(null), false);
  assert.equal(fallbackName('backend', 'claude', 'claude'), 'Claude Code');
  assert.equal(fallbackName('model', 'claude', 'opus'), 'Opus');
  assert.equal(fallbackName('model', 'codex', 'gpt-6-sol'), 'gpt-6-sol');
  t.ok('自動の印は mode: auto だけ。語彙を読めないエージェントの名前を補う', true);

  const cands = [
    { candidate: 'antigravity:gemini-3.8-flash-high', backend: 'antigravity', model: 'gemini-3.8-flash-high', tiers: ['t1', 't2'], usable: true, windows: [] },
    { candidate: 'codex:gpt-6-sol', backend: 'codex', model: 'gpt-6-sol', tiers: ['t3'], usable: true, windows: [] },
    { candidate: 'claude:sonnet', backend: 'claude', model: 'sonnet', tiers: ['t2', 't3'], usable: true, deferred: true, reason: 'quota_high', windows: [] },
    // アカウントを登録したエージェントの候補は、アカウント 1 つの単位（ADR 0264）
    { candidate: 'claude:opus', backend: 'claude', model: 'opus', tiers: ['t4'], usable: true, deferred: true, reason: 'quota_high', scoped: true, account: '', accountLabel: 'main',
      windows: [{ label: '週次', usedPercent: 90 }] },
    { candidate: 'claude@work:opus', backend: 'claude', model: 'opus', tiers: ['t4'], usable: true, scoped: true, account: 'work', accountLabel: 'work',
      windows: [{ label: '週次', usedPercent: 12.4 }, { label: '5時間', usedPercent: null }] },
    { candidate: 'claude@blocked:opus', backend: 'claude', model: 'opus', tiers: ['t4'], usable: false, reason: 'quota_full', scoped: true, account: 'blocked', accountLabel: 'blocked',
      windows: [{ label: '5時間', usedPercent: 100 }] },
    { candidate: 'codex:gpt-6-astra', backend: 'codex', model: 'gpt-6-astra', tiers: ['t4'], usable: true, windows: [] },
  ];
  assert.deepEqual(retryCandidates(cands, routing).map(c => c.candidate), ['claude:sonnet', 'claude:opus', 'claude@work:opus', 'codex:gpt-6-astra', 'antigravity:gemini-3.8-flash-high'],
    '使えるものだけ・元の委譲先を除く・元の段から上、次に下');
  assert.deepEqual(retryCandidates(cands, { ...routing, target: { backend: 'claude', model: 'opus', account: 'work' } })
    .filter(c => c.model === 'opus').map(c => c.candidate), ['claude:opus'], '同じモデルでも別のアカウントはやり直しに残し、元のアカウントは除く');
  assert.equal(usageSummary(cands[4]), '週次 12%', 'そのアカウントの枠。率の分からない枠は出さない');
  const bars = usageRows([{ label: '5時間', minutes: 300, usedPercent: 87 }, { label: '週次', minutes: 10080, usedPercent: 83 }], { avoidPercent: 70 });
  assert.equal(bars.querySelectorAll('.usage-bar').filter(bar => bar.classList.contains('high')).length, 1, '5 時間は線を超えても強調せず、週次は強調する');
  const retry = retryPanel({ candidates: retryCandidates(cands, routing), running: false, names, run: async () => ({}), close() {} });
  assert.ok(retry.textContent.includes('余裕が少ない（使用量が多い）'), '後回しの候補も選択肢に理由を添える');
  let retryArgs;
  const claudeRetry = retryPanel({ candidates: retryCandidates(cands, routing).filter(c => c.model === 'opus'), running: false, names,
    run: async args => { retryArgs = args; return {}; }, close() {} });
  assert.ok(claudeRetry.textContent.includes('main') && claudeRetry.textContent.includes('work') && !claudeRetry.textContent.includes('blocked'),
    '認証を別々の候補として表示し、使えない認証は除く');
  claudeRetry.querySelectorAll('input')[1].onchange();
  await claudeRetry.querySelector('.btn-primary').onclick();
  assert.deepEqual(retryArgs, { candidate: 'claude@work:opus' }, '選んだアカウントは候補の id に入れて渡す');
  const plain = retryPanel({ candidates: retryCandidates(cands, routing).filter(c => c.candidate === 'claude:sonnet'), running: false, names, run: async () => ({}), close() {} });
  assert.ok(!plain.textContent.includes('ログイン中'), 'アカウントを登録していないエージェントの候補はアカウントを出さない');
  t.ok('やり直しの候補は、今使えるものを元の段から上へ、次に下の段の順', true);

  const detail = routingDetail(routing, { names });
  const listed = detail.querySelectorAll('.rt-cand');
  assert.ok(listed.length === 2 && listed[1].className.includes('used') && !listed[0].className.includes('used'), '飛ばした候補と使った候補を順に');
  const accountDetail = routingDetail({ ...routing, target: { backend: 'claude', model: 'opus', account: 'oz', accountLabel: 'OZ' },
    skipped: [{ candidate: 'claude:opus', tier: 't4', account: '', accountLabel: 'main', reason: 'quota_full', window: { label: '5時間', usedPercent: 100 } },
      { candidate: 'claude:opus', tier: 't4', account: 'second', accountLabel: 'second', reason: 'quota_high', window: { label: '週次', usedPercent: 83 } }] }, { names });
  assert.equal(accountDetail.querySelectorAll('.rt-cand').length, 3, 'Claude の認証を使ったものも含めて個別のカードにする');
  assert.ok(accountDetail.querySelectorAll('.rt-cand')[0].textContent.includes('main')
    && accountDetail.querySelectorAll('.rt-cand')[1].textContent.includes('second')
    && accountDetail.querySelectorAll('.rt-cand')[2].textContent.includes('OZ'));
  assert.equal(detail.querySelector('.rt-retry-open'), null, 'onRetry が無ければやり直しの口を出さない');
  t.ok('内訳は試した候補を順に並べ、使ったものに印', true);

  // 依頼元が委譲先を書いた（固定の）委譲: 自動と同じ「委譲」の形で、1 行は「種類 → 委譲先」。内訳は種類・委譲先・承認モード・作業場所だけ
  const pinned = { mode: 'pinned', kind: 'implement', difficulty: null, tier: null, target: { backend: 'codex', model: null }, skipped: [] };
  assert.equal(routingLine(pinned, names), '実装 → Codex');
  assert.equal(routingLine({ ...pinned, target: { backend: 'codex', model: 'gpt-6-sol' } }, names), '実装 → Codex gpt-6-sol');
  // 依頼元が子の設定を替えた（ADR 0134）: 行き先は新しい委譲先で、元の委譲先を添える。自動でも飛ばした候補の一言は出さない（替える前の選び方なので）
  const changed = { by: 'parent', at: '2026-10-04T00:00:00.000Z', from: { backend: 'claude', model: 'sonnet' }, count: 1 };
  assert.equal(routingLine({ ...pinned, target: { backend: 'codex', model: 'gpt-6-sol' }, changed }, names), '実装 → Codex gpt-6-sol · 依頼元が変更（元: Claude Code Sonnet）');
  assert.equal(routingLine({ ...routing, changed }, names), '実装・中 → Codex gpt-6-sol · 依頼元が変更（元: Claude Code Sonnet）');
  t.ok('依頼元が替えた委譲は、新しい委譲先と元の委譲先を 1 行に出す', true);
  const facts = pinnedDetail(pinned, { names, mode: '都度確認', cwd: String.raw`D:\dev\pleiad` });
  const factText = facts.textContent;
  assert.ok(factText.includes('Codex（依頼元が指定）') && factText.includes('都度確認') && factText.includes('pleiad'), factText);
  assert.equal(facts.querySelectorAll('.rt-cand').length, 0, '候補は出さない');
  assert.equal(facts.querySelector('.rt-retry-open'), null, 'やり直しは出さない');
  let pinnedRetryArgs;
  const retryFacts = pinnedDetail(pinned, { names, onRetry: (...args) => { pinnedRetryArgs = args; } });
  const retryButton = retryFacts.querySelector('.rt-retry-open');
  assert.ok(retryButton);
  assert.equal(retryButton.getAttribute('aria-expanded'), 'false');
  retryButton.onclick({ preventDefault() {} });
  assert.deepEqual(pinnedRetryArgs, [retryFacts, retryButton]);
  assert.ok(retryFacts.querySelector('.rt-retried'));
  const clientSource = readFileSync(new URL('../../web/client.mjs', import.meta.url), 'utf8');
  assert.match(clientSource, /pinnedDetail\(routing, \{ \.\.\.pinnedFacts\(card, routing\), onRetry: \(root, button\) => toggleRetry\(card, root, button\) \}\)/);
  t.ok('固定の委譲でも共通の候補選択を開き、やり直しの記録を表示する', true);

  // 委譲の子の自動圧縮の閾値と内訳（ADR 0166）。タスクの記録の compaction を内訳に 1 行で出す
  const compaction = { threshold: 171000, base: 71003, source: 'own', headroom: 100000 };
  assert.equal(compactionLine(compaction), '171k（固定 71k + 空き 100k） · 固定はこの子の最初のリクエストの大きさ');
  assert.equal(compactionLine({ ...compaction, source: 'default', base: 70000, threshold: 170000 }), '170k（固定 70k + 空き 100k） · 固定はまだ測った値が無いので見積もり');
  assert.equal(compactionLine({ ...compaction, source: 'unknown' }), '171k（固定 71k + 空き 100k）', '知らない出どころは数だけ');
  assert.equal(compactionLine(null), '');
  assert.ok(routingDetail(routing, { names, compaction }).textContent.includes('圧縮の閾値') && routingDetail(routing, { names, compaction }).textContent.includes('171k'));
  assert.ok(pinnedDetail(pinned, { names, compaction }).textContent.includes('171k（固定 71k + 空き 100k）'));
  assert.ok(!routingDetail(routing, { names }).textContent.includes('圧縮の閾値'), '閾値の記録が無い（オフ・Claude 以外）なら出さない');
  t.ok('委譲の内訳に、子の自動圧縮の閾値と内訳（固定の部分・空き・出どころ）を出す', true);

  const defaults = { judge: JUDGE_MODEL, tiers: { t1: ['a:b'], t2: ['c:d'] }, avoidPercent: 80 };
  assert.equal(diffFromDefaults('x/y', defaults.judge), 'x/y');
  assert.equal(diffFromDefaults(JUDGE_MODEL, defaults.judge), null, '既定と同じなら null（既定に戻す）');
  assert.deepEqual(diffFromDefaults({ t1: ['a:b'], t2: ['d:e', 'c:d'] }, defaults.tiers), { t2: ['d:e', 'c:d'] });
  t.ok('設定は既定と違う項目だけを送る（既定値を凍らせない）', true);

  failure(t, names);
  await judgePanel(t);
  await accountPanel(t);
  await effectiveLines(t);
}

/**
 * 設定 › 委譲のレベルの候補のアカウント（ADR 0264）。候補の名前「Sonnet · personal」・そのアカウントだけの使用量・
 * 使えないアカウントの「ログインし直す」と、入力欄と共通の面での候補の変更・追加。
 */
async function accountPanel(t) {
  const defaults = { enabled: true, judge: JUDGE_MODEL, levels: [{ id: 't1', name: '' }], kinds: [{ id: 'implement', name: '', desc: '' }],
    tiers: { t1: ['codex:gpt-6-sol'] }, table: { implement: ['t1', 't1', 't1'] }, efforts: { t1: { '*': 'low' } }, avoidPercent: 80, paceLimit: 1.5 };
  const settings = { ...structuredClone(defaults), tiers: { t1: ['claude:sonnet', 'claude@acct-p:sonnet', 'claude@acct-s:opus', 'codex:gpt-6-sol'] } };
  const candidates = [
    { candidate: 'claude:sonnet', backend: 'claude', model: 'sonnet', tiers: ['t1'], usable: true, scoped: true, account: '', accountLabel: null, windows: [{ label: '週次', usedPercent: 21 }] },
    { candidate: 'claude@acct-p:sonnet', backend: 'claude', model: 'sonnet', tiers: ['t1'], usable: true, scoped: true, account: 'acct-p', accountLabel: 'personal', effort: { levels: ['low', 'medium', 'high', 'max'], fixed: null }, windows: [{ label: '週次', usedPercent: 64 }] },
    { candidate: 'claude@acct-s:opus', backend: 'claude', model: 'opus', tiers: ['t1'], usable: false, reason: 'unavailable', detail: 'no_token', scoped: true, account: 'acct-s', accountLabel: 'work', windows: [] },
    { candidate: 'codex:gpt-6-sol', backend: 'codex', model: 'gpt-6-sol', tiers: ['t1'], usable: true, windows: [] },
  ];
  const accounts = { claude: [{ account: '', name: null, ready: true }, { account: 'acct-p', name: 'personal', ready: true }, { account: 'acct-s', name: 'work', ready: false },
    { account: 'acct-w', name: 'team', ready: true }] };
  const sent = [];
  const state = () => structuredClone({ settings, defaults, key: { hasKey: true, via: 'key' }, candidates, warnings: [], accounts, storage: { encrypted: true } });
  const cmd = async (name, args) => {
    if (name === 'invoke') return { keys: [] };
    if (name === 'efforts') return args.model === 'haiku' ? {} : { low: {}, medium: {}, high: {}, ...(args.account === 'acct-p' ? { max: {} } : {}) };
    if (name === 'setDelegationRouting') { sent.push(args.settings); if (args.settings.tiers) settings.tiers = { ...settings.tiers, ...args.settings.tiers };
      settings.efforts = args.settings.efforts ? { ...defaults.efforts, ...args.settings.efforts } : structuredClone(defaults.efforts); }
    return state();
  };
  const opened = [];
  const root = el('div'), tab = el('button');
  const saved = { getElementById: document.getElementById, activeElement: document.activeElement, focus: N.prototype.focus };
  document.getElementById = id => ({ delegationPanel: root, delegationTab: tab })[id] ?? null;
  N.prototype.focus = function () { if (!this.disabled) document.activeElement = this; };
  const restoreGeometry = stubPickerGeometry();
  const models = { claude: { sonnet: { label: 'Sonnet' }, opus: { label: 'Opus' }, haiku: { label: 'Haiku' } },
    codex: { 'gpt-6-sol': { label: 'gpt-6-sol' } },
    antigravity: {
      // 本物の一覧（core/backends/antigravity-models.mjs）と同じく、efforts は系統の段
      'gemini-3.1-pro-low': { label: 'Gemini 3.1 Pro', family: 'pro', level: 'low', efforts: ['low', 'high'], defaultEffort: 'low' },
      'gemini-3.1-pro-high': { label: 'Gemini 3.1 Pro', family: 'pro', level: 'high', efforts: ['low', 'high'], defaultEffort: 'high' },
    } };
  try {
    const ui = setupDelegationSettings({ createCandidateUsage, cmd, routingOperations: createChannelActions(cmd).routing, page() {}, showMenu() {}, labelOf: id => ({ claude: 'Claude', codex: 'Codex' })[id] ?? id,
      modelsOf: async b => models[b] ?? {}, modelName: (b, m) => models[b]?.[m]?.label ?? '', agents: () => Object.keys(models),
      openAccount: (backend, account) => opened.push([backend, account]) });
    await ui.refresh();
    const rows = root.querySelectorAll('.rt-cand-row');
    const label = row => row.querySelector('.mn').textContent;
    t.ok('候補の名前は「モデル · 接続先」。書かない候補は CLI のログイン', label(rows[0]) === 'Sonnet · CLI のログイン' && label(rows[1]) === 'Sonnet · personal'
      && label(rows[2]) === 'Opus · work', rows.map(label).join(' / '));
    t.ok('アカウントの無いエージェントの候補は名前だけで、下の行にエージェントの名前', label(rows[3]) === 'gpt-6-sol' && rows[3].querySelector('small').textContent === 'Codex');
    t.ok('アカウントの候補の下の行は、そのアカウントの使用量だけ（エージェントの名前は付けない）',
      rows[0].querySelector('small').textContent === '週次 21%' && rows[1].querySelector('small').textContent === '週次 64%');
    const relogin = rows[2].querySelector('.rt-relogin');
    t.ok('使えないアカウントの行は薄く、「使えない（認証情報なし） · ログインし直す」', rows[2].classList.contains('off') && relogin
      && rows[2].querySelector('small').textContent.includes('認証情報なし') && relogin.textContent === 'ログインし直す'
      && relogin.getAttribute('aria-label') === 'work にログインし直す（設定 › エージェント設定）', rows[2].querySelector('small').textContent);
    relogin.onclick();
    t.ok('「ログインし直す」はそのエージェントのそのアカウントを開く', JSON.stringify(opened) === '[["claude","acct-s"]]');
    t.ok('廃止した「使う / 使わない」の行は出さない', !root.querySelector('.rt-acct-use'));

    const toggle = chip => chip.dispatchEvent({ type: 'click' });
    const shown = () => root.querySelector('.rt-picker');
    const item = key => shown().querySelectorAll('.prow').find(b => b.dataset.key === key);
    const wait = () => new Promise(r => setImmediate(r));

    // 同じ順位のままモデル、次にアカウントを替える
    const chip = rows[1].querySelector('.rt-picker-chip');
    toggle(chip);
    await wait();
    shown().querySelector('.eslider').dispatchEvent({ type: 'keydown', key: 'End', preventDefault() {} });
    await wait();
    item('nav:model').onclick();
    t.ok('モデルの一覧には今の組に ✓ がある', item('model:sonnet').getAttribute('aria-selected') === 'true');
    item('model:opus').onclick();
    await wait();
    t.ok('対応する段は同じ順位の新しい候補に引き継ぐ', settings.tiers.t1[1] === 'claude@acct-p:opus'
      && settings.efforts.t1['claude@acct-p:opus'] === 'max' && !Object.hasOwn(settings.efforts.t1, 'claude@acct-p:sonnet'));
    item('nav:conn').onclick();
    t.ok('重複したアカウントは理由を添えて無効、今の組に ✓', item('account:acct-s').disabled
      && item('account:acct-s').textContent.includes('同じレベルに追加済み') && item('account:acct-p').getAttribute('aria-selected') === 'true');
    item('account:acct-w').onclick();
    await wait();
    t.ok('対応しない段は新しい候補に引き継がない', settings.tiers.t1[1] === 'claude@acct-w:opus'
      && !Object.hasOwn(settings.efforts.t1, 'claude@acct-w:opus'));
    item('nav:model').onclick();
    item('model:haiku').onclick();
    await wait();
    t.ok('段の無いモデルに変更できる', settings.tiers.t1[1] === 'claude@acct-w:haiku' && !shown().querySelector('.eslider'));
    toggle(chip);

    // 追加は選択を確定してから末尾へ
    const add = root.querySelector('.rt-add');
    const count = sent.length;
    toggle(add);
    await wait();
    item('nav:agent').onclick();
    t.ok('すべての組を追加済みのエージェントは無効', item('backend:codex').disabled);
    item('back').onclick();
    item('nav:model').onclick();
    t.ok('重複したモデルと今の組を一覧で区別する', item('model:sonnet').disabled
      && item('model:sonnet').textContent.includes('同じレベルに追加済み') && item('model:opus').getAttribute('aria-selected') === 'true');
    const search = shown().querySelector('input');
    search.value = 'sonnet';
    search.dispatchEvent({ type: 'input' });
    search.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {} });
    t.ok('検索からも重複したモデルを選べない', !!item('model:sonnet') && sent.length === count);
    search.value = 'claude-custom';
    search.dispatchEvent({ type: 'input' });
    search.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {} });
    await wait();
    t.ok('検索欄でIDを選んでも確定前は保存しない', sent.length === count);
    shown().querySelector('.rt-picker-confirm').onclick();
    await wait();
    t.ok('確定で候補をレベルの末尾に保存', sent.length === count + 1 && settings.tiers.t1.at(-1) === 'claude:claude-custom');

    const added = root.querySelectorAll('.rt-picker-chip').at(-1);
    toggle(added);
    await wait();
    item('nav:agent').onclick();
    item('backend:antigravity').onclick();
    await wait();
    item('nav:model').onclick();
    t.ok('段で ID が異なるモデルは選択肢の名前で区別できる', item('model:gemini-3.1-pro-low').textContent.includes('Gemini 3.1 Pro · low')
      && item('model:gemini-3.1-pro-high').textContent.includes('Gemini 3.1 Pro · high'));
    item('model:gemini-3.1-pro-high').onclick();
    await wait();
    t.ok('モデル名で決まる段はチップに出し、面では設定できない', added.textContent.includes('Gemini 3.1 Pro · high')
      && shown().textContent.includes('このモデルでは選べません') && !shown().querySelector('.eslider'));
  } finally {
    document.getElementById = saved.getElementById;
    document.activeElement = saved.activeElement;
    N.prototype.focus = saved.focus;
    restoreGeometry();
  }
}

/** 使える委譲先が無かった自動の委譲（エージェント向けのエラー文を読み、理由ごとにまとめる） */
function failure(t, names) {
  assert.equal(skipText('unavailable', 'not_installed'), '使えない（未インストール）');
  assert.equal(skipText('unavailable'), '使えない');
  assert.equal(skipText('quota_high', 'not_installed'), '使用量が多い', '中身を添えるのは「使えない」だけ');
  t.ok('「使えない」に中身（無効・未インストール・トークン未登録）を添える', true);

  const ja = ['使える委譲先がありません（種類 mechanical、難しさ mid）。飛ばした候補:',
    '- antigravity:gemini-3.8-flash-high (t2): usage_unknown',
    '- codex:gpt-6-luna (t2): unavailable (disabled)',
    '- claude:sonnet (t2): quota_high 週次 84%',
    '- claude:fable (t4): pace_high 週次 12% pace 1.4',
    '- codex:gpt-6-sol (t3): unavailable (disabled)',
    'backend を指定して固定で頼み直すか、ユーザーに確認してください。'].join('\n');
  const parsed = parseRoutingFailure(ja);
  assert.equal(parsed.kind, 'mechanical');
  assert.equal(parsed.difficulty, 'mid');
  assert.equal(parsed.skipped.length, 5);
  assert.deepEqual(parsed.skipped[1], { candidate: 'codex:gpt-6-luna', tier: 't2', reason: 'unavailable', detail: 'disabled' });
  assert.deepEqual(parsed.skipped[2].window, { label: '週次', usedPercent: 84 });
  assert.deepEqual(parsed.skipped[3].window, { label: '週次', usedPercent: 12, pace: 1.4 });
  const perAccount = parseRoutingFailure('使える委譲先がありません（種類 design、難しさ mid、後回しの線 70%）。候補とアカウントごとの理由:\n- claude:opus [first] (t4): quota_full 週次 100%\n- claude:opus [oz] (t4): quota_full 5時間 100%');
  assert.deepEqual(perAccount.skipped.map(a => [a.accountLabel, a.window.label]), [['first', '週次'], ['oz', '5時間']]);
  const [fullReasons, fullCandidates] = routingFailureParts(perAccount, { names });
  assert.ok(fullReasons.textContent.includes('週次 100%') && fullCandidates.textContent.includes('oz') && fullCandidates.textContent.includes('5時間 100%')
    && fullCandidates.querySelectorAll('li').length === 2);
  const en = 'No delegation target is usable (kind implement, difficulty high). Skipped candidates:\n- claude:opus (t4): unavailable\nRetry with an explicit backend, or ask the user.';
  assert.deepEqual(parseRoutingFailure(en), { kind: 'implement', difficulty: 'high', skipped: [{ candidate: 'claude:opus', tier: 't4', reason: 'unavailable' }] });
  assert.equal(parseRoutingFailure('kind は必須です'), null, '振り分けの失敗でない文は読まない');
  // 上限で止まった枠の行は、戻る見込み（until）も読み、候補ごとの一覧に出す（Issue #111）
  const held = parseRoutingFailure('使える委譲先がありません（種類 implement、難しさ mid）。飛ばした候補:\n- devin:swe-2-high (t3): recently_limited until 2026-10-21T07:36:12.346Z');
  assert.deepEqual(held.skipped, [{ candidate: 'devin:swe-2-high', tier: 't3', reason: 'recently_limited', until: '2026-10-21T07:36:12.346Z' }]);
  const [, heldFold] = routingFailureParts(held, { names });
  assert.ok(heldFold.textContent.includes(`${fmt.time(new Date('2026-10-21T07:36:12.346Z'))} まで`), heldFold.textContent);
  t.ok('エラー文から種類・難しさ・候補の行（理由・中身・枠・ペース）を読む。文の言語によらない', true);

  const groups = groupSkipped(parsed.skipped);
  assert.deepEqual(groups.map(g => g.reason), ['unavailable', 'quota_high', 'pace_high', 'usage_unknown'], '直せば通るもの → 待てば戻るものの順');
  assert.equal(groupText(groups[0], names), 'Codex 2（無効）');
  assert.equal(groupText(groups[1], names), 'Sonnet 週次 84%');
  assert.equal(groupText(groups[2], names), 'fable 週次 1.4 倍');
  t.ok('理由ごとに 1 行。使えないものはエージェントごとの件数、使用量は候補ごとの値', true);

  const opened = [];
  const [why, fold] = routingFailureParts(parsed, { names, open: reason => (reason === 'unavailable' ? { label: 'エージェント設定を開く', run: () => opened.push(reason) } : null) });
  const rows = why.querySelectorAll('li');
  assert.equal(rows.length, 4);
  assert.ok(!why.textContent.includes('unavailable') && !why.textContent.includes('quota_high'), '内部の理由のコードは見える行に出さない');
  rows[0].querySelector('button').onclick({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(opened, ['unavailable']);
  assert.equal(fold.tagName.toLowerCase(), 'details');
  assert.equal(fold.querySelectorAll('li').length, 5, '候補ごとの一覧は折りたたみの中');
  t.ok('開かなくても見える理由の行と直す入口、候補ごとの一覧は折りたたむ', true);
}

/** 設定 › 委譲のスイッチの直下: 効いていない理由だけを出す（平常時・オフのときは何も出さない） */
async function effectiveLines(t) {
  const defaults = { enabled: true, judge: JUDGE_MODEL, levels: [{ id: 't1', name: '' }], kinds: [{ id: 'implement', name: '', desc: '' }],
    tiers: { t1: ['codex:gpt-6-sol'] }, table: { implement: ['t1', 't1', 't1'] }, efforts: { t1: { '*': 'low' } }, avoidPercent: 80, paceLimit: 1.5 };
  let settings = structuredClone(defaults), hasKey = false, usable = false;
  const state = () => structuredClone({ settings, defaults, key: { hasKey, via: hasKey ? 'key' : null },
    candidates: [{ candidate: 'codex:gpt-6-sol', backend: 'codex', model: 'gpt-6-sol', tiers: ['t1'], usable, reason: usable ? null : 'unavailable', detail: 'disabled', windows: [] }],
    warnings: [], accounts: {}, storage: { encrypted: true } });
  const root = el('div'), tab = el('button');
  const saved = document.getElementById;
  document.getElementById = id => ({ delegationPanel: root, delegationTab: tab })[id] ?? null;
  try {
    const ui = setupDelegationSettings({ createCandidateUsage, cmd: async name => name === 'invoke' ? { keys: [] } : state(), page() {}, showMenu() {}, labelOf: id => id, logo: () => el('span'), modelsOf: async () => ({}), modelName: () => '' });
    await ui.refresh();
    const eff = root.querySelector('.rt-eff');
    t.ok('キーが無い・使える候補が無い: スイッチの直下に ⚠ の行が 2 つと直す入口', eff && !eff.hidden && eff.querySelectorAll('p').length === 2
      && eff.querySelectorAll('button').length === 2 && eff.textContent.includes('⚠'));
    t.ok('難しさの判定の面の下の同じ警告は出さない', !root.querySelector('.rt-judges').textContent.includes('⚠'));
    hasKey = true; usable = true;
    await ui.refresh();
    t.ok('平常時は何も出さない', root.querySelector('.rt-eff').hidden === true);
    hasKey = false; settings.enabled = false;
    await ui.refresh();
    t.ok('スイッチがオフなら何も出さない', root.querySelector('.rt-eff').hidden === true);
    settings.enabled = true; usable = false; hasKey = true;
    await ui.refresh();
    t.ok('キーはあっても使える候補が無ければ 1 行', root.querySelector('.rt-eff').querySelectorAll('p').length === 1);
    const detail = root.querySelector('.rt-advanced');
    detail.open = true;
    t.ok('詳しい設定の候補の「使えない」に中身を添える', detail.textContent.includes('使えない（無効）'));
  } finally {
    document.getElementById = saved;
  }
}

/** 設定 › 委譲の難しさの判定の面（1 つのモデル・しないも可）。選び直しは先に画面へ出し、失敗したら巻き戻す */
async function judgePanel(t) {
  const defaults = { enabled: true, judge: JUDGE_MODEL, levels: [{ id: 't1', name: '' }], kinds: [{ id: 'implement', name: '', desc: '' }],
    tiers: { t1: ['claude:haiku'] }, table: { implement: ['t1', 't1', 't1'] }, efforts: { t1: { '*': 'low' } }, avoidPercent: 80, paceLimit: 1.5 };
  let settings = structuredClone(defaults);
  let candidates = [{ candidate: 'claude:haiku', backend: 'claude', usable: true, checkedAt: '2026-09-27T00:00:00Z', windows: [] }];
  const state = () => structuredClone({ settings, defaults, key: { hasKey: true, via: 'key' }, candidates,
    warnings: [], accounts: {}, storage: { encrypted: true }, conversationEfforts: {}, difficulties: ['low', 'mid', 'high'], signals: [] });
  const releases = [], sent = [];
  const cmd = async (name, args) => {
    if (name === 'invoke') return { keys: [] };
    if (name === 'setDelegationRouting') {
      sent.push(args.settings);
      await new Promise((resolve, reject) => { releases.push({ resolve, reject }); });
      Object.assign(settings, Object.fromEntries(Object.entries(args.settings).map(([k, v]) => [k, v === null ? defaults[k] : v])));
    }
    return state();
  };
  const menus = [];
  const root = el('div'), tab = el('button');
  const saved = { getElementById: document.getElementById, activeElement: document.activeElement, focus: N.prototype.focus };
  document.getElementById = id => ({ delegationPanel: root, delegationTab: tab })[id] ?? null;
  N.prototype.focus = function () { if (!this.disabled) document.activeElement = this; };
  try {
    const ui = setupDelegationSettings({ createCandidateUsage, cmd, routingOperations: createChannelActions(cmd).routing, page() {}, showMenu: (x, y, items, title) => menus.push({ items, title }), labelOf: id => id, logo: () => el('span'), modelsOf: async () => ({}), modelName: () => '' });
    await ui.refresh();
    const tick = () => new Promise(r => setImmediate(r));
    const pill = () => root.querySelector('.rt-judge-row').querySelector('button');
    t.ok('判定は 1 つのモデル（既定 pplx-decider）を 1 つの pill で選ぶ', pill() && pill().querySelector('.ef-v').textContent.includes(JUDGE_MODEL));
    const anchor = { getBoundingClientRect: () => ({ left: 0, bottom: 0 }) };
    pill().onclick({ currentTarget: anchor });
    const menu = menus.at(-1).items;
    t.ok('メニューは既定のモデルと「しない」（前の版の 2 モデル・聞き直しは無い）',
      menu.length === 3 && menu[0].label === JUDGE_MODEL && menu[2].label === 'しない' && menu[0].checked === true, JSON.stringify(menu.map(i => i.label)));
    menu[2].onClick();
    t.ok('「しない」を選ぶとすぐ画面に出て、保存は judge: none', pill().querySelector('.ef-v').textContent.includes('しない') && sent.length === 1 && sent[0].judge === 'none', JSON.stringify(sent));
    releases.shift().resolve(); await tick();
    t.ok('保存が返っても「しない」のまま', pill().querySelector('.ef-v').textContent.includes('しない') && settings.judge === 'none');

    // 失敗する保存も先に画面へ反映し、失敗したら巻き戻す
    pill().onclick({ currentTarget: anchor });
    menus.at(-1).items[0].onClick(); // 既定のモデルへ戻す（既定なので null を送る）
    releases.shift().reject(new Error('denied')); await tick();
    t.ok('保存に失敗した値だけを巻き戻し、理由を 1 行に出す', pill().querySelector('.ef-v').textContent.includes('しない')
      && root.querySelector('.rm-state').textContent.includes('denied'), root.querySelector('.rm-state').textContent);

    const input = root.querySelector('.rt-number').querySelector('input');
    input.value = '73'; document.activeElement = input;
    const row = root.querySelector('.rt-cand-row');
    candidates = [{ ...candidates[0], usable: false, reason: 'quota_high' }];
    await ui.event({ type: 'delegationRoutingChanged', change: 'usage' });
    t.ok('使用量だけの知らせで候補の行・入力とフォーカスを保ち、使えるかどうかだけを変える',
      root.querySelector('.rt-cand-row') === row && row.classList.contains('off') && input.value === '73' && document.activeElement === input);
    candidates = [{ ...candidates[0], usable: true, deferred: true, reason: 'quota_high' }];
    await ui.event({ type: 'delegationRoutingChanged', change: 'usage' });
    t.ok('余裕が少ない候補は選べる状態で理由を表示する', !row.classList.contains('off') && row.textContent.includes('余裕が少ない（使用量が多い）'));
  } finally {
    document.getElementById = saved.getElementById;
    document.activeElement = saved.activeElement;
    N.prototype.focus = saved.focus;
  }

  // ---- 配線（client.mjs）: 失敗したカードも入力・出力を「入力・出力（JSON）」の折りたたみの奥へ
  {
    const client = readFileSync(new URL('../../web/client.mjs', import.meta.url), 'utf8');
    const failed = client.slice(client.indexOf('function decorateFailedDelegate('), client.indexOf('function paintRouteLine('));
    const ok = client.slice(client.indexOf('function decorateDelegateCard('), client.indexOf('function decorateFailedDelegate('));
    t.ok('自動の委譲が失敗したカードも、成功・固定のカードと同じく JSON を折りたたみの奥へ（開くとそのまま出ていた）',
      /foldDelegateJson\(card\);/.test(failed) && /foldDelegateJson\(card\);/.test(ok));
  }
}
