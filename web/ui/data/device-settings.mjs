import { createStore } from 'zustand/vanilla';
import { computerUsePrefs } from '../../computer-prefs.mjs';
import { apiKeyList } from '../../api-key-ui.mjs';
import { resolveClientLocale } from '../../i18n.mjs';

/** @typedef {Pick<ReturnType<typeof import('../../transport.mjs').createTransport>, 'request' | 'subscribe'>} Transport */
/** @typedef {'auto' | 'light' | 'dark'} Theme */
/** @typedef {'auto' | 'ja' | 'en'} Language */
/** @typedef {{ setting: Language, lang: Exclude<Language, 'auto'> }} Locale */
/** @typedef {{ available: boolean, sleep: 'working' | 'off' }} Resident */
/** @typedef {{ supported: boolean, enabled: boolean, blocked?: boolean }} LoginStatus */
/** @typedef {{ computerUse?: { supported: boolean, reason?: string } }} Capabilities */
/** @typedef {ReturnType<typeof computerUsePrefs>} ComputerPrefs */

/**
 * 設定 › 通話の状態を待つ上限（ミリ秒）。中継越しで返事が来ないまま空のページにせず、
 * 読めなかったことと「再試行」を出す（web/ui/frame/settings/VoiceSettings.tsx）
 */
const VOICE_READ_TIMEOUT_MS = 15_000;

/**
 * @param {{
 * transport: Transport,
 * connection: ReturnType<typeof import('./settings-connection.mjs').createSettingsConnection>,
 * initialLocale: Locale,
 * initialTheme: Theme,
 * initialPrefs?: Parameters<typeof computerUsePrefs>[0],
 * applyTheme: (theme: Theme) => void,
 * loginItem?: { get: () => Promise<LoginStatus>, set: (enabled: boolean) => Promise<LoginStatus> },
 * platform?: string,
 * voiceUnavailable?: string,
 * }} options
 */
export function createDeviceSettings({ transport, connection, initialLocale, initialTheme, initialPrefs, applyTheme, loginItem, platform, voiceUnavailable }) {
  const { request } = transport;
  const shared = createStore(() => ({
    locale: initialLocale, theme: initialTheme, resident: /** @type {Resident | null} */ (null),
    login: /** @type {LoginStatus | null} */ (null), computer: computerUsePrefs(initialPrefs),
    capabilities: /** @type {Capabilities | null} */ (null),
  }));
  const snapshot = { subscribe: shared.subscribe, getSnapshot: shared.getState };
  let residentVersion = 0;
  let computerVersion = 0;
  let hostVersion = 0;
  let loginVersion = 0;
  let computerSave = Promise.resolve();
  const unsubscribe = transport.subscribe(frame => {
    const event = frame.event;
    if (frame.kind === 'ready') {
      hostVersion++;
      computerVersion++;
      residentVersion++;
      shared.setState({ capabilities: null, resident: null });
      const resolved = resolveClientLocale(frame.locale);
      if (resolved) shared.setState({ locale: { setting: resolved.setting, lang: resolved.lang } });
      void refreshResident();
    } else if (frame.kind === 'event' && event.type === 'prefs') {
      computerVersion++;
      const resolved = resolveClientLocale(event.locale);
      shared.setState({ computer: computerUsePrefs(event.prefs), ...(resolved ? { locale: { setting: resolved.setting, lang: resolved.lang } } : {}) });
    } else if (frame.kind === 'event' && event.type === 'remoteStatus' && event.status?.resident) {
      residentVersion++;
      shared.setState({ resident: event.status.resident });
    }
  });
  async function refreshResident() {
    const revision = ++residentVersion;
    const status = await connection.operations.remoteStatus().catch(() => null);
    if (revision === residentVersion) shared.setState({ resident: status?.resident ?? null });
  }
  /** @param {Partial<Resident>} patch */
  async function saveResident(patch) {
    const revision = ++residentVersion;
    const status = await request('setRemoteResident', patch);
    if (revision === residentVersion && status?.resident) shared.setState({ resident: status.resident });
  }
  /** @param {string} op @param {Record<string, unknown>} [args] @param {{ timeoutMs?: number }} [options] */
  const invoke = (op, args = {}, options) => request('invoke', { op, args }, options);
  const keys = {
    listKeys: () => apiKeyList(request),
    loginPlus: connection.operations.plusLogin,
    openKeys: () => connection.openSettings('apiKeys'),
    /** @param {'voice' | 'computer:decider'} use @param {string|null} id */
    choose: (use, id) => request('setApiKeyUse', { use, id }),
    /** @param {'voice' | 'computer:decider'} use @param {string} key */
    async register(use, key) {
      const { id } = await request('setApiKey', { provider: 'openrouter', label: '', key });
      await keys.choose(use, id);
      await invoke('apiKeys.check', { id }).catch(() => null);
    },
    /** @param {(event: any) => void} listener */
    onChange: listener => transport.subscribe(frame => {
      if (frame.kind === 'ready' || (frame.kind === 'event' && (
        ['voiceChanged', 'apiKeysChanged', 'plusStatus'].includes(frame.event.type)
        || (frame.event.type === 'settingsChanged' && frame.event.keys?.includes('voice'))
      ))) listener(frame.event);
    }),
  };
  return {
    dispose: unsubscribe,
    refreshResident,
    /** @param {Parameters<typeof computerUsePrefs>[0]} prefs */
    receivePrefs(prefs) {
      computerVersion++;
      shared.setState({ computer: computerUsePrefs(prefs) });
    },
    /** @param {Capabilities | null} capabilities */
    receiveCapabilities(capabilities) { shared.setState({ capabilities }); },
    general: {
      ...snapshot, platform, saveResident,
      /** @param {() => void} listener */
      subscribeAvailability: listener => shared.subscribe((next, previous) => {
        if (Boolean(next.resident?.available) !== Boolean(previous.resident?.available)) listener();
      }),
      async refreshLogin() {
        if (!loginItem) return;
        const at = ++loginVersion;
        const login = await loginItem.get().catch(() => null);
        if (at === loginVersion) shared.setState({ login });
      },
      /** @param {boolean} enabled */
      async setLogin(enabled) {
        if (!loginItem) return;
        const at = ++loginVersion;
        const login = await loginItem.set(enabled);
        if (at === loginVersion) shared.setState({ login });
      },
    },
    appearance: {
      ...snapshot,
      /** @param {Theme} theme */
      setTheme(theme) { applyTheme(theme); shared.setState({ theme }); },
      /** @param {Language} value */
      setLanguage: value => connection.operations.setPreference('locale', value),
    },
    computer: {
      ...snapshot, ...keys,
      /** @param {(current: ComputerPrefs) => ComputerPrefs} change */
      save(change) {
        const host = hostVersion;
        const next = computerSave.then(async () => {
          if (host !== hostVersion) return;
          const revision = computerVersion;
          const value = change(shared.getState().computer);
          const reply = await connection.operations.setPreference('computerUse', value);
          if (revision === computerVersion) shared.setState({ computer: computerUsePrefs(reply ?? { computerUse: value }) });
        });
        computerSave = next.catch(() => {});
        return next;
      },
    },
    voice: {
      ...keys, unavailable: voiceUnavailable,
      read: () => invoke('voice.status', {}, { timeoutMs: VOICE_READ_TIMEOUT_MS }),
      /** @param {Record<string, string | number | boolean | null>} value */
      save: value => invoke('settings.set', { key: 'voice', value }),
    },
  };
}
