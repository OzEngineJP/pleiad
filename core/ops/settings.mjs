// settings.*: 設定の一覧（defineSetting）と、そこから作る操作（list・get・schema・set）。
// 設定を 1 つ足しても MCP のツールと CLI のサブコマンドは増えない。ここに 1 件書けば settings.list / get / schema / set に出る。
// どの画面・どのホストで出すかは各設定の shows（必須。書き方は web/shows-rule.mjs）。足したら node scripts/generate-setting-shows.mjs で写しを作る。
// 値は ctx から読む（サーバーが渡す。prefs.json と、自分のモジュールの持つ値）。秘密は持たない（返す前の伏せ字は registry が最後の網で掛ける）。
//
// 同期（Plus の同期）: sync: false の設定はほかの PC へ運ばない。パス・機械に固有の値・アカウント・
//   関所に関わるもの（human-only・guarded・riskOf）・読むだけのものが当たる。全部の判断は tests/unit/ops-settings.mjs の表。
//   運ぶのは、そのうちアカウントの範囲に置ける設定の、アカウントの層の値だけ（core/plus/sync/settings.mjs）。
// 範囲（docs/specs/host.md。core/settings-scope.mjs）: settings.get・list・set・reset は scope（account・host・folder）と
//   folder を受ける。省くとこの PC（アカウントにしか置けない設定はアカウント）。置ける範囲は prefKeys の範囲の表で決まり、危険度は範囲で変わらない
//   （human-only はアカウントでも人だけ）。get・list は値と出どころ（folder・host・account・default）を返す。
//   フォルダーの新しい行は FOLDER_LIMIT 件までで、上限なら断る（古い行を押し出さない）。agent からは実在するフォルダーにだけ作れる。
// 書き方: settings.set は write の操作で、設定ごとの危険度は defineSetting の risk と riskOf（関所を緩める向きだけ guarded）で決まる。
//   write の設定は agent も通す。guarded は会話の承認モードで決まり（承認なしのモードは通す・それ以外は承認カード・束縛なしは NEEDS_UI）、
//   human-only（承認モード・アカウント）は agent の一覧にも set にも出ない。
// 検査と保存は、画面の WS コマンド setPref と同じこの定義を通る（どの口から変えても同じ検査・同じ配信）。サーバーの状態に触る保存は ctx.writes、
// 検査に要るサーバーの知識（エージェントの有無・モデルの語彙・アカウント）は ctx.host から借りる（core/server.mjs の opsDeps）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { acceptOwnerValueS1 } from '../legacy-names.mjs';
import { agentT, LOCALE_SETTINGS, t } from '../i18n.mjs';
import { DEFAULT_COMPACTION_SETTINGS, IDLE_COMPACTION_AGENTS, normalizeCompactionSettings } from '../compaction-settings.mjs';
import { DEFAULTS as ROUTING_DEFAULTS, normalizeSettings as normalizeRoutingSettings, migrateLegacySettings as migrateRoutingSettings, routingScopeErrorKey, RoutingSettingsError, RETIRED_KEYS as ROUTING_RETIRED_KEYS } from '../delegation-routing.mjs';
import { KINDS as CONTEXT_KINDS, normalizeKind as normalizeContextKind } from '../context-settings.mjs';
import { validBrowserPref } from '../../web/browser-confirm-policy.mjs';
import { computerUsePrefs, validComputerUse } from '../../web/computer-prefs.mjs';
import { ACCESS_LEVELS, browserAccessOf, browserAccessWrites, browserSitesOf, browserSitesSteps, browserSitesWrites, chromeProfilesError, computerAccessFlags, computerAccessOf, loosensAccess, profilesLoosen, sitesLoosen } from '../../web/operation-access.mjs';
import { validProfileNotes, validProfileRef } from '../../web/chrome-profile-model.mjs';
import { DEFAULT_CHROME_IDLE_CLOSE_MINUTES, MIN_CHROME_IDLE_CLOSE_MINUTES, MAX_CHROME_IDLE_CLOSE_MINUTES } from '../chrome/close-window.mjs';
import { CHROME_WINDOW_REUSE, DEFAULT_CHROME_WINDOW_BACKGROUND, DEFAULT_CHROME_WINDOW_REUSE } from '../chrome/window-reuse.mjs';
import { DEFAULTS as VOICE_DEFAULTS, LOCAL_QWEN, LOCAL_STT_2B, normalizeVoiceSettings, VoiceSettingsError } from '../voice/settings.mjs';
import { DEFAULT_PC_SETTINGS, normalizePcSettings } from '../notify/policy.mjs';
import { ACCOUNT, DEFAULT, FIELD_KEYS, FOLDER, FOLDER_LIMIT, HOST, PER_BACKEND_KEYS, SCOPES, SCOPE_TABLE, allowedScopes, defaultScope, fieldSources, foldersAsRepoDefaults, layersOf, scoped, sourceOf, viewAt, withoutScopedValue } from '../settings-scope.mjs';
import { routingVersion } from '../routing-history.mjs';
import { AGENTS } from '../backends/agents.mjs';
import { ANYWHERE, DESKTOP_PC, PC_HOST } from '../../web/shows-rule.mjs';
import { defineOp, defineSetting, OpError, stableStringify } from './registry.mjs';
import { clipText } from './host.mjs';
import { maxRisk } from './policy.mjs';

const prefs = async (ctx) => (await ctx.prefs?.()) ?? {};
const fromPrefs = (key) => async (ctx) => (await prefs(ctx))[key];
const loose = z.any();
const same = (a, b) => stableStringify(a) === stableStringify(b);

// 画面（人間）には従来の文（server 辞書。画面の言語）、agent には code と detail（会話の言語）で返す
const invalid = (ctx, detail, human) => new OpError('INVALID', human && ctx.principal?.by === 'human' ? human : agentT(ctx.locale, 'ops.errors.INVALID', { detail }));

const site = z.object({ origin: z.string(), mode: z.string().optional(), profile: z.string().optional() }).passthrough();
// エージェントごとの行は、会話を離れた後の自動の圧縮を持つエージェント（エージェントの記述）から作る。
// 数（minTokens・delegatedHeadroom・delayMinutes）は固定の値で、答えには載せるが、書くときは前の版の画面・保存済みの値が来ても受けて捨てる
const idleRow = z.object({ enabled: z.boolean(), delayMinutes: z.number().int() });
const compaction = z.object({
  enabled: z.boolean(), minTokens: z.number().int(), delegatedHeadroom: z.number().int(),
  ...Object.fromEntries(IDLE_COMPACTION_AGENTS.map((id) => [id, idleRow])),
});
const compactionPatch = z.object({
  enabled: z.boolean(), minTokens: z.number().int(), delegatedHeadroom: z.number().int(),
  ...Object.fromEntries(IDLE_COMPACTION_AGENTS.map((id) => [id, idleRow.partial()])),
}).partial();

const S = (key) => `agent:settings.${key}`;
const WRITE_ABOUT = 'Only changes the display or a default choice; it does not touch the conversation gates (approval mode, permissions)';
const PICK_ABOUT = 'Only picks among options a human made; it does not touch the conversation gates';
const NARROW_ABOUT = 'Narrowing the gate (the confirmation on, a site or app permission removed) is write; loosening it is raised to guarded by riskOf';

// ---- 検査（normalize）。{ after, arg?, view? } を返す。after は書いたあとの値、arg は write に渡すもの、view は承認カードの前後（読んだ値と形が違うとき）

/** ふつうの prefs のキー: 検査して保存する。nullable の設定は null で既定に戻す（prefs から消える） */
const plainPref = (key, check, { nullable = false } = {}) => ({
  normalize: async (ctx, value, extra) => {
    if (value === null && !nullable) throw invalid(ctx, `${key}: null`);
    return { after: value === null ? null : await check(ctx, value, extra) };
  },
  write: (ctx, value, { backend }) => ctx.writes.pref(key, value, backend),
});

const knownValue = (key) => async (ctx, value, { backend }) => {
  if (backend !== undefined && !ctx.host.hasBackend(backend)) throw invalid(ctx, `backend: ${backend}`, t('agents.unknown'));
  if (!(await ctx.host.knows(key, value, backend))) throw invalid(ctx, `${key}: ${clipText(ctx, String(value), 80).text}`);
  return value;
};

const sitesKey = (row) => `${row?.agent ?? ''}|${row?.profile ?? ''}|${row?.origin ?? ''}`;
const sitesOfMode = (rows, mode) => new Set((Array.isArray(rows) ? rows : []).filter((row) => row?.mode === mode).map(sitesKey));
/**
 * 「常に許可」の行が増えた（または ask から always に変わった）とき、「確認する」の行を消した（または always に変えた）ときに関所を緩める。
 * 「確認する」の行は、同じサイトのほかの「常に」の行を止めている（web/operation-access.mjs の siteVetoed）ので、消すのも緩める向きに数える
 */
const sitesRiskOf = (before, after) => {
  const had = sitesOfMode(before, 'always');
  const asks = sitesOfMode(after, 'ask');
  return [...sitesOfMode(after, 'always')].some((k) => !had.has(k)) || [...sitesOfMode(before, 'ask')].some((k) => !asks.has(k)) ? 'guarded' : 'write';
};
const siteExample = { origin: 'https://a.example', mode: 'always', agent: 'claude' };
const askSiteExample = { ...siteExample, mode: 'ask' };
/** computerUse の読んだ値に、2 つのスイッチから作る権限（access）を添える */
const withComputerAccess = (cu) => ({ ...cu, access: computerAccessOf(cu) });

