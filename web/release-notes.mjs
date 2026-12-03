// 設定 › バージョンと更新 › リリースノート（docs/design-system.md「アプリの更新」）。
// 1 つの節に、同じ形の行（版 · 日付 / 題・右の ›）を並べる。行を押すと本文が開く。
//   - 更新が見つかっている間: 「新しいバージョン」（入っている版より新しく、見つけた版まで）→「これまでのバージョン」
//   - 更新したあと（前に入っていた版が分かるとき）: 「今回の更新」（前の版より新しく、いまの版まで）→「以前のバージョン」。次の更新まで残す
//   - どちらでもない: 見出し無しで全版の一覧
// 6 版までは全部、それより多いときは 5 版 + 「ほか N バージョンを表示」。古い版は 10 版ずつ「さらに表示」。
// 見つけた版のノートは GitHub の本文（信頼できない Markdown なので renderMarkdown を通す）、いまの版以前は同梱の release-info.json
// （{version, date, title, sections:[{title, items}]}。textContent で入れる）。
import { t } from './i18n.mjs';
import { compareVersions, versionsBetween } from './versions.mjs';

/** 範囲の版がこの数までは全部出す。超えたら FOLD_SHOWN 版だけ出して残りは畳む */
export const FOLD_LIMIT = 6;
export const FOLD_SHOWN = 5;
/** 古い版を一度に出す数 */
export const PAGE = 10;

const releasesOf = value => (Array.isArray(value) ? value : []).filter(r => r && typeof r.version === 'string');

/**
 * 何をどの順に出すか（描画に依らない部分）。
 * @param {{ info: { releases?: object[], version?: string } | null, state: { releases?: object[], version?: string, target?: string, notes?: string, previousVersion?: string } | null }} options
 * @returns {{ groups: { key: string, head: string, detail: string, rows: object[], past: boolean, open: boolean }[], current: string }}
 */
export function planNotes({ info, state }) {
  const all = releasesOf(info?.releases);
  const current = info?.version ?? state?.version ?? '';
  const group = (key, head, rows, detail = '', extra = {}) => ({ key, head, detail, rows, past: false, open: false, ...extra });
  const count = n => t('updates.notes.count', { count: n });
  if (state?.target) {
    // 更新が見つかっている。GitHub の一覧から作った途中の版を、入っている版の次から見つけた版まで
    let incoming = versionsBetween(releasesOf(state.releases), state.version, state.target);
    // 一覧が取れなかったとき（取れても空のとき）は最新の版のノートだけ
    if (!incoming.length && state.notes) incoming = [{ version: state.target, date: '', title: '', body: state.notes }];
    if (incoming.length) {
      return {
        current,
        groups: [
          group('skip', t('updates.notes.newVersions'), incoming, count(incoming.length), { open: incoming.length === 1 }),
          group('past', t('updates.notes.pastVersions'), all, '', { past: true }),
        ],
      };
    }
  }
  const previous = state?.previousVersion;
  if (!state?.target && previous) {
    const range = versionsBetween(all, previous, current);
    if (range.length) {
      const detail = range.length === 1 ? t('updates.notes.from', { from: previous }) : t('updates.notes.fromCount', { from: previous, count: range.length });
      return {
        current,
        groups: [
          group('skip', t('updates.notes.thisUpdate'), range, detail, { open: range.length === 1 }),
          group('past', t('updates.notes.earlierVersions'), all.filter(r => compareVersions(r.version, previous) <= 0), '', { past: true }),
        ],
      };
    }
  }
  return { current, groups: [group('past', '', all, '', { past: true })] };
}

const chevron = () => {
  const svg = svgEl('svg', { class: 'rn-chev', viewBox: '0 0 16 16', 'aria-hidden': 'true' });
  svg.append(svgEl('path', { d: 'M6 3.5 10.5 8 6 12.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  return svg;
};

/**
 * 本文に入った絶対の http(s) でないリンクから href を外す。GitHub の本文の相対リンク・`javascript:`・`#` を押すと、
 * 設定の画面は file-preview の横取りの外にあり、アプリの窓そのものが遷移してしまう。http(s) は target=_blank のまま（窓の外のブラウザーで開く）
 */
export function stripUnsafeLinks(root) {
  for (const a of root.querySelectorAll('a')) {
    if (/^https?:\/\//i.test(a.getAttribute('href') ?? '')) continue;
    for (const name of ['href', 'target', 'data-file-path', 'data-file-line']) a.removeAttribute(name);
    a.classList.remove('file-link');
  }
}
