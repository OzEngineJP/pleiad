// 委譲カードの振り分けの理由と設定 › 委譲の組み立て（web/delegation-routing-view.mjs・web/ui/channels/RoutingLevels.tsx）。DOM の大半は触らず、文と並びだけ見る
import assert from 'node:assert/strict';
import { lang, setLanguage, fmt } from '../../web/i18n.mjs';
import { routingLine, skippedPhrase, judgeLine, tierLine, yesSignals, fallbackText, retryCandidates, retryOptions, usageRows, usageSummary, isAutoRouting, fallbackName, routingFacts, pinnedFacts, compactionLine,
  skipText, parseRoutingFailure, groupSkipped, groupText, routingFailureView } from '../../web/delegation-routing-view.mjs';
import { diffFromDefaults } from '../../web/routing-patch.mjs';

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
  assert.ok(!routingFacts(sameLevel, { names }).facts.some(row => row.label === '難しさ'), '判定を省略した会話に難しさを判定したような表示を出さない');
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
    // アカウントを登録したエージェントの候補は、アカウント 1 つの単位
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
  const retry = retryOptions(retryCandidates(cands, routing), names);
  assert.ok(retry.some(option => option.detail.includes('余裕が少ない（使用量が多い）')), '後回しの候補も選択肢に理由を添える');
  const claudeRetry = retryOptions(retryCandidates(cands, routing).filter(c => c.model === 'opus'), names);
  assert.deepEqual(claudeRetry.map(option => option.id), ['claude:opus', 'claude@work:opus'], '認証を別々の候補にし、使えない認証は除く');
  assert.ok(claudeRetry[0].name.includes('main') && claudeRetry[1].name.includes('work'));
  const plain = retry.find(option => option.id === 'claude:sonnet');
  assert.ok(!plain.name.includes('ログイン中'), 'アカウントを登録していないエージェントの候補はアカウントを出さない');
  t.ok('やり直しの候補は、今使えるものを元の段から上へ、次に下の段の順', true);

  const { candidates } = routingFacts(routing, { names });
  assert.deepEqual(candidates.map(item => item.used), [false, true]);
  const { candidates: accounts } = routingFacts({ ...routing, target: { backend: 'claude', model: 'opus', account: 'oz', accountLabel: 'OZ' },
    skipped: [{ candidate: 'claude:opus', tier: 't4', account: '', accountLabel: 'main', reason: 'quota_full', window: { label: '5時間', usedPercent: 100 } },
      { candidate: 'claude:opus', tier: 't4', account: 'second', accountLabel: 'second', reason: 'quota_high', window: { label: '週次', usedPercent: 83 } }] }, { names });
  assert.equal(accounts.length, 3);
  assert.ok(accounts[0].name.includes('main') && accounts[1].name.includes('second') && accounts[2].name.includes('OZ'));
  t.ok('内訳は試した候補を順に並べ、使ったものに印', true);

  // 依頼元が委譲先を書いた（固定の）委譲: 自動と同じ「委譲」の形で、1 行は「種類 → 委譲先」。内訳は種類・委譲先・承認モード・作業場所だけ
  const pinned = { mode: 'pinned', kind: 'implement', difficulty: null, tier: null, target: { backend: 'codex', model: null }, skipped: [] };
  assert.equal(routingLine(pinned, names), '実装 → Codex');
  assert.equal(routingLine({ ...pinned, target: { backend: 'codex', model: 'gpt-6-sol' } }, names), '実装 → Codex gpt-6-sol');
  // 依頼元が子の設定を替えた: 行き先は新しい委譲先で、元の委譲先を添える。自動でも飛ばした候補の一言は出さない（替える前の選び方なので）
  const changed = { by: 'parent', at: '2026-10-04T00:00:00.000Z', from: { backend: 'claude', model: 'sonnet' }, count: 1 };
  assert.equal(routingLine({ ...pinned, target: { backend: 'codex', model: 'gpt-6-sol' }, changed }, names), '実装 → Codex gpt-6-sol · 依頼元が変更（元: Claude Code Sonnet）');
  assert.equal(routingLine({ ...routing, changed }, names), '実装・中 → Codex gpt-6-sol · 依頼元が変更（元: Claude Code Sonnet）');
  t.ok('依頼元が替えた委譲は、新しい委譲先と元の委譲先を 1 行に出す', true);
  const pinnedView = pinnedFacts(pinned, { names, mode: '都度確認', cwd: 'D:/dev/pleiad' });
  assert.deepEqual(pinnedView.candidates, []);
  assert.ok(pinnedView.facts.some(({ value }) => value === 'Codex（依頼元が指定）'));
  assert.ok(pinnedView.facts.some(({ value }) => value === '都度確認'));
  assert.ok(pinnedView.facts.some(({ value }) => value.endsWith('pleiad')));
  t.ok('固定の委譲の内訳は委譲先・承認モード・作業場所を持つ', true);

  // 委譲の子の自動圧縮の閾値と内訳。タスクの記録の compaction を内訳に 1 行で出す
  const compaction = { threshold: 171000, base: 71003, source: 'own', headroom: 100000 };
  assert.equal(compactionLine(compaction), '171k（固定 71k + 空き 100k） · 固定はこの子の最初のリクエストの大きさ');
  assert.equal(compactionLine({ ...compaction, source: 'default', base: 70000, threshold: 170000 }), '170k（固定 70k + 空き 100k） · 固定はまだ測った値が無いので見積もり');
  assert.equal(compactionLine({ ...compaction, source: 'unknown' }), '171k（固定 71k + 空き 100k）', '知らない出どころは数だけ');
  assert.equal(compactionLine(null), '');
  assert.ok(routingFacts(routing, { names, compaction }).facts.some(({ label, value }) => label === '圧縮の閾値' && value.includes('171k')));
  assert.ok(pinnedFacts(pinned, { names, compaction }).facts.some(({ value }) => value.includes('171k（固定 71k + 空き 100k）')));
  assert.ok(!routingFacts(routing, { names }).facts.some(({ label }) => label === '圧縮の閾値'), '閾値の記録が無い（オフ・Claude 以外）なら出さない');
  t.ok('委譲の内訳に、子の自動圧縮の閾値と内訳（固定の部分・空き・出どころ）を出す', true);

  const defaults = { judge: JUDGE_MODEL, tiers: { t1: ['a:b'], t2: ['c:d'] }, avoidPercent: 80 };
  assert.equal(diffFromDefaults('x/y', defaults.judge), 'x/y');
  assert.equal(diffFromDefaults(JUDGE_MODEL, defaults.judge), null, '既定と同じなら null（既定に戻す）');
  assert.deepEqual(diffFromDefaults({ t1: ['a:b'], t2: ['d:e', 'c:d'] }, defaults.tiers), { t2: ['d:e', 'c:d'] });
  t.ok('設定は既定と違う項目だけを送る（既定値を凍らせない）', true);

  failure(t, names);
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
  const full = routingFailureView(perAccount, { names });
  assert.ok(full.groups[0].description.includes('週次 100%'));
  assert.equal(full.candidates.length, 2);
  assert.ok(full.candidates[1].name.includes('oz') && full.candidates[1].reason.includes('5時間 100%'));
  const en = 'No delegation target is usable (kind implement, difficulty high). Skipped candidates:\n- claude:opus (t4): unavailable\nRetry with an explicit backend, or ask the user.';
  assert.deepEqual(parseRoutingFailure(en), { kind: 'implement', difficulty: 'high', skipped: [{ candidate: 'claude:opus', tier: 't4', reason: 'unavailable' }] });
  assert.equal(parseRoutingFailure('kind は必須です'), null, '振り分けの失敗でない文は読まない');
  // 上限で止まった枠の行は、戻る見込み（until）も読み、候補ごとの一覧に出す（Issue #111）
  const held = parseRoutingFailure('使える委譲先がありません（種類 implement、難しさ mid）。飛ばした候補:\n- devin:swe-2-high (t3): recently_limited until 2026-10-21T07:36:12.346Z');
  assert.deepEqual(held.skipped, [{ candidate: 'devin:swe-2-high', tier: 't3', reason: 'recently_limited', until: '2026-10-21T07:36:12.346Z' }]);
  const [heldCandidate] = routingFailureView(held, { names }).candidates;
  assert.ok(heldCandidate.reason.includes(`${fmt.time(new Date('2026-10-21T07:36:12.346Z'))} まで`), heldCandidate.reason);
  t.ok('エラー文から種類・難しさ・候補の行（理由・中身・枠・ペース）を読む。文の言語によらない', true);

  const groups = groupSkipped(parsed.skipped);
  assert.deepEqual(groups.map(g => g.reason), ['unavailable', 'quota_high', 'pace_high', 'usage_unknown'], '直せば通るもの → 待てば戻るものの順');
  assert.equal(groupText(groups[0], names), 'Codex 2（無効）');
  assert.equal(groupText(groups[1], names), 'Sonnet 週次 84%');
  assert.equal(groupText(groups[2], names), 'fable 週次 1.4 倍');
  t.ok('理由ごとに 1 行。使えないものはエージェントごとの件数、使用量は候補ごとの値', true);

  const opened = [];
  const view = routingFailureView(parsed, { names, open: reason => (reason === 'unavailable' ? { label: 'エージェント設定を開く', run: () => opened.push(reason) } : null) });
  assert.equal(view.groups.length, 4);
  const reasons = view.groups.map(row => row.title + row.description).join(' ');
  assert.ok(!reasons.includes('unavailable') && !reasons.includes('quota_high'), '内部の理由のコードは見える行に出さない');
  view.groups[0].action.run();
  assert.deepEqual(opened, ['unavailable']);
  assert.equal(view.candidates.length, 5);
  t.ok('理由の行と直す入口、候補ごとの一覧を渡す', true);
}


