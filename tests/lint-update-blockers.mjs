#!/usr/bin/env node
/* ==================== 更新を止める理由と待ちカードの正本の lint ====================
   更新・再起動を止める理由は core/update-blockers.mjs の UPDATE_BLOCKER_REASONS、
   runtime.waiting に入るカードの種別は WAITING_CARD_POLICY に先に宣言する。

     node tests/lint-update-blockers.mjs

   検査すること:
   1. 理由の必須項目（layer / i18nKey / handover / surface / preNotice / retryable）と値の範囲
   2. blocksUpdate: true の待ち種別に、利用者が開ける場所（blockers か inbox）がある
   3. runtime.waiting への登録に kind があり、update-lock・runningWork・openWaitIds が policy を見る
   4. update-lock が返す理由が表にあり、表の i18nKey が ja/en にある
   5. desktop/lifecycle の既知の止め理由が表に残っている
   6. 自己診断: 見えない blocksUpdate・表外の理由・kind の無い登録を確実に落とす */
import './lib/source-read-guard.cjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UPDATE_BLOCKER_REASONS, WAITING_CARD_POLICY } from '../core/update-blockers.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CATALOG = 'core/update-blockers.mjs';
const SERVER = 'core/server.mjs';
const REASON_FIELDS = ['layer', 'i18nKey', 'handover', 'surface', 'preNotice', 'retryable'];
const LAYERS = new Set(['server', 'desktop', 'renderer']);
const SURFACES = new Set(['sessions', 'fixed-guidance']);
const RETRYABLE = new Set(['auto', 'manual', 'none']);
const VISIBLE = new Set(['runningWork', 'inbox', 'blockers', 'card']);
const REQUIRED_WAITING_KINDS = ['nativeReplayable', 'serverMcpTool', 'chromeHandoff', 'detachedSetting', 'detachedSecret', 'detachedThreadCwd', 'localRelay', 'remoteRelay'];
const LIFECYCLE_KEYS = [
  'lifecycle.store', 'lifecycle.distribution', 'lifecycle.independent', 'update.unavailable', 'update.busy', 'update.notDownloaded',
  'lifecycle.versionChanged', 'lifecycle.serverVersionRetry', 'lifecycle.serverVersionPending', 'errors.runningCheckFailed', 'app.update.draftNotKept', 'lifecycle.disconnected',
];

const problem = (rule, file, message, line = 0) => ({ rule, file, line, message });
const lookup = (tree, key) => key.split('.').reduce((node, part) => node?.[part], tree);

function i18nExists(tree, key) {
  const parts = key.split('.');
  const leaf = parts.pop();
  const node = lookup(tree, parts.join('.'));
  return typeof node?.[leaf] === 'string' || typeof node?.[`${leaf}_one`] === 'string' || typeof node?.[`${leaf}_other`] === 'string';
}

/** 正本ファイルそのものの問題。fake を差し込んで自己診断できるように引数で受ける */
export function catalogProblems({ reasons = UPDATE_BLOCKER_REASONS, policy = WAITING_CARD_POLICY } = {}) {
  const problems = [];
  for (const [id, row] of Object.entries(reasons)) {
    for (const field of REASON_FIELDS) {
      if (!(field in row)) problems.push(problem('update-blocker-field', CATALOG, `${id}: ${field} が無い。理由は正本で必ず宣言する`));
    }
    if (!LAYERS.has(row.layer)) problems.push(problem('update-blocker-layer', CATALOG, `${id}: layer が不正 (${String(row.layer)})`));
    if (!SURFACES.has(row.surface)) problems.push(problem('update-blocker-surface', CATALOG, `${id}: surface は sessions か fixed-guidance`));
    if (!RETRYABLE.has(row.retryable)) problems.push(problem('update-blocker-retryable', CATALOG, `${id}: retryable は auto / manual / none`));
    if (typeof row.i18nKey !== 'string' || !/^(server|desktop|ui):[^\s]+$/.test(row.i18nKey)) {
      problems.push(problem('update-blocker-i18n', CATALOG, `${id}: i18nKey は server:/desktop:/ui: 付きで書く`));
    }
    if (typeof row.preNotice !== 'boolean') problems.push(problem('update-blocker-prenotice', CATALOG, `${id}: preNotice は真偽値`));
  }
  for (const [kind, row] of Object.entries(policy)) {
    if (typeof row.blocksUpdate !== 'boolean') problems.push(problem('waiting-card-blocks', CATALOG, `${kind}: blocksUpdate は真偽値`));
    if (!Array.isArray(row.visibleIn) || !row.visibleIn.length || row.visibleIn.some(place => !VISIBLE.has(place))) {
      problems.push(problem('waiting-card-visible', CATALOG, `${kind}: visibleIn は runningWork / inbox / blockers / card から 1 つ以上`));
    } else if (row.blocksUpdate === true && !row.visibleIn.some(place => ['blockers', 'inbox'].includes(place))) {
      problems.push(problem('waiting-card-hidden', CATALOG, `${kind}: 更新を止められるのに、利用者が開ける場所（blockers か inbox）が無い`));
    }
  }
  for (const kind of REQUIRED_WAITING_KINDS) {
    if (!policy[kind]) problems.push(problem('waiting-card-required', CATALOG, `${kind}: runtime.waiting の種別が正本に無い`));
  }
  const catalogKeys = Object.values(reasons).map(row => row.i18nKey?.split(':').slice(1).join(':')).filter(Boolean);
  for (const key of LIFECYCLE_KEYS) {
    if (!catalogKeys.includes(key)) problems.push(problem('update-blocker-lifecycle-key', CATALOG, `${key}: desktop/lifecycle の既知の止め理由が正本に無い`));
  }
  return problems;
}

