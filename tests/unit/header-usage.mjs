import assert from 'node:assert/strict';
import { lang, setLanguage } from '../../web/i18n.mjs';
import { currentLocale, setLocale } from '../../core/i18n.mjs';
import { creditUsage, usedOf, atLimit, percentText, quotaOf, needsAuth, shortLabel, topWindow, groupsOf, chipState, resetText, weekUsage, windowsForModel, heldSlotOf, heldSlotsFor, HIGH } from '../../web/header-usage.mjs';
import { antigravityQuota } from '../../core/backends/antigravity-usage.mjs';

export const name = 'header-usage';
export const title = 'ヘッダーの使用量: 枠の選び方・アカウント・上限・グループのまとめ';
export default async function(t) {
  assert.deepEqual(creditUsage({ remaining: 5_740_000, used: 1_260_000 }), { amount: '5.74', percent: 18 });
  assert.deepEqual(creditUsage({ remaining: 15_000_000, used: 5_000_000 }), { amount: '15', percent: 25 });
  assert.deepEqual(creditUsage({ remaining: 0, used: 7_000_000 }), { amount: '0', percent: 100 });
  assert.deepEqual(creditUsage({ remaining: 13_999_999 }), { amount: '13.99', percent: null });
  assert.deepEqual(creditUsage(null), {});
  // These assertions require Japanese, regardless of the host or preceding suite.
  const previousLanguage = lang;
  const previousLocale = currentLocale();
  try {
    setLocale("ja");
    await setLanguage("ja");
    assert.equal(creditUsage({ remaining: 9_999 }).amount, '0.01 未満');
    await japaneseCases(t);
  } finally {
    setLocale(previousLocale);
    await setLanguage(previousLanguage);
  }
}

