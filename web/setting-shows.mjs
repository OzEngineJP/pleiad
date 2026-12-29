/* ==================== 設定の項目を出す・出さない ====================
   判定は shows() の 1 つだけ。今の画面の種類とつないでいるホストの種類（settingContext）を渡して、名前の欄を引く。
   画面はこれだけを見る（plusBrowser などで個別に分けない）。欄の書き方は web/shows-rule.mjs。

   名前は 3 種類:
     設定のキー（'computerUse'・'account'）  欄は core/ops の defineSetting の shows
     'page.<ページの ID>'・'page.<ページの ID>/<タブの ID>'
                                             欄は web/frame-settings.mjs の settingsGroups の行とタブ
     それ以外（'voice.localModels'）         値を持たない行と、1 つの設定の中の欄。下の ITEM_SHOWS

   行は <SettingRow item="名前">（web/ui/patterns/SettingRow.tsx）で指すと、出ない行は部品が消す。指していない行は
   tests/unit/react-ui-lint.mjs が落とす。行でないもの（注記・ボタン・節）は useShows()（web/ui/patterns/useShows.ts）で分ける。 */
import { SETTING_SHOWS } from './setting-shows.generated.mjs';
import { ANYWHERE, CLOUD_HOST, DESKTOP_PC, DESKTOP_SCREEN, PC_HOST } from './shows-rule.mjs';
import { settingsPages } from './frame-settings.mjs';

export const nearbyOnly = new Map([
  ['remote.manage', 'setRemoteSettings'], ['remote.pair', 'remotePairingStart'],
  ['notify.addPhone', 'remotePairingStart'], ['ai.plusLogin', 'plusLogin'],
  ['sharing', 'sharedHostPolicySet'],
]);

// サーバーで許されていても、OS の操作や手元のブラウザーを使う入口は対象の PC だけに置く。
const atDevice = new Set(['mcp.browserLogin', 'agents.cli', 'agents.install', 'chrome.manage', 'computer.addApp']);
export const ITEM_SHOWS = Object.freeze({
  'remote.manage': ANYWHERE, 'remote.pair': ANYWHERE, 'agents.cli': ANYWHERE,
  'agents.install': ANYWHERE, 'chrome.manage': ANYWHERE, 'computer.addApp': ANYWHERE,
  // 通話: 聞き取りと読み上げのモデル（選択・取得の状態・出典・利用制限）は PC だけ。クラウドのモデルは 1 つずつ
  'voice.localModels': PC_HOST,
  // クラウドが通話を管理する時は、まとめをスレッドに投稿するかだけが効くので、行の名前を変える
  'voice.callSummary': CLOUD_HOST,
  // ブラウザー版には更新の操作が無い
  'updates.autoStatus': DESKTOP_SCREEN,
  // 端末を足す画面は PC の「この PC への接続」だけ。出ない所では、端末がある時だけ「スマホ」を出す
  'notify.addPhone': DESKTOP_PC,
  'ai.plusLogin': ANYWHERE,
  'notify.phones': ANYWHERE,
  // Pleiad Agent は使用枠を持たないので、使用量の方針が効く相手が無い
  'delegation.usagePolicy': PC_HOST,
  // Claude・Codex・Antigravity の設定ファイル。クラウドではどれも動かない
  'hooks.agentOwn': PC_HOST,
  // 外部 MCP の「ブラウザでログイン」。戻り先が 127.0.0.1 なのでクラウドに届かない
  'mcp.browserLogin': PC_HOST,
  // クラウドには自動入力する Chrome のウィンドウが無い
  'secrets.autofill': PC_HOST,
  // 暗号化していない警告の「デスクトップで開くと暗号化される」。クラウドではできない
  'secrets.desktopEncryption': PC_HOST,
  'secrets.list': ANYWHERE,
  // エージェントの実行ファイルの場所。選べるのは、選び方を持つエージェントだけ
  'agents.executable': ANYWHERE,
  // PC のアプリのページの行
  'appearance': ANYWHERE,
  'general.sleep': DESKTOP_SCREEN,
  'remote.connection': DESKTOP_SCREEN,
  'sharing': DESKTOP_SCREEN,
  'dataLocation': ANYWHERE,
  'plus.relays': ANYWHERE,
});

const RULES = new Map([
  ...Object.entries(SETTING_SHOWS),
  ...Object.entries(ITEM_SHOWS),
  ...settingsPages.flatMap(([id, , , , rule, tabs]) => [[`page.${id}`, rule], ...(tabs ?? []).map(([tab, , own]) => [`page.${id}/${tab}`, own])]),
]);

/** 名前の欄。無ければ undefined */
export const showsRule = name => RULES.get(name);

/* ---- 今の画面とホスト ---- */

let current = Object.freeze({ screen: 'desktop', host: 'pc' });
const listeners = new Set();

export const settingContext = () => current;

export function setSettingContext(patch) {
  const next = { ...current, ...patch };
  if (next.screen === current.screen && next.host === current.host) return;
  current = Object.freeze(next);
  for (const listener of [...listeners]) listener();
}

export function subscribeSettingContext(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * つないでいるホストの種類。ブラウザー版（Plus の接続の状態がある）の設定は土台の接続を指し、土台は自分のクラウドのホストなので、
 * 状態が PC と言わない限りクラウド（止まっていても、ホストがまだ分からない間も同じ。PC の項目を一度出してから消さない）。
 * PC の窓はホストの hostCapabilities の答え（hostKind）。無ければ人の PC。
 * @param {{ host?: { kind?: string } } | null | undefined} plusStatus
 * @param {{ hostKind?: string } | null | undefined} capabilities
 */
export function hostKindOf(plusStatus, capabilities) {
  if (plusStatus) return plusStatus.host?.kind === 'pc' ? 'pc' : 'cloud';
  return capabilities?.hostKind === 'cloud' ? 'cloud' : 'pc';
}

/** その名前の設定・項目・ページを、今（または渡した）画面とホストで出すか */
/** @param {{screen: string, host: string, remote?: boolean}} at */
export function shows(name, at = current) {
  const rule = RULES.get(name);
  if (!rule) throw new Error(`setting-shows: no rule for "${name}"`);
  return !(at.remote && (nearbyOnly.has(name) || atDevice.has(name))) && rule.screens.includes(at.screen) && rule.hosts.includes(at.host);
}

/**
 * アカウントのログイン・追加のボタンを出すか。別のホストを選んでいる間は、手元のブラウザーで終えられる方式のエージェント
 * （core/backends/agents.mjs の accountLoginAway。古いホストは返さないので出ない）だけ。show は今の画面の判定（useShows）
 */
export const accountLoginShown = (agent, show = shows) => show('agents.cli') || Boolean(agent?.accountLoginAway);

/** 左の列の ID で引く。固定のページに無い ID（登録された項目・Plus の契約の項目）は、この判定では隠さない */
export const pageShown = (id, at = current) => !RULES.has(`page.${id}`) || shows(`page.${id}`, at);
