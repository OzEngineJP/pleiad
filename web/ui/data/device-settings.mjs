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
 * 設定の画面が状態の読み取りを待つ上限（ミリ秒）。中継越しで返事が来ないまま待ちの表示を残さず、
 * 読めなかったこととやり直しを出す（web/ui/frame/settings の VoiceSettings.tsx・MemorySettings.tsx）
 */
const STATE_READ_TIMEOUT_MS = 15_000;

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
 * botEnablement?: Pick<ReturnType<typeof import('../../bot-enablement.mjs').createBotEnablement>, 'read' | 'write'>,
 * }} options
 */
export function createDeviceSettings({ transport, connection, initialLocale, initialTheme, initialPrefs, applyTheme, loginItem, platform, voiceUnavailable, botEnablement }) {
  const { request } = transport;
  const shared = createStore(() => ({
    locale: initialLocale, theme: initialTheme, resident: /** @type {Resident | null} */ (null),
    login: /** @type {LoginStatus | null} */ (null), computer: computerUsePrefs(initialPrefs),
    capabilities: /** @type {Capabilities | null} */ (null),
    /** この PC で bot を使うか。読めるまで null */
    botEnabled: /** @type {boolean | null} */ (null),
    /** botEnabled の読み取りに失敗した */
    botReadFailed: false,
  }));
  let botVersion = 0;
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
      void refreshBot();
    } else if (frame.kind === 'event' && event.type === 'botEnablementChanged') {
      void refreshBot();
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
  async function refreshBot() {
    if (!botEnablement) return;
    const at = ++botVersion;
    shared.setState({ botReadFailed: false });
    const value = await botEnablement.read({ timeoutMs: STATE_READ_TIMEOUT_MS }).catch(() => null);
    if (at !== botVersion) return;
    shared.setState(typeof value === 'boolean' ? { botEnabled: value } : { botReadFailed: true });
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
    openKeys: () => connection.openSettings('secrets'),
    /** @param {'computer:decider'|'call:reply'} use @param {string|null} id */
    choose: (use, id) => request('setApiKeyUse', { use, id }),
    /** @param {'computer:decider'|'call:reply'} use @param {string} key */
    async register(use, key) {
      const { id } = await request('setApiKey', { provider: 'openrouter', label: '', key });
      await keys.choose(use, id);
      await invoke('apiKeys.check', { id }).catch(() => null);
    },
    /** @param {(event: any) => void} listener */
    onChange: listener => transport.subscribe(frame => {
      if (frame.kind === 'ready' || (frame.kind === 'event' && ['apiKeysChanged', 'plusStatus'].includes(frame.event.type))) listener(frame.event);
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
      ...snapshot, platform, saveResident, refreshBot,
      /** bot を使う・使わない。サーバーが返した値を反映する */
      async setBot(/** @type {boolean} */ enabled) {
        if (!botEnablement) return;
        const at = ++botVersion;
        const value = await botEnablement.write(enabled);
        if (at === botVersion && typeof value === 'boolean') shared.setState({ botEnabled: value });
      },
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
      keys,
      unavailable: voiceUnavailable,
      /** @param {(event: any) => void} listener */
      onChange: listener => transport.subscribe(frame => {
        if (frame.kind === 'ready' || (frame.kind === 'event' && frame.event.type === 'settingsChanged' && frame.event.keys?.includes('voice'))) listener(frame.event);
      }),
      read: () => invoke('voice.status', {}, { timeoutMs: STATE_READ_TIMEOUT_MS }),
      /** @param {Record<string, string | number | boolean | null>} value */
      save: value => invoke('settings.set', { key: 'voice', value }),
    },
  };
}