async function japaneseCases(t) {
  const now = Date.parse('2026-09-25T12:00:00Z');
  const at = ms => new Date(now + ms).toISOString();
  const win = (label, used, resetsAt, extra = {}) => ({ label, usedPercent: used, remainingPercent: used == null ? null : Math.max(0, 100 - used), resetsAt, ...extra });

  const five = win('5時間', 38, at(3 * 3600_000 + 10 * 60_000)), week = win('週次（7日間）', 22, at(4 * 86400_000));
  assert.equal(topWindow([five, week], now), five);
  assert.equal(topWindow([win('5時間', 90, at(-1000)), week], now), week, '時刻を過ぎた枠は今の値ではない');
  assert.equal(topWindow([win('5時間', null, null)], now), null);
  assert.equal(usedOf(win('x', 50, at(-1)), now), null);
  assert.deepEqual(chipState({ windows: [five, week] }, now), { kind: 'value', window: five, used: 38, high: false, limit: false });
  assert.equal(chipState({ windows: [win('5時間', 80, at(3600_000))] }, now).high, true);
  t.ok('使用率のいちばん高い枠を選び、時刻を過ぎた枠と不明を除く。80% から強い字', true);

  assert.equal(atLimit(win('5時間', 100, at(42 * 60_000)), now), true);
  assert.equal(atLimit({ label: '5時間', usedPercent: 99.5, remainingPercent: 0, resetsAt: at(60_000) }, now), true);
  assert.equal(atLimit(win('5時間', 100, null), now), false, '回復の時刻が分からなければ率のまま');
  assert.equal(chipState({ windows: [win('5時間', 100, at(60_000))] }, now).limit, true);
  assert.equal(percentText(99.6), '99%');
  assert.equal(percentText(100), '100%');
  assert.equal(percentText(null), '—');
  assert.match(resetText(five, now), /あと 3 時間 10 分で回復/);
  assert.match(resetText(win('5時間', 100, at(42 * 60_000)), now), /に回復（あと 42 分）/);
  assert.match(resetText(week, now), /に回復$/);
  t.ok('上限は回復の時刻が先のときだけ。100 に届かない率を 100% と丸めない。回復の目安', true);

  assert.deepEqual(chipState(null), { kind: 'unknown' });
  assert.deepEqual(chipState({ windows: [], message: '未対応' }), { kind: 'unknown' }, '枠が無くても一覧への入口を残す');
  assert.deepEqual(chipState({ windows: [], needsUsageLogin: true, accountId: 'a' }), { kind: 'auth' });
  assert.deepEqual(chipState({ windows: [win('5時間', null, null)] }), { kind: 'unknown' });
  const quota = { windows: [], accounts: [
    { label: 'ログイン中のアカウント', windows: [five] },
    { label: '仕事', accountId: 'work', windows: [], needsUsageLogin: true },
  ] };
  assert.equal(quotaOf(quota, '').label, 'ログイン中のアカウント');
  assert.equal(quotaOf(quota, 'work').label, '仕事');
  assert.equal(quotaOf(quota, 'gone'), null, '別のアカウントの値を代用しない');
  assert.equal(quotaOf({ windows: [five] }, 'work'), null);
  assert.equal(needsAuth(quotaOf(quota, 'work')), true);
  t.ok('Claude は会話で使うアカウントの枠。未認可も枠の無いものも「使用量 —」', true);

  assert.equal(shortLabel(week), '週次');
  assert.equal(shortLabel(win('Opus・週次', 1, null)), 'Opus・週次');
  const agy = antigravityQuota({ status: 'SUCCESS', num_turns: 0, command: { name: 'usage', data: { groups: [
    { name: 'Gemini Flash', buckets: [{ window: '5h', remaining_fraction: .9 }] },
    { name: 'Gemini Pro', buckets: [{ window: '5h', remaining_fraction: .7 }, { window: 'weekly', remaining_fraction: .82 }] },
    { name: 'Claude', buckets: [{ window: '5h', remaining_fraction: .86 }] },
  ] } } });
  assert.equal(agy.windows[1].group, 'Gemini Pro');
  assert.equal(shortLabel(agy.windows[1]), '5時間');
  const grouped = groupsOf(agy.windows, now);
  assert.equal(grouped.group, 'Gemini Pro');
  assert.equal(grouped.windows.length, 2);
  assert.equal(grouped.others, 2);
  assert.equal(grouped.below, 20);
  assert.equal(groupsOf([five, week], now).others, 0);
  t.ok('枠の名前の括弧書きとグループ名を外し、Antigravity はいちばん使っているグループだけを出す', true);

  // 1.5.2 の形（'All Models' の中のモデルごとのバケット）は、系統の名前の行になり、モデルの系統の行だけを選ぶ
  const perModel = antigravityQuota({ status: 'SUCCESS', num_turns: 0, command: { name: 'usage', data: { groups: [{ name: 'All Models', buckets: [
    'Gemini 4 Argon', 'Gemini 3.8 Flash', 'Gemini 3.7 Flash', 'Gemini 3.1 Pro', 'Claude Opus 5.5', 'Claude Sonnet 5.5',
  ].flatMap((name, i) => ['Low', 'High'].map(tier => ({ name: `${name} (${tier})`, remaining_fraction: [1, .75, .5, .5, .25, 0][i], reset_time: '1970-01-01T00:00:00Z' }))) }] } } });
  assert.equal(perModel.windows.length, 6);
  assert.deepEqual(windowsForModel(perModel.windows, 'gemini-3.8-flash-medium').map(w => w.label), ['Gemini 3.8 Flash']);
  assert.deepEqual(windowsForModel(perModel.windows, 'gemini-3.1-pro-high').map(w => w.label), ['Gemini 3.1 Pro']);
  assert.deepEqual(windowsForModel(perModel.windows, 'claude-sonnet-5-5-max').map(w => w.label), ['Claude Sonnet 5.5']);
  assert.equal(shortLabel(perModel.windows[1]), 'Gemini 3.8 Flash');
  assert.deepEqual(weekUsage({ accounts: [{ accountId: 'work', windows: perModel.windows.map(w => ({ ...w, resetsAt: null })) }] },
    'work', 'gemini-3.8-flash-medium'), { label: 'Gemini 3.8 Flash', used: 25, high: false });
  assert.deepEqual(weekUsage(agy, '', 'gemini-pro-high'), { used: agy.windows.find(w => w.minutes === 10080).usedPercent, high: false });
  assert.deepEqual(weekUsage(agy, '', 'other'), weekUsage(agy, '', 'gemini-pro-high'));
  assert.deepEqual(weekUsage({ windows: [
    { minutes: null, model: 'sonnet', label: 'Sonnet', usedPercent: 40 },
    { minutes: null, model: 'opus', label: 'Opus', usedPercent: 70 },
  ] }, '', 'claude-sonnet-4-6'), { label: 'Sonnet', used: 40, high: false });
  assert.equal(weekUsage({ accounts: [{ accountId: 'work', reason: 'error', windows: agy.windows }] }, 'work'), null);
  assert.equal(usedOf(perModel.windows[1], now), 25);
  t.ok('Antigravity のモデルごとの枠は、チップがモデルの系統の行だけを出す（リセットの時刻が無くても値を出す）', true);

  // 専用の枠（'Gemini 4 Argon'）は、識別語（4・argon）が全部モデル名に入るときだけ。Hydrogen は汎用の 'Gemini Models' に当たる
  const hq = antigravityQuota({ status: 'SUCCESS', num_turns: 0, command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: .9 }] },
    { name: 'Claude and GPT models', buckets: [{ window: 'weekly', remaining_fraction: .5 }] },
    { name: 'Gemini 4 Argon', buckets: [{ window: 'weekly', remaining_fraction: 0 }] }] } } });
  for (const id of ['gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-high', 'gemini-3.8-flash-low']) assert.deepEqual(windowsForModel(hq.windows, id).map(w => w.group), ['Gemini Models'], id);
  assert.deepEqual(windowsForModel(hq.windows, 'gemini-4-argon-high').map(w => w.group), ['Gemini 4 Argon']);
  assert.deepEqual(windowsForModel(hq.windows, 'claude-opus-5-5-high').map(w => w.group), ['Claude and GPT models']);
  t.ok('Antigravity: gemini-4-hydrogen-* は Gemini 4 Argon の枠でなく Gemini Models の枠', true);

  // ---- アカウントの行の週の使用量（入力欄と bot のページのアカウントの節）
  const later = new Date(Date.now() + 86400_000).toISOString();
  const weekly = (used, extra = {}) => ({ label: '週次（7日間）', minutes: 10080, usedPercent: used, resetsAt: later, ...extra });
  const accounts = { accounts: [
    { label: 'ログイン中', accountId: null, windows: [{ label: '5時間', minutes: 300, usedPercent: 70, resetsAt: later }, weekly(42)] },
    { label: 'OZ', accountId: 'acc-oz', windows: [weekly(5, { model: 'opus', label: '週次（Opus）' }), weekly(9)] },
    { label: 'Hot', accountId: 'acc-hot', windows: [weekly(100)] },
    { label: 'NoWeek', accountId: 'acc-5h', windows: [{ label: '5時間', minutes: 300, usedPercent: 12, resetsAt: later }] },
  ] };
  t.ok('週の使用量: ログイン中は accountId の無い行の週次（5 時間の枠は使わない）', JSON.stringify(weekUsage(accounts, '')) === '{"used":42,"high":false}', JSON.stringify(weekUsage(accounts, '')));
  t.ok('週の使用量: 登録のアカウントはその行の全体の週次（モデルの系統だけの週次は除く）', weekUsage(accounts, 'acc-oz')?.used === 9);
  t.ok(`週の使用量: ${HIGH}% 以上は強い見た目（high）`, weekUsage(accounts, 'acc-hot')?.high === true && weekUsage({ windows: [weekly(HIGH)] })?.high === true && weekUsage({ windows: [weekly(HIGH - 1)] })?.high === false);
  t.ok('週の使用量: 週の枠が無い・率が分からない・行が無いアカウントは null（先頭の行の値を借りない）',
    weekUsage(accounts, 'acc-5h') === null && weekUsage({ windows: [weekly(null)] }) === null && weekUsage(accounts, 'acc-gone') === null && weekUsage(null) === null);
  t.ok('週の使用量: 登録の無い使用量（accounts が無い）は、ログイン中だけが quota そのものの週次', weekUsage({ windows: [weekly(7)] }, '')?.used === 7 && weekUsage({ windows: [weekly(7)] }, 'acc-oz') === null);
  // Codex など（資格情報のアカウント）の使用枠: 全体の windows はログイン中、accounts の行に登録のアカウント
  const codex = { plan: 'plus', windows: [weekly(31)], accounts: [
    { accountId: null, label: 'Codex', ready: true, windows: [{ label: '5時間', minutes: 300, usedPercent: 3, resetsAt: later }, weekly(31)] },
    { accountId: 'acct-cx', label: 'Work', ready: true, windows: [weekly(64)] },
    { accountId: 'acct-off', label: 'Off', ready: false, windows: [] },
  ] };
  t.ok('週の使用量: Codex の使用枠も同じ形で引ける（ログイン中・登録のアカウント・資格情報の無いアカウントは null）',
    weekUsage(codex, '')?.used === 31 && weekUsage(codex, 'acct-cx')?.used === 64 && weekUsage(codex, 'acct-off') === null);
  t.ok('週の使用量: 時刻を過ぎた週次は今の値ではない（null）', weekUsage({ windows: [weekly(50, { resetsAt: new Date(Date.now() - 1000).toISOString() })] }) === null);

  // ---- 会話のモデルに合う枠への絞り込み（札と一覧の「この会話」の節）
  const pwin = (provider, used) => ({ label: `${provider} 枠`, usedPercent: used, resetsAt: later, provider });
  const mixed = [pwin('openrouter', 30), pwin('openai', 40), { label: 'x', usedPercent: 10, resetsAt: later }];
  assert.deepEqual(windowsForModel(mixed, 'openrouter/anthropic/x').map(w => w.provider ?? null), ['openrouter', null]);
  assert.deepEqual(windowsForModel(mixed, 'groq/y').map(w => w.provider ?? null), [null]);
  assert.deepEqual(windowsForModel([pwin('openrouter', 30), pwin('openai', 40)], 'zen/y'), []);
  assert.equal(windowsForModel(mixed, ''), mixed);
  const gwin = group => ({ label: `${group} 5時間`, usedPercent: 10, resetsAt: later, group });
  const agyWins = [gwin('Gemini Flash'), gwin('Gemini Pro'), gwin('Claude and GPT models')];
  assert.deepEqual(windowsForModel(agyWins, 'gemini-2.5-pro'), [agyWins[1]]);
  assert.deepEqual(windowsForModel(agyWins, 'claude-sonnet-4.5'), [agyWins[2]]);
  assert.equal(windowsForModel(agyWins, 'mystery-1'), agyWins);
  const cwin = (model, used) => ({ label: 'w', usedPercent: used, resetsAt: later, ...(model ? { model } : {}) });
  const claudeWins = [cwin(null, 10), cwin('Opus', 20), cwin('Sonnet', 30), cwin('Fable', 45)];
  assert.deepEqual(windowsForModel(claudeWins, 'claude-sonnet-4-5'), [claudeWins[0], claudeWins[2]]);
  assert.deepEqual(windowsForModel(claudeWins, 'claude-fable-5-2'), [claudeWins[0], claudeWins[3]]);
  assert.deepEqual(windowsForModel(claudeWins, 'claude-mythos-5-2'), [claudeWins[0], claudeWins[3]]);
  assert.deepEqual(windowsForModel(claudeWins, 'claude-mythos-5-1'), [claudeWins[0], claudeWins[3]]);
  t.ok('接続先・グループ・モデルの系統で会話の枠に絞る（Mythos は Fable の枠・系統が読めなければ全部・別の接続先は空）', true);

  // ---- 短い間隔の上限で止まっている枠（providerUsage の held。Issue #111）
  const heldSlots = [
    { model: 'swe-2-high', account: '', reason: 'recently_limited', until: at(3 * 60_000) },
    { model: 'swe-2-high', account: '', reason: 'recently_limited', until: at(10 * 60_000) },
    { model: 'swe-1-6', account: 'acct-work', reason: 'recently_limited', until: null },
    { model: 'swe-1-5', account: '', reason: 'recently_limited', until: at(-1000) },
  ];
  assert.equal(heldSlotOf(heldSlots, { model: 'swe-2-high' }, now), heldSlots[1], '同じ枠が複数なら解除のいちばん遅いもの');
  assert.equal(heldSlotOf(heldSlots, { model: '' }, now), heldSlots[1], 'モデルの分からない会話はどのモデルの枠にも合わせる');
  assert.equal(heldSlotOf(heldSlots, { model: 'swe-1-6' }, now), null, '別のアカウントの枠は合わせない');
  assert.equal(heldSlotOf(heldSlots, { model: 'swe-1-6', account: 'acct-work' }, now), heldSlots[2]);
  assert.equal(heldSlotOf(heldSlots, { model: 'swe-1-5' }, now), null, '見込みを過ぎた枠は止まっていない');
  assert.equal(heldSlotOf(undefined, { model: 'x' }, now), null);
  // アカウント全体の枠（model: null）はどのモデルの会話にも当たり、別のアカウントの枠は当たらない
  const wide = [{ model: null, account: '', reason: 'recently_limited', until: at(2 * 3600_000), window: 'five_hour' },
    { model: null, account: 'acct-work', reason: 'recently_limited', until: at(60_000) }];
  assert.deepEqual(heldSlotsFor(wide, { model: 'opus' }), [wide[0]]);
  assert.deepEqual(heldSlotsFor(wide, { model: 'opus', account: 'acct-work' }), [wide[1]]);
  assert.equal(heldSlotOf(wide, { model: 'sonnet' }, now), wide[0]);
  assert.deepEqual(heldSlotsFor(undefined, { model: 'opus' }), []);
  t.ok('帯の札: 会話の枠（アカウント・モデル）が短い上限で止まっていれば、その枠と解除の見込みを選ぶ', true);
}