const confirmRiskOf = (before, after) => (before === true && after !== true ? 'guarded' : 'write');
const confirmExamples = [{ before: true, after: false, risk: 'guarded' }, { before: false, after: true, risk: 'write' }];

/**
 * 実行ファイルの選択（設定 › エージェント設定）の設定を 1 つ作る。id はエージェントの id、cli は記述の cli。
 * 機械に固有のパスで、選んだ先がエージェントとして動くので guarded。null は「自動」（core/cli-installation.mjs が候補から選ぶ）。
 * 書いた後の切り替え（保留・app-server の起こし直し）は savePref が進める
 */
const cliPathSetting = (id, cli) => {
  const key = cli.prefKey;
  // クラウドのホストに入っているエージェントは実行ファイルを選ばない
  return defineSetting({ key, shows: PC_HOST, sync: false, summary: S(key), risk: 'guarded',
    schema: z.string().nullable(), default: null, read: fromPrefs(key),
    normalize: async (ctx, value) => {
      if (value === null) return { after: null };
      if (typeof value !== 'string' || !value.trim()) throw invalid(ctx, `${key}: ${JSON.stringify(value)}`);
      const probe = await ctx.host?.cliSelectionProbe?.(id);
      if (!probe) return { after: value.trim() };
      const probed = probe(value.trim());
      if (!probed?.exists) throw invalid(ctx, `${key}: ${value.trim()} does not exist`, t('cliSelection.missing'));
      return { after: probed.path ?? value.trim() };
    },
    write: (ctx, v) => ctx.writes.pref(key, v) });
};

