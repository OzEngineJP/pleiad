/* ==================== 設定の検索 ====================
   左の列の検索が探す名前: ページ・タブ・欄。欄の名前は、画面のソースから作った一覧（web/settings-index.generated.mjs。
   作るのは scripts/generate-settings-index.mjs、書き忘れ・古い一覧は tests/lint-settings-index.mjs が落とす）と、Plus の設定の契約の fields。
   前の名前・言い換えは、下の SEARCH_WORDS で辞書の settings.searchWords の行につなぐ。 */
// i18n-dynamic: settings.searchWords.
import { SETTINGS_INDEX } from './settings-index.generated.mjs';

/** 前の名前・言い換えでも当たるもの。左は 'page.<ページ>'・'page.<ページ>/<タブ>' か、欄の名前の鍵。右は settings.searchWords の名前 */
export const SEARCH_WORDS = Object.freeze({
  'page.general': 'general', 'page.voice': 'voice', 'page.about': 'about',
  'page.connections': 'connections', 'page.connections/usage': 'usage', 'page.chat': 'chat',
  'page.access': 'access', 'page.access/browser': 'browser', 'page.access/computer': 'computer',
  'page.plugins': 'plugins', 'page.plugins/instructions': 'instructions', 'page.plugins/mcp': 'mcp', 'page.plugins/outside': 'outside',
  'page.secrets': 'secrets', 'page.profile': 'profile', 'page.remote': 'remote', 'page.remote/allow': 'allow', 'page.remote/share': 'share',
  'page.data': 'data', 'page.workspace': 'workspace',
  'settings.appearance.theme.title': 'theme',
  'settings.appearance.language.title': 'language',
  'settings.updates.resident.sleep': 'sleep',
  'settings.updates.resident.launchAtLogin': 'launch',
  'settings.updates.channel': 'channel',
  'settings.updates.releaseNotes': 'releaseNotes',
  'compaction.autoEnabled': 'compaction',
  'apiKeys.choice.label': 'ai',
  'apiKeys.computer.title': 'screenWait',
  'routing.settings.enable': 'routing',
  'settings.remote.allow': 'pairing',
  'settings.plus.syncSwitch': 'sync',
});

/**
 * 当たったものを、左の列の順（ページ → そのタブ → その中の欄）に返す
 * @param {{ term: string, pages: readonly import('./ui/frame/types').SettingsPage[], t: (key: string) => string,
 *   shows: (item: string) => boolean, groupLabel: (group: import('./ui/frame/types').SettingsCategory) => string,
 *   index?: typeof SETTINGS_INDEX }} source term は小文字にしてから渡す
 * @returns {Array<{ id: string, label: string, where: string, path: string[], field?: string }>}
 */
export function settingsHits({ term, pages, t, shows, groupLabel, index = SETTINGS_INDEX }) {
  const hits = [];
  const seen = new Set();
  const add = (label, words, where, path, field) => {
    if (!`${label} ${words ?? ''}`.toLocaleLowerCase().includes(term)) return;
    const id = [...path, field ?? ''].join('/') + `:${label}`;
    if (seen.has(id)) return;
    seen.add(id);
    hits.push({ id, label, where, path, ...(field && { field }) });
  };
  const wordsOf = key => SEARCH_WORDS[key] ? t(`settings.searchWords.${SEARCH_WORDS[key]}`) : '';
  for (const page of pages) {
    if (page.hidden) continue;
    const base = page.id.split('/');
    const tabbed = page.tabs.length > 1;
    // タブが 1 つだけのページは、タブの列が出ない。そのタブの名前でもページが当たる
    const own = tabbed ? [] : page.tabs.flatMap(tab => [tab.label, wordsOf(`page.${page.id}/${tab.id}`)]);
    add(page.label, [page.sub, wordsOf(`page.${page.id}`), ...own].join(' '), groupLabel(page.group), base);
    if (tabbed) for (const tab of page.tabs) add(tab.label, wordsOf(`page.${page.id}/${tab.id}`), page.label, [...base, tab.id]);
    /** 欄がある場所の名前と道筋。タブの列が出ないページでは、ページまで */
    const place = tab => tab && tabbed ? [`${page.label} › ${tab.label}`, [...base, tab.id]] : [page.label, base];
    for (const { at, label, item } of index) {
      const [id, tabId] = at.split('/');
      const tab = page.tabs.find(entry => entry.id === tabId);
      if (id !== page.id || (tabId && !tab) || (item && !shows(item))) continue;
      const name = t(label);
      add(name, wordsOf(label), ...place(tab), name);
    }
    for (const field of page.entry?.fields ?? []) {
      if (field.section === page.sectionId) add(field.label, field.words, ...place(page.tabs.find(entry => entry.id === field.tab)), field.label);
    }
  }
  return hits;
}
