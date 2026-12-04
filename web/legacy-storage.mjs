// 旧名（agent-host-*・ply-*）の localStorage / sessionStorage キーを、起動時に 1 回だけ新名（pleiad-*）へ写す（#134 S1。plan-v2 §6.6）。
// 旧キーは残す（N より前へダウングレードしたとき用。S3 で消す）。
// ブラウザから直接読み込まれるため Node 依存を持たず、core/legacy-names.mjs の LEGACY_STORAGE_KEYS と同じ表を持つ。

export const LEGACY_LOCAL_STORAGE_KEYS = Object.freeze({
  'agent-host-bot-view': 'pleiad-bot-view', // legacy-name-ok
  'agent-host-channel-drafts': 'pleiad-channel-drafts', // legacy-name-ok
  'agent-host-current': 'pleiad-current', // legacy-name-ok
  'agent-host-current-title': 'pleiad-current-title', // legacy-name-ok
  'agent-host-drafts-v1': 'pleiad-drafts-v1', // legacy-name-ok
  'agent-host-emoji-recent': 'pleiad-emoji-recent', // legacy-name-ok
  'agent-host-lang': 'pleiad-lang', // legacy-name-ok
  'agent-host-lang-source': 'pleiad-lang-source', // legacy-name-ok
  'agent-host-read-completions': 'pleiad-read-completions', // legacy-name-ok
  'agent-host-side': 'pleiad-side', // legacy-name-ok
  'agent-host-side-recent': 'pleiad-side-recent', // legacy-name-ok
  'agent-host-side-routines-open': 'pleiad-side-routines-open', // legacy-name-ok
  'agent-host-side-tab': 'pleiad-side-tab', // legacy-name-ok
  'agent-host-sidebar': 'pleiad-sidebar', // legacy-name-ok
  'agent-host-sidebar-width': 'pleiad-sidebar-width', // legacy-name-ok
  'agent-host-theme': 'pleiad-theme', // legacy-name-ok
  'agent-host-view': 'pleiad-view', // legacy-name-ok
  'agent-host-work-list': 'pleiad-work-list', // legacy-name-ok
  'ply-context-tab': 'pleiad-context-tab', // legacy-name-ok
  'ply-message-receipts': 'pleiad-message-receipts', // legacy-name-ok
  'ply-update-interrupts-dismissed': 'pleiad-update-interrupts-dismissed', // legacy-name-ok
  'ply-voice-debug': 'pleiad-voice-debug', // legacy-name-ok
});

export const LEGACY_SESSION_STORAGE_KEYS = Object.freeze({
  'ply-update-notice': 'pleiad-update-notice', // legacy-name-ok
  'ply-version-reload': 'pleiad-version-reload', // legacy-name-ok
});

/** 接頭辞つきの動くキー（<接頭辞><値>）。接頭辞が合う旧キーを、同じ値の部分を付けた新キーへ写す */
export const LEGACY_SESSION_STORAGE_PREFIXES = Object.freeze({
  'ply-update-deferred:': 'pleiad-update-deferred:', // legacy-name-ok
});

function copyMissing(storage, map) {
  if (!storage) return 0;
  let copied = 0;
  for (const [oldKey, newKey] of Object.entries(map)) {
    try {
      if (storage.getItem(newKey) !== null) continue;
      const legacy = storage.getItem(oldKey);
      if (legacy !== null) {
        storage.setItem(newKey, legacy);
        copied++;
      }
    } catch { /* Storage can be unavailable in restricted contexts. */ }
  }
  return copied;
}

function copyMissingPrefixed(storage, prefixes) {
  if (!storage) return 0;
  let copied = 0;
  try {
    const keys = [];
    for (let i = 0; i < storage.length; i++) keys.push(storage.key(i));
    for (const key of keys) {
      if (typeof key !== 'string') continue;
      for (const [oldPrefix, newPrefix] of Object.entries(prefixes)) {
        if (!key.startsWith(oldPrefix)) continue;
        const newKey = newPrefix + key.slice(oldPrefix.length);
        if (storage.getItem(newKey) !== null) continue;
        const legacy = storage.getItem(key);
        if (legacy !== null) {
          storage.setItem(newKey, legacy);
          copied++;
        }
      }
    }
  } catch { /* Storage can be unavailable in restricted contexts. */ }
  return copied;
}

/** 新キーがまだ無いものだけ旧キーから写す（旧キーは消さない）。写した件数を返す */
export function migrateLegacyStorage({ local = null, session = null } = {}) {
  let ls = local;
  let ss = session;
  if (!ls) { try { ls = globalThis.localStorage ?? null; } catch { ls = null; } }
  if (!ss) { try { ss = globalThis.sessionStorage ?? null; } catch { ss = null; } }
  return copyMissing(ls, LEGACY_LOCAL_STORAGE_KEYS) + copyMissing(ss, LEGACY_SESSION_STORAGE_KEYS)
    + copyMissingPrefixed(ss, LEGACY_SESSION_STORAGE_PREFIXES);
}

migrateLegacyStorage();