export const settings = [
  defineSetting({ key: 'locale', shows: ANYWHERE, summary: S('locale'), risk: 'write', riskReason: `Display language. ${WRITE_ABOUT}`, prefKeys: ['locale'],
    schema: z.enum(['auto', 'ja', 'en']), default: 'auto', read: fromPrefs('locale'),
    ...plainPref('locale', (ctx, v) => { if (!LOCALE_SETTINGS.includes(v)) throw invalid(ctx, `locale: ${v}`, t('errors.unknownLocale', { value: v })); return v; }) }),
  defineSetting({ key: 'backend', shows: ANYWHERE, summary: S('backend'), risk: 'write', riskReason: `The default agent for new conversations. ${PICK_ABOUT}`,
    schema: z.string(), default: '', read: fromPrefs('backend'),
    ...plainPref('backend', (ctx, v) => { if (typeof v !== 'string' || !ctx.host.hasBackend(v)) throw invalid(ctx, `backend: ${clipText(ctx, String(v), 40).text}`, t('agents.unknown')); return v; }) }),
  // 範囲の層から外す（settings.reset）のは、モジュールが持つ状態と順を崩すので断る（botEnabled・memoryAutoLearn・plyInstructions の reset: false）
  defineSetting({ key: 'botEnabled', shows: ANYWHERE, summary: S('botEnabled'), risk: 'human-only', sync: false, reset: false,
    prefKeys: ['botEnablement'], schema: z.boolean(), default: false,
    read: async (ctx) => (await ctx.botEnablement?.load())?.enabled,
    write: (ctx, value) => ctx.botEnablement.set(value, (saved) => ctx.writes.pref('botEnablement', saved)),
  }),
  // 旧全体設定の 4 件（memoryLearn*・memoryAutoLearn）は bot ごとの設定へ写すために 1 回だけ読む。画面の保存は通すが、agent の操作（一覧・取得・設定）には出さない（agentHidden）
  defineSetting({ key: 'memoryLearnBackend', shows: ANYWHERE, agentHidden: true, summary: S('memoryLearnBackend'), risk: 'write', riskReason: PICK_ABOUT,
    schema: z.string(), default: '', read: fromPrefs('memoryLearnBackend'),
    ...plainPref('memoryLearnBackend', (ctx, v) => { if (v !== '' && !ctx.host.hasBackend(v)) throw invalid(ctx, `memoryLearnBackend: ${clipText(ctx, String(v), 40).text}`); return v; }) }),
  defineSetting({ key: 'memoryLearnAt', shows: ANYWHERE, agentHidden: true, summary: S('memoryLearnAt'), risk: 'write', riskReason: WRITE_ABOUT,
    schema: z.string(), default: '02:00', read: fromPrefs('memoryLearnAt'),
    ...plainPref('memoryLearnAt', (ctx, v) => { if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw invalid(ctx, 'memoryLearnAt: HH:MM'); return v; }) }),
  defineSetting({ key: 'memoryLearnPaused', shows: ANYWHERE, agentHidden: true, summary: S('memoryLearnPaused'), risk: 'write', riskReason: WRITE_ABOUT,
    schema: z.boolean(), default: false, read: fromPrefs('memoryLearnPaused'),
    ...plainPref('memoryLearnPaused', (ctx, v) => { if (typeof v !== 'boolean') throw invalid(ctx, 'memoryLearnPaused: boolean'); return v; }) }),
  defineSetting({ key: 'memoryAutoLearn', shows: ANYWHERE, agentHidden: true, summary: S('memoryAutoLearn'), risk: 'write', riskReason: `The switch for automatic memory organization and conversation summaries. Default off; existing users migrate to off once. ${WRITE_ABOUT}`,
    prefKeys: ['memoryAutoLearn', 'memoryLearnFrom', 'memoryLearnPaused'], schema: z.boolean(), default: false, reset: false,
    read: async (ctx) => { const p = await prefs(ctx); return p.memoryAutoLearn === true && p.memoryLearnPaused !== true; },
    normalize: async (ctx, value, extra) => {
      if (value === null) throw invalid(ctx, 'memoryAutoLearn: null');
      if (typeof value !== 'boolean') throw invalid(ctx, 'memoryAutoLearn: boolean');
      return { after: value, arg: value };
    },
    // ON（fail-closed の順。途中の保存が失敗しても有効なまま残らない）: 先にスイッチを落とし、
    //   世代（memoryLearnFrom）と「止める」の解除を書き、有効化は最後に書く。
    //   世代は OFF でも消さず、ON のたびに前の値+1（OFF で消すと、同じ ms の OFF→ON で次の世代が前の世代と同じ値になる。
    //   OFF の間も残った値は genOf が使わない）。すでに true の状態で true を書き直すときも同じ順（途中は必ず OFF）
    //   OFF: スイッチを落とすだけ（落ちなければ有効のまま＝安全側）
    write: async (ctx, v) => {
      if (v === true) {
        await ctx.writes.pref('memoryAutoLearn', false);
        const from = Math.max(Date.now(), (await prefs(ctx)).memoryLearnFrom ?? 0) + 1;
        await ctx.writes.pref('memoryLearnFrom', from);
        await ctx.writes.pref('memoryLearnPaused', null);
        await ctx.writes.pref('memoryAutoLearn', true);
      } else {
        await ctx.writes.pref('memoryAutoLearn', false);
      }
    } }),
  defineSetting({ key: 'model', shows: ANYWHERE, summary: S('model'), risk: 'write', riskReason: `The default model for new conversations. ${PICK_ABOUT}`,
    schema: z.string(), default: '', read: fromPrefs('model'), ...plainPref('model', knownValue('model')) }),
  defineSetting({ key: 'effort', shows: ANYWHERE, summary: S('effort'), risk: 'write', riskReason: `The default thinking depth for new conversations. ${PICK_ABOUT}`,
    schema: z.string(), default: '', read: fromPrefs('effort'),
    ...plainPref('effort', (ctx, v) => { if (typeof v !== 'string' || !/^[a-z]{0,20}$/.test(v)) throw invalid(ctx, `effort: ${clipText(ctx, String(v), 40).text}`); return v; }) }),
  // エージェントのシェルのツール。エージェントごとに native（エージェントのもの）か ply（Pleiad の pleiad_shell だけ）。渡した分を重ねる。
  // null で全部を既定（エージェントの記述の shellDefault）に戻す。pleiad_shell も会話の承認モードで聞くので、どちらへ替えても関所は緩まない
  defineSetting({ key: 'shellTool', shows: ANYWHERE, summary: S('shellTool'), risk: 'write', riskReason: `Which shell tool each agent uses: its own, or Pleiad's pleiad_shell, which asks for approval under the same approval modes. ${PICK_ABOUT}`,
    prefKeys: ['shellTool'], schema: z.record(z.string(), z.preprocess(acceptOwnerValueS1, z.enum(['native', 'ply']))), default: {}, read: async (ctx) => (await prefs(ctx)).shellTool ?? {},
    normalize: async (ctx, v) => {
      if (v === null) return { after: null };
      const rows = v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v) : null;
      if (!rows || rows.some(([id, choice]) => !/^[a-z][a-z0-9-]{0,30}$/.test(id) || !['native', 'ply', 'pleiad'].includes(choice))) throw invalid(ctx, `shellTool: ${clipText(ctx, JSON.stringify(v), 80).text}`);
      const normalized = Object.fromEntries(rows.map(([id, choice]) => [id, acceptOwnerValueS1(choice)]));
      return { after: { ...((await prefs(ctx)).shellTool ?? {}), ...normalized } };
    },
    write: (ctx, v) => ctx.writes.pref('shellTool', v) }),
  // 入力欄（設定 › 入力）。どちらも既定はオン
  defineSetting({ key: 'composer.historyRecall', shows: ANYWHERE, summary: S('composer.historyRecall'), risk: 'write', riskReason: `Whether Up in the message box recalls sent messages. ${WRITE_ABOUT}`,
    prefKeys: ['composerHistoryRecall'], schema: z.boolean(), default: true, read: fromPrefs('composerHistoryRecall'),
    normalize: (ctx, v) => { if (typeof v !== 'boolean') throw invalid(ctx, 'composer.historyRecall: boolean'); return { after: v }; },
    write: (ctx, v) => ctx.writes.pref('composerHistoryRecall', v) }),
  defineSetting({ key: 'composer.suggestions', shows: ANYWHERE, summary: S('composer.suggestions'), risk: 'write',
    riskReason: `Whether a predicted next message is shown in the empty message box. Only agents that can produce it honor this (capability promptSuggestions: 'native' in-turn, or covered via suggestNext — the latter spends a little usage). ${WRITE_ABOUT}`,
    prefKeys: ['composerSuggestions'], schema: z.boolean(), default: true, read: fromPrefs('composerSuggestions'),
    normalize: (ctx, v) => { if (typeof v !== 'boolean') throw invalid(ctx, 'composer.suggestions: boolean'); return { after: v }; },
    write: (ctx, v) => ctx.writes.pref('composerSuggestions', v) }),
  // この PC に出す通知の種類（設定 › 通知 › この PC。アカウントの範囲）。渡した項目だけを重ねる。前の版は notify.json の pc（core/notify/settings.mjs）
  defineSetting({ key: 'notify.events', shows: ANYWHERE, sync: false, summary: S('notify.events'), risk: 'write', riskReason: `Which events (done, reply needed, failed) show a desktop notification. ${WRITE_ABOUT}`,
    prefKeys: ['notifyEvents'], schema: z.object({ done: z.boolean(), reply: z.boolean(), failed: z.boolean() }),
    writeSchema: z.object({ done: z.boolean(), reply: z.boolean(), failed: z.boolean() }).partial().strict(), default: DEFAULT_PC_SETTINGS,
    read: async (ctx) => { const v = (await prefs(ctx)).notifyEvents; return v && typeof v === 'object' ? normalizePcSettings(v) : undefined; },
    normalize: (ctx, patch, { before }) => ({ after: normalizePcSettings(patch, normalizePcSettings(before)) }),
    write: (ctx, v) => ctx.writes.pref('notifyEvents', v) }),
  // Pleiad Plus の画面の記憶。ログイン時に両方へ仮想のキー plus を選んだ案内を閉じた印（plus.autoNoticeSeen）と、
  // 入口を出す印（plus.entrance。リンク pleiad://plus/enable が立てる。visibility: optin の間だけ効く）
  defineSetting({ key: 'plus', shows: ANYWHERE, sync: false, summary: S('plus'), risk: 'write', riskReason: `Dismissed notices and the opt-in mark for Pleiad Plus. ${WRITE_ABOUT}`,
    prefKeys: ['plus'], schema: loose, default: {}, read: async (ctx) => (await prefs(ctx)).plus ?? {},
    normalize: (ctx, v) => { if (v === null) return { after: null }; if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !['autoNoticeSeen', 'entrance'].includes(k) || typeof v[k] !== 'boolean')) throw invalid(ctx, 'plus: {autoNoticeSeen:boolean,entrance:boolean}'); return { after: v }; },
    write: (ctx, v) => ctx.writes.pref('plus', v) }),
  // 一覧の行を送り始める門。画面に案内が出た行き先だけが入る内部の記録。書き込みは足す方向にだけまとめ、共有ホストのメンバーは書けない
  defineSetting({ key: 'rowsNoticeShown', shows: ANYWHERE, agentHidden: true, sync: false, summary: S('rowsNoticeShown'), risk: 'write', riskReason: `Only records that the privacy notice for row syncing was shown; it does not expose conversation contents. ${WRITE_ABOUT}`,
    schema: z.array(z.string().min(1).max(200)), default: [], read: fromPrefs('rowsNoticeShown'),
    normalize: (ctx, v) => {
      if (!Array.isArray(v) || v.some(x => typeof x !== 'string' || !x || x.length > 200)) throw invalid(ctx, 'rowsNoticeShown: string[]');
      return { after: [...new Set(v)] };
    },
    write: (ctx, v, { before }) => ctx.writes.pref('rowsNoticeShown', [...new Set([...(before ?? []), ...v])]) }),
  // 承認モードは人間だけが変える。agent には出さない
  defineSetting({ key: 'mode', shows: ANYWHERE, sync: false, summary: S('mode'), risk: 'human-only', schema: z.string(), default: '', read: fromPrefs('mode'), ...plainPref('mode', knownValue('mode')) }),
  // 既定のアカウントを替えると、新しい会話が別の契約・課金で動く。アカウントは human-only
  defineSetting({ key: 'claudeAccount', shows: PC_HOST, sync: false, summary: S('claudeAccount'), risk: 'human-only', schema: z.string().nullable(), default: null, read: fromPrefs('claudeAccount'),
    ...plainPref('claudeAccount', async (ctx, v) => { if (!(await ctx.host.accountIds()).includes(v)) throw invalid(ctx, `claudeAccount: ${clipText(ctx, String(v), 40).text}`); return v; }, { nullable: true }) }),
  // 読むのは既定のエージェントの行（backends[backend].account）なので、出どころもその行で見る（perBackend）
  defineSetting({ key: 'account', shows: PC_HOST, sync: false, perBackend: true, summary: S('account'), risk: 'human-only', schema: z.string().nullable(), default: null,
    read: async (ctx) => { const p = await prefs(ctx); return p.backends?.[p.backend]?.account ?? null; },
    ...plainPref('account', async (ctx, v, { backend }) => {
      if (!backend || !ctx.host.hasBackend(backend) || !(await ctx.host.accountIds(backend)).includes(v)) throw invalid(ctx, 'account');
      return v;
    }, { nullable: true }) }),
  // フォルダーの範囲の値（人が選んだもの）を、前の形（フォルダー → { backend, mode, model, effort, account, endpoint, worktree }）で読むだけ。
  // 書くのは settings.set の scope: folder。範囲の移行の前は、前の版が送信のたびに覚えた prefs の repoDefaults
  defineSetting({ key: 'repoDefaults', shows: ANYWHERE, sync: false, summary: S('repoDefaults'), risk: 'read', prefKeys: ['repoDefaults'],
    schema: z.record(z.string(), z.unknown()), default: {},
    read: async (ctx) => { const p = await prefs(ctx); return scoped(p) ? foldersAsRepoDefaults(p) : p.repoDefaults; } }),
  // そのフォルダーの新しい会話を worktree で始めるか（フォルダーの範囲だけ。folderChoice の worktree）
  defineSetting({ key: 'worktree', shows: ANYWHERE, sync: false, summary: S('worktree'), risk: 'write', riskReason: `Whether new conversations in a folder start in a git worktree. ${PICK_ABOUT}`,
    schema: z.boolean().nullable(), default: false, read: fromPrefs('worktree'),
    ...plainPref('worktree', (ctx, v) => { if (typeof v !== 'boolean') throw invalid(ctx, 'worktree: boolean'); return v; }, { nullable: true }) }),
  defineSetting({ key: 'compaction.auto', shows: ANYWHERE, summary: S('compaction.auto'), risk: 'write', riskReason: `Auto compaction on or off, overall and per agent. The numbers (threshold, headroom, delay) are fixed and an old value in the input is accepted and ignored. ${WRITE_ABOUT}`, prefKeys: ['autoCompaction'],
    schema: compaction, writeSchema: compactionPatch, default: DEFAULT_COMPACTION_SETTINGS, read: (ctx) => ctx.compactionSettings?.(),
    normalize: (ctx, input, { before }) => {
      try {
        return { after: normalizeCompactionSettings({ ...before, ...input, ...Object.fromEntries(IDLE_COMPACTION_AGENTS.map((id) => [id, { ...before[id], ...input[id] }])) }) };
      } catch (e) { throw invalid(ctx, 'compaction.auto', String(e?.message ?? e)); }
    },
    write: (ctx, value, { input } = {}) => ctx.writes.compaction(value, input) }),
  // 試験的な機能「会話の区切りで、記録から組み立て直す」。次の区切りから効く。入れても関所（承認モード・許可）には触れない
  defineSetting({ key: 'contextRebuild', shows: ANYWHERE, summary: S('contextRebuild'), risk: 'write', riskReason: `At conversation boundaries, passes a handoff rebuilt from Pleiad's records instead of asking the agent for a summary. ${WRITE_ABOUT}`,
    prefKeys: ['contextRebuild'], schema: z.boolean(), default: false, read: fromPrefs('contextRebuild'),
    normalize: (ctx, v) => { if (typeof v !== 'boolean') throw invalid(ctx, 'contextRebuild: boolean'); return { after: v }; },
    write: (ctx, v) => ctx.writes.contextRebuild(v) }),
  // 確認を切る向き（オン → オフ）は関所を緩めるので guarded（広げる向きだけ確認する）
  defineSetting({ key: 'confirmAgentSites', shows: ANYWHERE, sync: false, summary: S('confirmAgentSites'), risk: 'write', riskReason: `Turning the confirmation on only narrows the gate; turning it off is raised to guarded by riskOf`,
    riskOf: confirmRiskOf, riskExamples: confirmExamples, schema: z.boolean(), default: false, read: fromPrefs('confirmAgentSites'),
    normalize: (ctx, v) => { if (!validBrowserPref('confirmAgentSites', v)) throw invalid(ctx, 'confirmAgentSites: boolean'); return { after: v }; },
    write: (ctx, v) => ctx.writes.browserPref('confirmAgentSites', v) }),
  defineSetting({ key: 'confirmExternalLoads', shows: ANYWHERE, sync: false, summary: S('confirmExternalLoads'), risk: 'write', riskReason: `Turning the confirmation on only narrows the gate; turning it off is raised to guarded by riskOf`,
    riskOf: confirmRiskOf, riskExamples: confirmExamples, schema: z.boolean(), default: false, read: fromPrefs('confirmExternalLoads'),
    normalize: (ctx, v) => { if (!validBrowserPref('confirmExternalLoads', v)) throw invalid(ctx, 'confirmExternalLoads: boolean'); return { after: v }; },
    write: (ctx, v) => ctx.writes.browserPref('confirmExternalLoads', v) }),
  ...['agentSitePermissions', 'externalSitePermissions'].map((key) => defineSetting({ key, shows: ANYWHERE, sync: false, summary: S(key), risk: 'write', riskReason: NARROW_ABOUT,
    riskOf: sitesRiskOf,
    riskExamples: [{ before: [], after: [siteExample], risk: 'guarded' }, { before: [siteExample], after: [], risk: 'write' }, { before: [siteExample], after: [askSiteExample], risk: 'write' },
      { before: [askSiteExample], after: [], risk: 'guarded' }],
    schema: z.array(site), default: [], read: fromPrefs(key),
    normalize: (ctx, v) => { if (!validBrowserPref(key, v)) throw invalid(ctx, `${key}: ${clipText(ctx, JSON.stringify(v), 80).text}`); return { after: v }; },
    write: (ctx, v) => ctx.writes.browserPref(key, v) })),
  // 設定 › ブラウザーの操作（docs/specs/host.md）。権限と許可したサイトは、上の確認のスイッチ・2 つの一覧から作る（web/operation-access.mjs）。
  // 使用しないは会話にブラウザーを渡さず、AI のブラウザーの道具も断る
  defineSetting({ key: 'browserAccess', shows: ANYWHERE, sync: false, summary: S('browserAccess'), risk: 'write',
    riskReason: 'Whether agents may use the browser: always, ask (confirm sites not allowed yet) or off (no browser for conversations). Narrowing is write; loosening it is raised to guarded by riskOf',
    riskOf: (before, after) => (loosensAccess(before, after) ? 'guarded' : 'write'),
    riskExamples: [{ before: 'ask', after: 'always', risk: 'guarded' }, { before: 'off', after: 'ask', risk: 'guarded' }, { before: 'always', after: 'off', risk: 'write' }, { before: 'always', after: 'ask', risk: 'write' }],
    prefKeys: ['browserAccess', 'confirmAgentSites', 'confirmExternalLoads'], schema: z.enum(ACCESS_LEVELS), default: 'always',
    read: async (ctx) => browserAccessOf(await prefs(ctx)),
    normalize: (ctx, v) => { if (!ACCESS_LEVELS.includes(v)) throw invalid(ctx, `browserAccess: ${ACCESS_LEVELS.join(' | ')}`); return { after: v }; },
    write: async (ctx, v) => { for (const [key, value] of browserAccessWrites(v)) await ctx.writes.browserPref(key, value); } }),
  defineSetting({ key: 'browserSites', shows: ANYWHERE, sync: false, summary: S('browserSites'), risk: 'write', riskReason: NARROW_ABOUT,
    riskOf: (before, after) => (sitesLoosen(before, after) ? 'guarded' : 'write'),
    riskExamples: [{ before: [], after: [{ origin: 'https://a.example', mode: 'always' }], risk: 'guarded' },
      { before: [{ origin: 'https://a.example', mode: 'ask' }], after: [{ origin: 'https://a.example', mode: 'always' }], risk: 'guarded' },
      { before: [{ origin: 'https://a.example', mode: 'always' }], after: [{ origin: 'https://a.example', mode: 'ask' }], risk: 'write' },
      { before: [{ origin: 'https://a.example', mode: 'ask' }], after: [], risk: 'write' }],
    prefKeys: ['agentSitePermissions', 'externalSitePermissions'], schema: z.array(z.object({ origin: z.string(), mode: z.enum(['always', 'ask']) })), default: [],
    read: async (ctx) => browserSitesOf(await prefs(ctx)),
    normalize: async (ctx, v) => {
      const current = await prefs(ctx);
      const lists = browserSitesWrites(current, v);
      if (lists.error) throw invalid(ctx, lists.error);
      return { after: browserSitesOf(lists), arg: browserSitesSteps(current, lists) };
    },
    // 2 つの一覧を、途中で止まっても緩くならない順に書く（browserSitesSteps）
    write: async (ctx, steps) => { for (const [key, value] of steps) await ctx.writes.browserPref(key, value); } }),
  // Chrome・Edge のプロフィールのメモと、新しい会話のプロフィール（docs/specs/web.md）。
  // どちらも選ぶ・書き添えるだけで、サイトの許可には触らない（許可の鍵はプロフィールごと）
  defineSetting({ key: 'chromeProfileNotes', shows: PC_HOST, sync: false, summary: S('chromeProfileNotes'), risk: 'write', riskReason: `Notes shown next to the Chrome profiles. ${WRITE_ABOUT}`,
    schema: z.array(z.object({ browser: z.string(), dir: z.string(), note: z.string() })), default: [], read: fromPrefs('chromeProfileNotes'),
    ...plainPref('chromeProfileNotes', (ctx, v) => { if (!validProfileNotes(v)) throw invalid(ctx, `chromeProfileNotes: ${clipText(ctx, JSON.stringify(v), 80).text}`); return v; }) }),
  // 使ってよいプロフィールの外は選べない（足すのは chromeProfiles を人が広げる。ここで足すと AI が write で関所を緩められる）
  defineSetting({ key: 'chromeNewProfile', shows: PC_HOST, sync: false, summary: S('chromeNewProfile'), risk: 'write', riskReason: `The Chrome profile new conversations start with, among the profiles allowed in chromeProfiles. ${PICK_ABOUT}`,
    schema: z.object({ browser: z.string(), dir: z.string() }).nullable(), default: null, read: fromPrefs('chromeNewProfile'),
    ...plainPref('chromeNewProfile', async (ctx, v) => {
      if (!validProfileRef(v)) throw invalid(ctx, `chromeNewProfile: ${clipText(ctx, JSON.stringify(v), 80).text}`);
      if (chromeProfilesError((await prefs(ctx)).chromeProfiles ?? null, v)) throw invalid(ctx, `chromeNewProfile: ${clipText(ctx, JSON.stringify(v), 80).text} is not in chromeProfiles`);
      return v;
    }, { nullable: true }) }),
  // 使ってよいプロフィール（null は全部）。新しい会話のプロフィールは必ず含み、空にはできない。足す・全部に戻す向きは関所を緩めるので guarded
  defineSetting({ key: 'chromeProfiles', shows: PC_HOST, sync: false, summary: S('chromeProfiles'), risk: 'write', riskReason: NARROW_ABOUT,
    riskOf: (before, after) => (profilesLoosen(before, after) ? 'guarded' : 'write'),
    riskExamples: [{ before: [{ browser: 'chrome', dir: 'Default' }], after: null, risk: 'guarded' },
      { before: [{ browser: 'chrome', dir: 'Default' }], after: [{ browser: 'chrome', dir: 'Default' }, { browser: 'chrome', dir: 'Profile 1' }], risk: 'guarded' },
      { before: null, after: [{ browser: 'chrome', dir: 'Default' }], risk: 'write' }],
    schema: z.array(z.object({ browser: z.string(), dir: z.string() })).nullable(), default: null, read: fromPrefs('chromeProfiles'),
    ...plainPref('chromeProfiles', async (ctx, v) => {
      const error = chromeProfilesError(v, (await prefs(ctx)).chromeNewProfile ?? null);
      if (error) throw invalid(ctx, error);
      return v;
    }, { nullable: true }) }),
  defineSetting({ key: 'chromeIdleCloseMinutes', shows: PC_HOST, summary: S('chromeIdleCloseMinutes'), risk: 'write', riskReason: `How long an idle conversation Chrome window stays open before closing automatically (0 disables automatic closing). ${WRITE_ABOUT}`,
    schema: z.number().int().nullable(), default: DEFAULT_CHROME_IDLE_CLOSE_MINUTES, read: fromPrefs('chromeIdleCloseMinutes'),
    ...plainPref('chromeIdleCloseMinutes', (ctx, v) => {
      if (!(Number.isInteger(v) && (v === 0 || (v >= MIN_CHROME_IDLE_CLOSE_MINUTES && v <= MAX_CHROME_IDLE_CLOSE_MINUTES)))) {
        throw invalid(ctx, `chromeIdleCloseMinutes: 0 or ${MIN_CHROME_IDLE_CLOSE_MINUTES}..${MAX_CHROME_IDLE_CLOSE_MINUTES}`);
      }
      return v;
    }, { nullable: true }),
    write: (ctx, v) => ctx.writes.chromeIdleCloseMinutes ? ctx.writes.chromeIdleCloseMinutes(v) : ctx.writes.pref('chromeIdleCloseMinutes', v) }),
  // 実行ファイルの選択（設定 › エージェント設定）。実行ファイルを選べるエージェント（記述の cli.pickNewest）の分だけ作る
  ...Object.entries(AGENTS).filter(([, a]) => a.cli?.pickNewest && a.cli?.prefKey).map(([id, a]) => cliPathSetting(id, a.cli)),
  // 同じボット・ルーティンの会話どうしで Chrome の窓を引き継ぐ範囲と、窓を裏で開くか（core/chrome/window-reuse.mjs）
  defineSetting({ key: 'chromeWindowReuse', shows: PC_HOST, summary: S('chromeWindowReuse'), risk: 'write', riskReason: `Which bot and routine conversations take over the previous conversation's Chrome window instead of opening a new one. ${WRITE_ABOUT}`,
    schema: z.enum(CHROME_WINDOW_REUSE).nullable(), default: DEFAULT_CHROME_WINDOW_REUSE, read: fromPrefs('chromeWindowReuse'),
    ...plainPref('chromeWindowReuse', (ctx, v) => {
      if (!CHROME_WINDOW_REUSE.includes(v)) throw invalid(ctx, `chromeWindowReuse: ${CHROME_WINDOW_REUSE.join(' | ')}`);
      return v;
    }, { nullable: true }) }),
  defineSetting({ key: 'chromeWindowBackground', shows: PC_HOST, summary: S('chromeWindowBackground'), risk: 'write', riskReason: `Whether a newly opened conversation Chrome window gives the foreground back to the app that was in front. ${WRITE_ABOUT}`,
    schema: z.boolean().nullable(), default: DEFAULT_CHROME_WINDOW_BACKGROUND, read: fromPrefs('chromeWindowBackground'),
    ...plainPref('chromeWindowBackground', (ctx, v) => {
      if (typeof v !== 'boolean') throw invalid(ctx, 'chromeWindowBackground: boolean');
      return v;
    }, { nullable: true }) }),
  // 有効にする・全アプリの許可・常に許可を足す向きは関所を緩めるので guarded。
  // access（always・ask・off。設定 › コンピューターの操作）は enabled と allowAllApps から作る値で、渡すとその 2 つを書く（web/operation-access.mjs）
  defineSetting({ key: 'computerUse', shows: PC_HOST, sync: false, summary: S('computerUse'), risk: 'write', riskReason: NARROW_ABOUT,
    riskOf: (before, after) => ((after?.enabled === true && before?.enabled !== true) || (after?.allowAllApps === true && before?.allowAllApps !== true)
      || loosensAccess(computerAccessOf(before), computerAccessOf(after))
      || (after?.alwaysAllowed?.length ?? 0) > (before?.alwaysAllowed?.length ?? 0) ? 'guarded' : 'write'),
    riskExamples: [
      { before: { enabled: false, allowAllApps: false, alwaysAllowed: [] }, after: { enabled: true, allowAllApps: false, alwaysAllowed: [] }, risk: 'guarded' },
      { before: { enabled: true, allowAllApps: false, alwaysAllowed: [] }, after: { enabled: true, allowAllApps: true, alwaysAllowed: [] }, risk: 'guarded' },
      { before: { enabled: true, allowAllApps: false, alwaysAllowed: [] }, after: { enabled: true, allowAllApps: false, alwaysAllowed: [{ id: 'exe:c:/a.exe' }] }, risk: 'guarded' },
      { before: { enabled: true, allowAllApps: true, alwaysAllowed: [{ id: 'exe:c:/a.exe' }] }, after: { enabled: false, allowAllApps: false, alwaysAllowed: [] }, risk: 'write' },
      { before: { enabled: true, allowAllApps: false, alwaysAllowed: [], access: 'ask' }, after: { enabled: true, allowAllApps: true, alwaysAllowed: [], access: 'always' }, risk: 'guarded' },
      { before: { enabled: true, allowAllApps: true, alwaysAllowed: [], access: 'always' }, after: { enabled: false, allowAllApps: false, alwaysAllowed: [], access: 'off' }, risk: 'write' },
    ],
    schema: z.object({ enabled: z.boolean().optional(), allowAllApps: z.boolean().optional(), access: z.enum(ACCESS_LEVELS).optional(), alwaysAllowed: z.array(loose).optional() }).passthrough(),
    default: {}, read: async (ctx) => withComputerAccess(computerUsePrefs(await prefs(ctx))),
    normalize: async (ctx, v) => {
      if (v === null) return { after: withComputerAccess(computerUsePrefs({})), arg: null };   // 既定に戻す
      const current = computerUsePrefs(await prefs(ctx));
      const bad = () => invalid(ctx, `computerUse: ${clipText(ctx, JSON.stringify(v), 80).text}`);
      let input = v;
      if (v && typeof v === 'object' && !Array.isArray(v) && v.access !== undefined) {
        const { access, ...rest } = v;
        const flags = computerAccessFlags(access);
        // access と食い違う enabled・allowAllApps を一緒に渡したら断る（読んだ値をそのまま返してきたものは食い違いに数えない）
        if (!flags || Object.entries(flags).some(([k, want]) => rest[k] !== undefined && rest[k] !== want && rest[k] !== current[k])) throw bad();
        input = { ...rest, ...flags };
      }
      const next = validComputerUse(input, current);
      if (!next) throw bad();
      return { after: withComputerAccess(next), arg: next };
    },
    // 変わらないなら保存しない（全画面へ prefs を流さない）
    write: async (ctx, v) => {
      const current = await prefs(ctx);
      if (v !== null && current.computerUse && same(computerUsePrefs(current), v)) return;
      await ctx.writes.pref('computerUse', v);
    } }),
  // 通話モード（設定 › 通話。docs/specs/web.md）。渡した項目だけを重ねる。
  // 1 回・1 日の上限、話の区切り、割り込み、待っている間の声、マイクの処理は製品の中で決めた値。設定としては残さない
  defineSetting({ key: 'voice', shows: ANYWHERE, sync: false, summary: S('voice'), risk: 'write', riskReason: `Models, voice and language for the call mode. ${PICK_ABOUT}`,
    riskExamples: [
      { before: { ...VOICE_DEFAULTS }, after: { ...VOICE_DEFAULTS, ttsModel: LOCAL_QWEN, ttsVoice: 'vivian' }, risk: 'write' },
    ],
    schema: loose, writeSchema: z.record(z.string(), z.unknown()), default: VOICE_DEFAULTS, read: async (ctx) => normalizeVoiceSettings((await prefs(ctx)).voice),
    normalize: async (ctx, patch, { before }) => {
      const merged = { ...before };
      for (const [key, value] of Object.entries(patch)) { if (value === null) delete merged[key]; else merged[key] = value; }   // null の項目は既定に戻す
      if (merged.ttsModel !== before.ttsModel && patch.ttsVoice == null) {
        if (merged.ttsModel === LOCAL_QWEN) delete merged.ttsVoice;
        else merged.ttsVoice = before.supertonicVoice;
      }
      if (merged.ttsModel === LOCAL_QWEN && before.ttsModel !== LOCAL_QWEN && !(await ctx.voice?.status(true))?.tts?.supported) {
        throw invalid(ctx, 'ttsModel: unavailable');
      }
      if (merged.sttModel === LOCAL_STT_2B && before.sttModel !== LOCAL_STT_2B && !(await ctx.voice?.status(true))?.stt?.supported) {
        throw invalid(ctx, 'sttModel: unavailable');
      }
      try { return { after: normalizeVoiceSettings(merged, { strict: true }) }; }
      catch (e) { throw invalid(ctx, e instanceof VoiceSettingsError ? e.message : String(e?.message ?? e)); }
    },
    // 前の版の廃止した欄（上限・区切りなど）は、読むときに捨てるだけで、保存のときは知らない欄をそのまま残す（前の版へ戻したとき、その人の値が効くように）
    write: async (ctx, value, { input, before }) => {
      const stored = (await prefs(ctx)).voice;
      const kept = stored && typeof stored === 'object' && !Array.isArray(stored) ? Object.entries(stored).filter(([key]) => !Object.hasOwn(VOICE_DEFAULTS, key)) : [];
      const saved = { ...Object.fromEntries(kept), ...value };
      if (!Object.hasOwn(input, 'sttModel') && stored?.sttModel !== undefined) saved.sttModel = stored.sttModel;
      await ctx.writes.pref('voice', saved);
      if ((input?.ttsModel === LOCAL_QWEN && before.ttsModel === LOCAL_QWEN) || (input?.sttModel === LOCAL_STT_2B && before.sttModel === LOCAL_STT_2B)) await ctx.voice?.retry?.();
    } }),
  // OS にサインインしたら Pleiad を起動する（設定 › アップデートの「サインイン時に起動」）。持ち主は OS なので prefs には持たず、読むのも書くのも main（desktop/login-item.cjs）。
  // 常駐の入口を増やす設定なので guarded（束縛なしの agent は断られ、会話の承認モードで聞く）。使えない構成（開発起動・Store 版・Linux・main が居ない起動）でのオンは断る
  defineSetting({ key: 'launchAtLogin', shows: DESKTOP_PC, sync: false, summary: S('launchAtLogin'), risk: 'guarded', prefKeys: [],
    schema: z.boolean(), default: false, read: async (ctx) => (await ctx.host?.loginItem?.get())?.enabled === true,
    normalize: async (ctx, value) => {
      if (typeof value !== 'boolean') throw invalid(ctx, 'launchAtLogin: boolean');
      if (value) {
        const state = await ctx.host.loginItem.get();
        if (!state.supported) throw invalid(ctx, `launchAtLogin: unavailable (${state.reason})`, t('loginItem.unavailable', { reason: state.reason }));
      }
      return { after: value };
    },
    write: async (ctx, value) => {
      const state = await ctx.host.loginItem.get();
      if (state.enabled === value || (!state.supported && !value)) return;
      try { await ctx.writes.loginItem(value); }
      catch (e) { throw invalid(ctx, `launchAtLogin: ${e?.code ?? 'failed'}`, t('loginItem.failed', { reason: e?.code ?? 'failed' })); }
    } }),
  // 渡した項目だけを重ねる。null の項目は既定に戻す。自動選択に使うキーは human-only の別の口で、ここには出ない
  defineSetting({ key: 'delegationRouting', shows: ANYWHERE, sync: false, summary: S('delegationRouting'), risk: 'guarded', prefKeys: ['delegationRouting'],
    schema: loose, writeSchema: z.record(z.string(), z.unknown()), default: ROUTING_DEFAULTS, read: (ctx) => ctx.routingSettings?.(),
    normalize: async (ctx, patch) => {
      // 前の版の項目（種類ごとの判定・Qwen/Cerebras への切り替え・クリエイティブの段 tv）は、読むときに今の形へ直して重ねる（core/server.mjs の applyRoutingSettings と同じ）
      const changes = migrateRoutingSettings(patch).raw;
      const scopedKey = routingScopeErrorKey(changes, ctx.settingWhere?.scope ?? 'host');
      if (scopedKey) {
        const why = t('routing.settings.scope', { key: scopedKey });
        throw invalid(ctx, why, why);
      }
      const raw = { ...migrateRoutingSettings((await prefs(ctx)).delegationRouting ?? {}).raw };
      for (const [key, value] of Object.entries(changes)) { if (value === null) delete raw[key]; else raw[key] = structuredClone(value); }
      for (const key of ROUTING_RETIRED_KEYS) delete raw[key];
      try { return { after: normalizeRoutingSettings(raw, { strict: true }), arg: { patch } }; }
      catch (e) { const why = e instanceof RoutingSettingsError ? t(`routing.settings.${e.code}`, e.detail) : String(e?.message ?? e); throw invalid(ctx, why, why); }
    },
    // version: 画面が読んだ版（readAt が返す）。今の層の版と違えば保存せず STALE_SETTINGS で断る（core/server.mjs の applyRoutingSettings）
    write: (ctx, arg, { version } = {}) => ctx.writes.routing(arg.patch, undefined, { actor: ctx.actor, version }) }),
  // action は save / toggle / delete / reset / order（core/pleiad-instructions.mjs の changePleiadInstructions）。読むのは項目の一覧
  defineSetting({ key: 'plyInstructions', shows: ANYWHERE, sync: false, reset: false, summary: S('plyInstructions'), risk: 'guarded', schema: loose, writeSchema: z.object({ action: z.enum(['save', 'toggle', 'delete', 'reset', 'order']) }).passthrough(),
    default: [], read: (ctx) => ctx.plyInstructions?.(),
    normalize: (ctx, action) => {
      try { return { after: ctx.host.changePlyInstructions(action) }; }
      catch (e) { throw invalid(ctx, String(e?.message ?? e)); }
    },
    write: (ctx, next) => ctx.writes.plyInstructions(next) }),
  // context の既定値（設定 › コンテキストの「既定」）。prefs.json ではなく context-settings.json に持つ。読むのは全体の形、書くのは 1 か所の差分:
  //   { kind, value }  その種類の担当と探索元（null で既定に戻す）  /  { kind?, roots }  追加で探すフォルダー（null で空）
  defineSetting({ key: 'context.default', shows: ANYWHERE, sync: false, summary: S('context.default'), risk: 'guarded', prefKeys: [], schema: loose,
    writeSchema: z.object({ kind: z.enum(CONTEXT_KINDS).optional(), value: z.unknown().optional(), roots: z.array(z.string().max(4096)).max(50).nullable().optional() }).strict(),
    default: null, read: (ctx) => ctx.contextDefaults?.(),
    normalize: async (ctx, patch, { before }) => {
      const setsValue = Object.hasOwn(patch, 'value'), setsRoots = Object.hasOwn(patch, 'roots');
      if (setsValue === setsRoots || (setsValue && !patch.kind)) throw invalid(ctx, 'context.default: { kind, value } or { kind?, roots }');
      const current = (kind) => before?.kinds?.[kind]?.value ?? null;
      if (setsValue) {
        let value = null;
        if (patch.value !== null) { try { value = normalizeContextKind(patch.kind, patch.value, os.homedir(), os.homedir()); } catch (e) { throw invalid(ctx, String(e?.message ?? e)); } }
        return { after: patch, arg: { place: null, kind: patch.kind, value: patch.value }, view: { before: { kind: patch.kind, value: current(patch.kind) }, after: { kind: patch.kind, value } } };
      }
      const roots = (kind) => (kind ? before?.roots?.value?.[kind] : before?.roots?.value) ?? null;
      return { after: patch, arg: { place: null, ...(patch.kind ? { kind: patch.kind } : {}), roots: patch.roots }, view: { before: { kind: patch.kind ?? 'all', roots: roots(patch.kind) }, after: { kind: patch.kind ?? 'all', roots: patch.roots } } };
    },
    write: (ctx, arg) => ctx.writes.context(arg) }),
];