/** core/server.mjs の配線の問題。source を差し替えて自己診断できるようにする */
export function wiringProblems(source, { reasons = UPDATE_BLOCKER_REASONS } = {}) {
  const problems = [];
  const registrations = [...source.matchAll(/runtime\.waiting\.set\(\s*[^,]+,\s*\{/g)];
  if (!registrations.length) problems.push(problem('waiting-card-registration', SERVER, 'runtime.waiting への登録が見つからない（検査の対象を外れていないか）'));
  for (const match of registrations) {
    const body = source.slice(match.index, match.index + 900);
    if (!/\bkind\b/.test(body)) problems.push(problem('waiting-card-kind', SERVER, 'runtime.waiting への登録に kind が無い。waitingCardKind か assertWaitingCardKind を通す', lineOf(source, match.index)));
  }
  const lockStart = source.indexOf("if (data?.type === 'update-lock')");
  const lockEnd = source.indexOf("if (data?.type === 'update-unlock')", lockStart);
  const lock = lockStart >= 0 && lockEnd > lockStart ? source.slice(lockStart, lockEnd) : '';
  if (!lock) problems.push(problem('update-lock-missing', SERVER, 'update-lock の本文が見つからない'));
  else {
    if (!lock.includes('UPDATE_BLOCKER_REASONS')) problems.push(problem('update-lock-catalog', SERVER, 'update-lock が UPDATE_BLOCKER_REASONS を見ていない', lineOf(source, lockStart)));
    if (!lock.includes('waitBlocksUpdate(wait)')) problems.push(problem('update-lock-wait-policy', SERVER, 'update-lock が待ちカードを WAITING_CARD_POLICY 経由で判じていない', lineOf(source, lockStart)));
    if (!lock.includes('reasons: detailed')) problems.push(problem('update-lock-all-reasons', SERVER, 'update-lock が reasons（当たった理由の全部）を返していない', lineOf(source, lockStart)));
    for (const match of lock.matchAll(/reasonEntry\('([^']+)'/g)) {
      if (!reasons[match[1]]) problems.push(problem('update-lock-unknown-reason', SERVER, `${match[1]}: UPDATE_BLOCKER_REASONS に無い理由を返している`, lineOf(source, lockStart + match.index)));
    }
  }
  const openWaits = sliceBetween(source, 'const openWaitIds', '/** 完了通知の本文');
  if (!openWaits.includes('waitAttachesToTurn')) problems.push(problem('open-wait-policy', SERVER, 'openWaitIds が WAITING_CARD_POLICY を見ていない'));
  if (/!w\.relay|!w\.remote/.test(openWaits)) problems.push(problem('open-wait-adhoc', SERVER, 'openWaitIds で relay/remote を個別に手書きしている。WAITING_CARD_POLICY に寄せる'));
  const running = sliceBetween(source, 'async function runningWork()', '/** 委譲の行に、worktree');
  if (!running.includes('waitCountsAsWork')) problems.push(problem('running-work-policy', SERVER, 'runningWork の件数が WAITING_CARD_POLICY を見ていない'));
  if (/permissions\.filter\(\(p\)\s*=>\s*!p\.relay/.test(running)) problems.push(problem('running-work-adhoc', SERVER, 'runningWork で中継の複製を手書きで外している。WAITING_CARD_POLICY に寄せる'));
  const prenoticeStart = source.indexOf('function updatePreStops');
  const prenotice = prenoticeStart >= 0 ? source.slice(prenoticeStart, prenoticeStart + 6000) : '';
  if (!prenotice.includes('UPDATE_BLOCKER_REASONS') || !prenotice.includes('waitBlocksUpdate')) {
    problems.push(problem('prenotice-catalog', SERVER, '更新を押す前の印が UPDATE_BLOCKER_REASONS / WAITING_CARD_POLICY を見ていない'));
  }
  return problems;
}

function sliceBetween(source, startMarker, endMarker, startAt = 0) {
  const start = source.indexOf(startMarker, startAt);
  if (start < 0) return '';
  const end = source.indexOf(endMarker, start + startMarker.length);
  return end > start ? source.slice(start, end) : source.slice(start);
}
const lineOf = (source, index) => source.slice(0, index).split('\n').length;

export function i18nProblems({ root = ROOT, reasons = UPDATE_BLOCKER_REASONS } = {}) {
  const problems = [];
  for (const lang of ['ja', 'en']) {
    const trees = new Map();
    const treeOf = ns => {
      if (!trees.has(ns)) {
        const file = path.join(root, 'web/locales', lang, `${ns}.json`);
        trees.set(ns, JSON.parse(readFileSync(file, 'utf8')));
      }
      return trees.get(ns);
    };
    for (const [id, row] of Object.entries(reasons)) {
      const [ns, key] = String(row.i18nKey).split(':');
      if (!key || !i18nExists(treeOf(ns), key)) {
        problems.push(problem('update-blocker-i18n-missing', `web/locales/${lang}/${ns}.json`, `${id}: ${row.i18nKey} が ${lang} の辞書に無い`));
      }
    }
  }
  return problems;
}

export function lintRepo({ root = ROOT } = {}) {
  const source = readFileSync(path.join(root, 'core/server.mjs'), 'utf8');
  return { problems: [...catalogProblems(), ...wiringProblems(source), ...i18nProblems({ root })] };
}

/* ==================== 自己診断 ==================== */
export function selftest(log = console.log) {
  const hidden = { ...WAITING_CARD_POLICY, plantedHidden: { blocksUpdate: true, visibleIn: ['card'] } };
  const unknownReasonLock = "if (data?.type === 'update-lock') { reasonEntry('plantedUnknown'); } if (data?.type === 'update-unlock') {}";
  const noKind = 'runtime.waiting.set(id, { settle, payload });';
  const cases = [
    ['今の正本と配線は合格', () => lintRepo().problems.length === 0],
    ['blocksUpdate なのに開ける場所が無い種別を足すと落ちる', () => catalogProblems({ policy: hidden }).some(p => p.rule === 'waiting-card-hidden' && p.message.includes('plantedHidden'))],
    ['表に無い理由を返すと落ちる', () => wiringProblems(unknownReasonLock).some(p => p.rule === 'update-lock-unknown-reason')],
    ['kind の無い待ち登録は落ちる', () => wiringProblems(noKind).some(p => p.rule === 'waiting-card-kind')],
  ];
  let failed = 0;
  for (const [name, run] of cases) {
    let ok = false;
    try { ok = Boolean(run()); } catch { ok = false; }
    log(`${ok ? 'ok' : 'FAIL'}  ${name}`);
    if (!ok) failed++;
  }
  return failed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) process.exit(selftest() ? 1 : 0);
  const { problems } = lintRepo();
  for (const p of problems) console.error(`${p.file}${p.line ? ':' + p.line : ''}  [${p.rule}]  ${p.message}`);
  if (!problems.length) console.log(`更新を止める理由と待ちカード: 問題はありません（理由 ${Object.keys(UPDATE_BLOCKER_REASONS).length} 個・待ち種別 ${Object.keys(WAITING_CARD_POLICY).length} 個）`);
  process.exit(problems.length ? 1 : 0);
}
