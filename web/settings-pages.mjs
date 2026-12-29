/* ==================== 設定のページの一覧と、道筋が指す場所 ====================
   左の列・本文・URL・検索・案内の行き先は、全部ここが返す一覧（1 行 = 1 ページ）を見る。別々に数えない。
   固定のページの表は web/frame-settings.mjs。Plus の設定の契約（web/plus-settings-contract.mjs）と、あとから登録された項目は、
   アカウントの契約はプロフィールの位置、ほかは表の後ろに足す。表示は shows() と visible・requiresPlus・tabVisible で決まる。 */
import { settingsGroups } from './frame-settings.mjs';
import { settingContext, shows } from './setting-shows.mjs';
import { SETTINGS_LAYOUT, currentSectionPath, plusEntryCategory } from './plus-settings-contract.mjs';

/**
 * @typedef {import('./ui/frame/types').SettingsEntry} SettingsEntry
 * @typedef {import('./ui/frame/types').SettingsPage} SettingsPage
 * @typedef {{ hostId?: string, hosts?: import('./ui/frame/SettingsHost').SettingsHosts, settings: readonly SettingsEntry[], plus: import('./ui/frame/types').FrameState['plus'], t: (key: string) => string }} Source
 */

/** Plus の設定の契約（ブラウザー版）が項目を返している */
export const hasContract = settings => settings.some(entry => entry.contract && entry.loadBody);

const fixedIds = new Set(settingsGroups.flatMap(([, , rows]) => rows.map(([id]) => id)));

/**
 * 登録された項目（固定の表に無いもの）を置くまとまり。Plus は契約の category と ID から振り分ける
 * @param {SettingsEntry} entry
 * @returns {import('./ui/frame/types').SettingsCategory}
 */
export function registeredCategory(entry) {
  if (entry.group === 'operator') return 'operator';
  if (entry.group === 'organization') return 'workspace';
  if (entry.group === 'application') return 'app';
  if (entry.group === 'plus') return plusEntryCategory(entry);
  return 'account';
}

/**
 * 固定のページを出さない条件。
 * プロフィール・ワークスペースは Pleiad Plus にログインしているとき（契約があるときは Plus が返した節が代わりに並ぶ）、
 * 連携・操作の権限は中身が登録されているときだけ出す。ほかは、画面とホストの種類（shows）と登録の visible だけで決まる
 */
function fixedHidden(id, entry, { settings, plus }) {
  if (!shows(`page.${id}`)) return true;
  const ofPlus = id === 'profile' || id === 'workspace';
  if ((ofPlus || id === 'links') && hasContract(settings)) return true;
  if (!entry) return ofPlus ? !plus.connected : id === 'access' || id === 'links';
  return Boolean(ofPlus && entry.loadBody && !plus.available) || entry.visible === false || Boolean(entry.requiresPlus && !plus.connected);
}

/** 登録された項目を出さない条件（運営者と Plus が要る項目は、Plus にログインしているときだけ） */
const registeredHidden = (entry, plus) =>
  entry.visible === false || Boolean((entry.requiresPlus || entry.group === 'operator') && !plus.connected);

/**
 * 設定のページの一覧（左の列の順）。出さないページも hidden: true で入る。
 * only を渡すと、その項目のページだけを調べる。開けるかを 1 ページ分だけ聞くときに使う:
 * タブを出すか（tabVisible）が、ほかのページを開けるかで決まることがあり、全部を調べると聞き合いが終わらない
 * @param {Source} source
 * @param {string} [only] 項目の ID
 * @returns {SettingsPage[]}
 */