// ---- 操作

const D = (id, key) => `agent:ops.settings.${id}.${key}`;
const missing = (ctx, key) => new OpError('SETTING_NOT_FOUND', ctx.principal?.by === 'human' ? t('settings.unknownPref', { key }) : agentT(ctx.locale, 'ops.errors.SETTING_NOT_FOUND', { key }));

/** この主体に見える設定。human-only と agentHidden（旧全体設定）は agent に出さない（呼ばれたら無いのと同じに見せる） */
const visible = (ctx) => ctx.registry.settings.filter((s) => ctx.principal.by === 'human' || (s.risk !== 'human-only' && !s.agentHidden));
const find = (ctx, key) => visible(ctx).find((s) => s.key === key);
/** 範囲の層から外せるか（settings.reset）: 書ける・prefs のキーが全部範囲の表にある・定義が断っていない */
const resettable = (s) => !s.readOnly && s.prefKeys.length > 0 && s.prefKeys.every((k) => SCOPE_TABLE[k]) && s.reset !== false;
const about = (ctx, s) => ({ key: s.key, summary: agentT(ctx.locale, s.summary.slice('agent:'.length)), risk: s.risk, readOnly: s.readOnly,
  scopes: allowedScopes(s.prefKeys), resettable: resettable(s) });
const valueOf = async (ctx, s) => (await s.read(ctx)) ?? s.default;
const schemaOf = (s) => { try { return z.toJSONSchema(s.writeSchema ?? s.schema, { unrepresentable: 'any', io: 'output' }); } catch { return {}; } };

