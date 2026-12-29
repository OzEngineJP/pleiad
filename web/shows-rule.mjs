// 設定の項目を出す画面とホストの書き方。持ち主は項目ごとの欄 shows で、置き場所は 3 つ。
//   値を持つ設定         core/ops の defineSetting（web/ は生成した写し web/setting-shows.generated.mjs を読む）
//   設定の左の列のページ web/frame-settings.mjs の settingsGroups の行
//   ページの中の項目     web/setting-shows.mjs の ITEM_SHOWS
// 出す・出さないの判定は web/setting-shows.mjs の shows() だけ。
//
// screens: desktop はこの PC のアプリ・モバイル・PC が配る画面。browser は Pleiad Plus が配る画面（ブラウザー版）。
// hosts: つないでいるホスト。pc は人の PC、cloud は Pleiad Plus のクラウドのホスト。
// 外す理由が「クラウドに対象が無い」なら hosts で、「その画面に操作が無い」なら screens で書く（ブラウザー版から PC につなぐことがある）。

/** @typedef {{ screens: readonly string[], hosts: readonly string[] }} Shows */

export const SCREENS = Object.freeze(['desktop', 'browser']);
export const HOSTS = Object.freeze(['pc', 'cloud']);

const rule = (screens, hosts) => Object.freeze({ screens: Object.freeze(screens), hosts: Object.freeze(hosts) });
export const ANYWHERE = rule([...SCREENS], [...HOSTS]);
export const PC_HOST = rule([...SCREENS], ['pc']);
export const CLOUD_HOST = rule([...SCREENS], ['cloud']);
export const DESKTOP_SCREEN = rule(['desktop'], [...HOSTS]);
export const DESKTOP_PC = rule(['desktop'], ['pc']);

const listOf = (value, words) => Array.isArray(value) && value.length > 0 && value.every(word => words.includes(word));
export const validShows = value => Boolean(value) && listOf(value.screens, SCREENS) && listOf(value.hosts, HOSTS);