export function settingsPageList(source, only) {
  const { settings, plus, t } = source;
  /** @type {SettingsPage[]} */
  const pages = [];
  for (const [group, , rows] of settingsGroups) {
    /** Plus の設定の契約が返した節を、固定の行の代わりに入れる。アカウントはプロフィール・連携の場所（データの保存先の前） */
    const pushRegistered = (contractAccount) => {
      for (const entry of settings) {
        if (fixedIds.has(entry.id) || registeredCategory(entry) !== group || (only !== undefined && entry.id !== only)) continue;
        const replaceable = group === 'account' && entry.contract === true;
        if (replaceable !== contractAccount) continue;
        const common = { entryId: entry.id, group, panel: 'frameSettingBody', entry, hidden: registeredHidden(entry, plus), scopes: entry.scopes };
        if (!entry.sections?.length) {
          pages.push({ ...common, id: entry.id, button: `frame-setting-${entry.id}`, label: entry.label, title: entry.label, icon: entry.id,
            tabs: [], tabIds: [], ...(entry.sub && { sub: entry.sub }) });
          continue;
        }
        const paged = entry.layout === SETTINGS_LAYOUT;
        for (const section of entry.sections) {
          const tabs = paged ? section.tabs ?? [] : [];
          pages.push({
            ...common, id: `${entry.id}/${section.id}`, sectionId: section.id, button: `frame-setting-${entry.id}-${section.id}`,
            label: section.label, icon: section.id, tabs, tabIds: tabs.map(tab => tab.id),
            // 1 節 = 1 ページでない Plus（古い版）は、本文に全部の節が並ぶ。見出しは節でなく項目の名前
            title: paged ? section.label : entry.label, stacked: !paged,
          });
        }
      }
    };
    for (const [id, button, panel, key, , tabRows = []] of rows) {
      if (id === 'profile') pushRegistered(true);
      if (only !== undefined && id !== only) continue;
      const entry = settings.find(item => item.id === id);
      const { hosts, hostId } = source;
      const selected = id === 'plugins' && hosts && hostId && hostId !== hosts.own() ? hosts.list().find(row => row.id === hostId) : undefined;
      const at = selected ? { ...settingContext(), remote: true, host: selected.cloud ? 'cloud' : 'pc' } : undefined;
      const tabs = tabRows.filter(([tab]) => shows(`page.${id}/${tab}`, at) && entry?.tabVisible?.(tab) !== false)
        .map(([tab, name]) => ({ id: tab, label: t(name) }));
      const label = entry?.label ?? t(key);
      pages.push({
        id, entryId: id, group, button, panel, label, title: label, icon: id, entry, tabs, tabIds: tabRows.map(([tab]) => tab), scopes: entry?.scopes,
        // 出せるタブが 1 つも無いページは、ページごと出さない
        hidden: fixedHidden(id, entry, source) || Boolean(tabRows.length && !tabs.length),
        ...(entry?.warning === true && { warning: entry.warningLabel ?? label }),
      });
    }
    pushRegistered(false);
  }
  return pages;
}

/**
 * 道筋（settings の後ろ）が指すページとタブ。知らないページなら undefined。
 * 出せない・知らない節やタブを指していれば、そのページの先頭のもの。rest はページの本文が読む残り（folder/<パス>・エージェントの ID など）、
 * path は読み替えた後の道筋、exact は名指しした節・タブがそのままあったか
 * @param {readonly string[]} path
 * @param {readonly SettingsPage[]} pages
 */
export function settingsPlace(path, pages) {
  const [id, ...after] = path;
  const own = pages.filter(page => page.entryId === id);
  let page = own[0];
  if (!page) return undefined;
  let rest = after, exact = true;
  if (page.sectionId) {
    const [section, ...deeper] = currentSectionPath(after, page.entry);
    const found = own.find(item => item.sectionId === section);
    exact = !section || Boolean(found);
    page = found ?? page;
    rest = deeper;
  }
  const named = page.tabIds.includes(rest[0]) ? rest[0] : undefined;
  const tab = page.tabs.find(item => item.id === named) ?? page.tabs[0];
  if (named) rest = rest.slice(1);
  if (named && tab?.id !== named) exact = false;
  // 名指しされていないタブ・節は道筋に足さない（先頭が変わっても、同じページの住所のまま）
  const place = page.sectionId ? (after.length ? [id, page.sectionId] : [id]) : [id];
  return { page, tab: tab?.id, rest, exact, path: [...place, ...(named && tab ? [tab.id] : []), ...rest] };
}

/**
 * 開けないページの代わりに開くページ: 同じまとまりの先頭、無ければ最初のまとまりの先頭
 * @param {string} id
 * @param {readonly SettingsPage[]} pages
 */
export function nearbyPage(id, pages) {
  const group = pages.find(page => page.entryId === id)?.group;
  const open = pages.filter(page => !page.hidden && page.entryId !== id);
  return open.find(page => page.group === group) ?? open[0];
}