const settingAbout = z.object({ key: z.string(), summary: z.string(), risk: z.string(), readOnly: z.boolean(), scopes: z.array(z.enum(SCOPES)), resettable: z.boolean() });
const SOURCES = [FOLDER, HOST, ACCOUNT, DEFAULT];
const scopeArg = (id) => z.enum(SCOPES).optional().describe(D(id, 'scope'));
const folderArg = (id) => z.string().min(1).max(4096).optional().describe(D(id, 'folder'));

// ---- 範囲（docs/specs/host.md）

/**
 * どの範囲で読む・書くか（{ scope, folder }）。読むときに scope を省けばこの PC で効いている値（host）。書くときに省けば
 * 置ける範囲のうち この PC → アカウント → フォルダー。folder は scope が folder のときだけで、サーバーが本体のリポジトリへまとめる
 */
async function whereOf(ctx, s, { scope, folder } = {}, { write = false } = {}) {
  const allowed = allowedScopes(s.prefKeys);
  const target = scope ?? (write ? defaultScope(allowed) : HOST);
  if ((scope !== undefined || write) && !allowed.includes(target)) throw invalid(ctx, `scope: ${s.key} can be set at ${allowed.join(' / ')}`);
  if (target !== FOLDER) {
    if (folder !== undefined) throw invalid(ctx, 'folder: only with scope folder');
    return { scope: target };
  }
  if (folder === undefined) throw invalid(ctx, 'folder: required for scope folder');
  if (!path.isAbsolute(folder)) throw invalid(ctx, 'folder: must be an absolute path');
  return { scope: FOLDER, folder: ctx.host?.folderKey ? await ctx.host.folderKey(folder) : path.resolve(folder) };
}

/**
 * フォルダーの範囲に新しい行を作る書き込みの確かめ（null は行を作らないので見ない）。行が FOLDER_LIMIT 件あれば断る
 * （古い行を押し出さない。人が消してから足す）。agent の呼び出しは、渡したパスが実在するフォルダーでなければ断る（無いパスの行を溜めない）
 */
async function assertNewFolderRow(ctx, where, folder, value) {
  if (where.scope !== FOLDER || value === null) return;
  const rows = layersOf(await prefs(ctx)).folders;
  if (Object.hasOwn(rows, where.folder)) return;
  if (ctx.principal?.by !== 'human') {
    const stat = await fs.stat(folder).catch(() => null);
    if (!stat?.isDirectory()) throw invalid(ctx, 'folder: must be an existing folder');
  }
  if (Object.keys(rows).length >= FOLDER_LIMIT) {
    throw invalid(ctx, `folder: folder settings already have ${FOLDER_LIMIT} folders; reset the settings of a folder before adding another`,
      t('settings.folderLimitReached', { limit: FOLDER_LIMIT }));
  }
}

/** その範囲で見た設定を読む ctx（prefs と、サーバーが持つ自動圧縮・委譲の設定を、範囲の見え方から作る） */
const readCtx = (ctx, where) => {
  const view = async () => viewAt(await prefs(ctx), where.scope, where.folder, ctx.host?.firstBackend?.());
  return {
    ...ctx,
    prefs: view,
    compactionSettings: async () => { try { return normalizeCompactionSettings((await view()).autoCompaction ?? {}); } catch { return normalizeCompactionSettings(); } },
    routingSettings: async () => normalizeRoutingSettings((await view()).delegationRouting),
  };
};

/**
 * 設定の読み書きに渡す ctx。この PC はそのまま（前の口と同じ）。アカウントにしか置けないキーだけの設定は、頂へ書けば
 * アカウントの層へ入る（core/settings-scope.mjs の importTop）ので、読み書きともそのまま。それ以外は範囲の層へ書く（ctx.writes.scoped）
 */
function scopedCtx(ctx, s, where) {
  if (where.scope === HOST) return ctx;
  if (where.scope === ACCOUNT && s.prefKeys.every((k) => !SCOPE_TABLE[k]?.includes(HOST))) return ctx;
  const read = readCtx(ctx, where);
  const scopedWrites = ctx.writes?.scoped;
  return {
    ...read,
    settingWhere: where,
    writes: {
      pref: async (key, value, backend) => {
        // フォルダーの行は、エージェントごとの値をそのエージェントの行に持つ（folderRowFor）。エージェントを書かなければ、そのフォルダーで選ぶエージェント
        const id = backend ?? (where.scope === FOLDER && PER_BACKEND_KEYS.includes(key) ? (await read.prefs()).backend || undefined : undefined);
        return scopedWrites.pref(where, key, value, id);
      },
      compaction: (value, patch) => scopedWrites.compaction(where, value, patch),
      routing: (patch, _where, options) => scopedWrites.routing(where, patch, { actor: ctx.actor, ...options }),
    },
  };
}

/** アカウントの範囲で読み書きする ctx（settings.get・set の scope: account と同じ）。Plus の同期（core/plus/sync/settings.mjs）が使う */
export const accountSettingCtx = (ctx, s) => scopedCtx(ctx, s, { scope: ACCOUNT });

/** 値の出どころ（folder・host・account・default）。prefs のキーを持たない設定（OS・別のファイルが持つもの）は host */
function sourceAt(all, s, where, ctx) {
  if (!s.prefKeys.length) return HOST;
  // フォルダーの行は、エージェントごとの値をそのフォルダーで選ぶエージェントの行に持つ（移行した行はそこにだけある）ので、その行も見る
  const perBackend = s.perBackend || (where.scope === FOLDER && s.prefKeys.some((k) => PER_BACKEND_KEYS.includes(k)));
  const backendId = perBackend ? viewAt(all, where.scope, where.folder).backend || ctx.host?.firstBackend?.() : undefined;
  return sourceOf(all, s.prefKeys, { scope: where.scope, folder: where.folder, backendId });
}

/** その範囲で見た値と出どころ */
async function readAt(ctx, s, where) {
  const all = await prefs(ctx);
  // 項目ごとに層を重ねる設定（FIELD_KEYS）は、項目ごとの出どころも返す（settings.reset の item に渡せる名前）
  const fieldKey = s.prefKeys.find((k) => FIELD_KEYS.includes(k) && SCOPE_TABLE[k].includes(where.scope));
  const items = fieldKey && scoped(all) ? { items: fieldSources(all, fieldKey, where) } : {};
  // 委譲の設定は、層の版も返す。画面は読んだ版を保存に付け、別の窓・AI の変更を黙って上書きしない（core/routing-history.mjs）
  const version = s.key === 'delegationRouting' ? { version: routingVersion(all, where) } : {};
  return { value: await valueOf(scopedCtx(ctx, s, where), s), source: sourceAt(all, s, where, ctx), ...items, ...version };
}

const ROWS_MAX = 8;
const CLIP = 160;
const show = (value) => {
  if (value === undefined) return null;
  const text = JSON.stringify(value) ?? 'null';
  return text.length > CLIP ? `${text.slice(0, CLIP - 1)}…` : text;
};
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** 承認カードに出す前後。オブジェクトは変わった項目だけ（項目名は key.項目）、それ以外は値そのもの。値は JSON の文字列（等幅で出す） */
export function diffRows(key, before, after) {
  if (plain(before) && plain(after)) {
    const rows = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => !same(before[k], after[k]))
      .map((k) => ({ path: `${key}.${k}`, before: show(before[k]), after: show(after[k]) }));
    if (rows.length) return rows.slice(0, ROWS_MAX);
  }
  return [{ path: key, before: show(before), after: show(after) }];
}

/**
 * settings.set の下ごしらえ: 設定を引き、値を検査して、前後・危険度・承認カードに出す変更を作る。riskOf・confirm・handler が同じ結果を使う
 * （承認のあとに作り直して受領証を照合するので、読むたびに今の値から作る）。
 */
async function prepare(ctx, { key, value, backend, scope, folder }) {
  const s = find(ctx, key);
  if (!s) throw missing(ctx, key);
  if (s.readOnly) throw new OpError('SETTING_READ_ONLY', agentT(ctx.locale, 'ops.errors.SETTING_READ_ONLY', { key }));
  if (value === undefined) throw invalid(ctx, 'value: required');
  const where = await whereOf(ctx, s, { scope, folder }, { write: true });
  await assertNewFolderRow(ctx, where, folder, value);
  // フォルダーの行は、エージェントごとの値をエージェントの行に持つ。エージェントが決まらない（渡さず、フォルダーにも全体にも無い）と
  // どの読み手（folderChoice・viewAt）にも見えない値になるので断る
  if (where.scope === FOLDER && backend === undefined && s.prefKeys.some((k) => PER_BACKEND_KEYS.includes(k))
    && !viewAt(await prefs(ctx), FOLDER, where.folder).backend) throw invalid(ctx, 'backend: required for a per-agent setting at the folder scope');
  const sctx = scopedCtx(ctx, s, where);
  if (s.writeSchema) {
    const parsed = s.writeSchema.safeParse(value);
    if (!parsed.success) throw invalid(ctx, parsed.error.issues.map((i) => `${['value', ...i.path].join('.')}: ${i.message}`).join('; '));
    value = parsed.data;
  } else if (!s.normalize) {
    const parsed = s.schema.safeParse(value);
    if (!parsed.success) throw invalid(ctx, parsed.error.issues.map((i) => `${['value', ...i.path].join('.')}: ${i.message}`).join('; '));
  }
  const before = await valueOf(sctx, s);
  const done = s.normalize ? await s.normalize(sctx, value, { before, backend }) : { after: value };
  const view = done.view ?? { before, after: done.after };
  const changed = !same(view.before, view.after);
  const raised = changed && s.riskOf ? s.riskOf(before, done.after) : s.risk;
  const risk = changed ? maxRisk(s.risk, raised) : 'write';
  const loosens = changed && Boolean(s.riskOf) && raised === 'guarded';
  return { setting: s, where, sctx, before, after: done.after, arg: done.arg ?? done.after, input: value, backend, changed, risk,
    change: { key, before, rows: diffRows(key, view.before, view.after), loosens, ...scopeNote(where) } };
}

/** 承認カードに出す範囲（この PC のときは出さない。前の版と同じカード） */
const scopeNote = (where) => (where.scope === ACCOUNT ? { note: t('settings.scopeAccount') }
  : where.scope === FOLDER ? { note: t('settings.scopeFolder', { folder: where.folder }) } : {});

/**
 * settings.reset の下ごしらえ: その範囲の層から設定のキーを外したときの前後と危険度（その設定の settings.set と同じ決め方）。
 * 外した後の値は、今の設定から外した形を作って同じ読みで読む（書かない）
 */
async function prepareReset(ctx, { key, backend, scope, folder, item }) {
  const s = find(ctx, key);
  if (!s) throw missing(ctx, key);
  if (s.readOnly) throw new OpError('SETTING_READ_ONLY', agentT(ctx.locale, 'ops.errors.SETTING_READ_ONLY', { key }));
  if (!resettable(s)) throw invalid(ctx, `${key}: cannot be reset (set a value instead)`);
  if (backend !== undefined && !s.prefKeys.some((k) => PER_BACKEND_KEYS.includes(k))) throw invalid(ctx, 'backend: only for per-agent settings');
  if (backend !== undefined && !ctx.host?.hasBackend?.(backend)) throw invalid(ctx, `backend: ${backend}`, t('agents.unknown'));
  const where = await whereOf(ctx, s, { scope, folder }, { write: true });
  const all = await prefs(ctx);
  if (!scoped(all)) throw invalid(ctx, 'settings scopes are not migrated yet');
  // 前後とも同じ読み（設定から作る。頂を読む範囲は頂、それ以外はその範囲の見え方）で比べる
  const seen = scopedCtx(ctx, s, where) === ctx ? { scope: HOST } : where;
  const readWith = (p) => valueOf(readCtx({ ...ctx, prefs: async () => p }, seen), s);
  const before = await readWith(all);
  // エージェントごとのキーは、その範囲で選ぶエージェントの行も外す（書かなければ、その範囲の既定のエージェント）
  const id = backend ?? (s.prefKeys.some((k) => PER_BACKEND_KEYS.includes(k)) ? viewAt(all, where.scope, where.folder).backend || undefined : undefined);
  const next = withoutScopedValue(all, s.prefKeys, id, { ...where, item });
  const after = await readWith(next);
  const changed = !same(before, after);
  const raised = changed && s.riskOf ? s.riskOf(before, after) : s.risk;
  const risk = changed ? maxRisk(s.risk, raised) : 'write';
  const loosens = changed && Boolean(s.riskOf) && raised === 'guarded';
  return { setting: s, where, backend: id, item, before, after, changed, risk,
    change: { key, before, rows: diffRows(key, before, after), loosens, ...scopeNote(where) } };
}

export const settingOps = [
  defineOp({
    whenStopped: 'read',
    paging: { fixed: 'Settings declared by the application' },
    id: 'settings.list',
    summary: 'agent:ops.settings.list.summary',
    risk: 'read',
    input: z.object({
      prefix: z.string().max(100).optional().describe(D('list', 'prefix')),
      scope: scopeArg('list'),
      folder: folderArg('list'),
    }),
    output: z.object({ settings: z.array(settingAbout.extend({ value: z.unknown(), source: z.enum(SOURCES) })) }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['settings', 'list'] } },
    // scope を渡したら、その範囲に置ける設定だけ。読めない値（モジュールが止まっているなど）は null で、一覧は止めない
    handler: async (ctx, { prefix, scope, folder }) => {
      const picked = visible(ctx).filter((s) => (!prefix || s.key.startsWith(prefix)) && (scope === undefined || allowedScopes(s.prefKeys).includes(scope)));
      if (scope === undefined && folder !== undefined) throw invalid(ctx, 'folder: only with scope folder');
      const all = await prefs(ctx);
      return { settings: await Promise.all(picked.map(async (s) => {
        const where = await whereOf(ctx, s, { scope, folder });
        const value = await valueOf(scopedCtx(ctx, s, where), s).catch(() => null);
        return { ...about(ctx, s), value, source: sourceAt(all, s, where, ctx) };
      })) };
    },
  }),

  defineOp({
    whenStopped: 'read',
    paging: { fixed: 'One setting and its choices' },
    id: 'settings.get',
    summary: 'agent:ops.settings.get.summary',
    risk: 'read',
    input: z.object({ key: z.string().min(1).max(100).describe(D('get', 'key')), scope: scopeArg('get'), folder: folderArg('get') }),
    output: settingAbout.extend({ folderKey: z.string().optional(), value: z.unknown(), source: z.enum(SOURCES), items: z.record(z.string(), z.enum(SOURCES)).optional(), version: z.string().optional(), default: z.unknown() }),
    surfaces: { ui: true, mcp: 'direct', cli: { path: ['settings', 'get'], positional: ['key'] } },
    // 直に出す get_setting・set_setting は毎ターン載る（ops-surface の T4 の上限）ので、範囲の引数は call_op の settings.get・settings.set で渡す
    directOmit: ['scope', 'folder'],
    handler: async (ctx, { key, scope, folder }) => {
      const s = find(ctx, key);
      if (!s) throw missing(ctx, key);
      const where = await whereOf(ctx, s, { scope, folder });
      return { ...about(ctx, s), ...(await readAt(ctx, s, where)), default: s.default,
        ...(where.folder ? { folderKey: where.folder } : {}) };
    },
  }),

  defineOp({
    whenStopped: 'read',
    paging: { fixed: 'Schema of the built-in settings registry' },
    id: 'settings.schema',
    summary: 'agent:ops.settings.schema.summary',
    risk: 'read',
    input: z.object({ key: z.string().min(1).max(100).optional().describe(D('schema', 'key')) }),
    output: z.object({ settings: z.array(settingAbout.extend({ schema: z.unknown(), default: z.unknown() })) }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['settings', 'schema'], positional: ['key'] } },
    handler: (ctx, { key }) => {
      const picked = key === undefined ? visible(ctx) : [find(ctx, key)].filter(Boolean);
      if (key !== undefined && !picked.length) throw missing(ctx, key);
      return { settings: picked.map((s) => ({ ...about(ctx, s), schema: schemaOf(s), default: s.default })) };
    },
  }),

  // 設定ごとの危険度（defineSetting の risk と riskOf）が、この操作の危険度になる。write の設定は agent も通し、関所を緩める向きは承認カード
  // （会話の承認モードで決まる）、human-only は agent には無いのと同じ。値の検査・保存・配信は画面の setPref と同じ定義を通る
  defineOp({
    whenStopped: 'wake',
    id: 'settings.set',
    summary: 'agent:ops.settings.set.summary',
    risk: 'write',
    riskReason: 'Each setting carries its own risk: the write settings only change a display or a default; the ones that loosen a gate are raised to guarded by riskOf (an approval card for the user, except in a conversation in a mode with no confirmations and no limits), and human-only settings are invisible to an agent',
    legacyCommand: 'setPref',
    // 画面の別の入口。setAutoCompaction（設定 › 自動圧縮）は key が compaction.auto、setDelegationRouting（設定 › 委譲）は key が delegationRouting
    // の settings.set と同じ定義を通る（検査・保存・配信・AI から見た危険度が同じ）
    legacyAliases: ['setAutoCompaction', 'setDelegationRouting'],
    input: z.object({
      key: z.string().min(1).max(100).describe(D('set', 'key')),
      value: z.unknown().describe(D('set', 'value')),
      reason: z.string().max(500).optional().describe(D('set', 'reason')),
      backend: z.string().max(40).optional().describe(D('set', 'backend')),
      scope: scopeArg('set'),
      folder: folderArg('set'),
      version: z.string().max(64).optional().describe(D('set', 'version')),
    }),
    riskOf: async (ctx, args) => (await prepare(ctx, args)).risk,
    approvalWords: 'setting',
    confirm: async (ctx, args) => (await prepare(ctx, args)).change,
    surfaces: { ui: true, mcp: 'direct', cli: { path: ['settings', 'set'], positional: ['key', 'value'] } },
    directOmit: ['scope', 'folder', 'version'],
    handler: async (ctx, args) => {
      const p = await prepare(ctx, args);
      // 変わらない値でも保存は通す（エージェントごとに覚える値・画面の言語の反映など、書く側に副作用があるため。同じ値なので承認は要らない）。記録と配信は変わったときだけ
      await p.setting.write(p.sctx, p.arg, { before: p.before, backend: p.backend, input: p.input, version: args.version });
      if (p.changed) await ctx.recordSetting?.({ key: args.key, before: p.before, after: p.after, reason: args.reason ?? null, actor: ctx.actor, risk: p.risk });
      return { key: args.key, changed: p.changed, ...(await readAt(ctx, p.setting, p.where)) };
    },
  }),

  // 1 つの範囲の層から設定の値を外し、広い範囲の値（無ければ既定）に戻す（画面の ↺）。危険度はその設定の settings.set と同じ決め方
  // （外した後の値で riskOf を通す。関所を緩める向きは承認カード、human-only は agent には無いのと同じ）
  defineOp({
    whenStopped: 'wake',
    id: 'settings.reset',
    summary: 'agent:ops.settings.reset.summary',
    risk: 'write',
    riskReason: 'The same risk as settings.set of that setting with the value that remains after the reset: the write settings only change a display or a default; going back to a value that loosens a gate is raised to guarded by riskOf, and human-only settings are invisible to an agent',
    input: z.object({
      key: z.string().min(1).max(100).describe(D('reset', 'key')),
      scope: scopeArg('reset'),
      folder: folderArg('reset'),
      backend: z.string().max(40).optional().describe(D('reset', 'backend')),
      item: z.string().max(40).optional().describe(D('reset', 'item')),
      reason: z.string().max(500).optional().describe(D('reset', 'reason')),
    }),
    riskOf: async (ctx, args) => (await prepareReset(ctx, args)).risk,
    approvalWords: 'setting',
    confirm: async (ctx, args) => (await prepareReset(ctx, args)).change,
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['settings', 'reset'], positional: ['key'] } },
    handler: async (ctx, args) => {
      const p = await prepareReset(ctx, args);
      await ctx.writes.reset(p.where, p.setting.prefKeys, p.backend, p.item, { actor: ctx.actor });
      if (p.changed) await ctx.recordSetting?.({ key: args.key, before: p.before, after: p.after, reason: args.reason ?? null, actor: ctx.actor, risk: p.risk });
      return { key: args.key, changed: p.changed, ...(await readAt(ctx, p.setting, p.where)) };
    },
  }),
];
