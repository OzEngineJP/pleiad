import { useSettingChanges } from '../../patterns/SettingSave';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { keySelect, registerForm, statusLine, manageLink, keepFocus } from '../../../api-key-ui.mjs';
import { keyRadioRow, plusKeyRow, plusRowVisible } from '../../../plus-key-row.mjs';
import { el } from '../../../dom.mjs';
import { openExternalLink } from '../../../link-open.mjs';
import type { Translate } from '../types';

type Source = ReturnType<typeof createDeviceSettings>['computer'];
type Keys = Awaited<ReturnType<Source['listKeys']>>;
const preserveFocus = keepFocus as unknown as (root: HTMLElement, wanted: string) => () => void;

export function useDeviceSettingsPage<T>(source: Pick<Source, 'onChange'>, load: () => Promise<T>, enabled = true) {
  const { revision: settingsRevision } = useSettingChanges();
  const revision = useRef(0);
  // 開いている間の区切り。閉じた・source が替わった後に届いた結果は出さない
  const epoch = useRef(0);
  // まだ何も出していないうちは、後から読み直しが始まっていても、届いた結果を出す。
  // 出来事（Plus の状態など）が読み終わるより速く続くと、どの結果も古い扱いで捨てられ、ページが空のまま残るため
  const shown = useRef(false);
  const [value, setValue] = useState<T>();
  const reload = useRef(load);
  reload.current = load;
  const refresh = useRef(async () => {
    const at = ++revision.current;
    const era = epoch.current;
    const next = await reload.current();
    if (era === epoch.current && (at === revision.current || !shown.current)) {
      shown.current = true;
      setValue(next);
    }
  }).current;
  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const unsubscribe = source.onChange(() => { void refresh(); });
    return () => { epoch.current++; revision.current++; unsubscribe(); };
  }, [source, enabled, refresh, settingsRevision]);
  return { value, refresh };
}

export function OpenRouterSettings({ source, t, keys, refresh, call = false }: {
  source: Pick<Source, 'choose' | 'register' | 'loginPlus' | 'openKeys'>;
  call?: boolean;
  t: Translate;
  keys: Keys | null;
  refresh: () => Promise<void>;
}) {
  const use = call ? 'call:reply' : 'computer:decider';
  const root = useRef<HTMLDivElement>(null);
  const focus = useRef<string | null>(null);
  const busy = useRef(false);
  const [message, setMessage] = useState('');
  const [registering, setRegistering] = useState(false);
  const selection = keys?.uses?.[use];
  const viaPlus = selection === 'plus';
  const plus = keys?.plus;
  const deferred = keys?.migration?.state === 'deferred';
  const title = call ? t('apiKeys.call.title') : t('apiKeys.computer.title');
  const selectLabel = call ? title : t('apiKeys.computer.selectLabel');
  const pickerFocus = 'sel:decider';
  const registerFocus = 'regin:decider';

  // The key picker, provider rows and registration form are shared with the other settings pages.
  useLayoutEffect(() => {
    const box = root.current;
    if (!box) return;
    const entries = (keys?.keys ?? []).filter((key: Keys['keys'][number]) => key.provider === 'openrouter');
    const selected = entries.find((key: Keys['keys'][number]) => key.id === selection);
    const group = document.createElement('div');
    group.className = 'rm-opts';
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', selectLabel);

    async function change(run: () => Promise<unknown>, done: string, focusTarget = pickerFocus) {
      if (busy.current) return;
      busy.current = true;
      focus.current = focusTarget;
      try { await run(); setMessage(done); }
      catch (error) {
        const args = { error: String((error as Error).message) };
        setMessage(t('settings.computer.saveFailed', args));
      }
      finally { await refresh(); busy.current = false; }
    }
    const choose = (id: string | null) => {
      const done = call ? t('voice.settings.saved') : id === 'plus' ? t('apiKeys.computer.plusChosen') : id ? t('apiKeys.computer.chosen') : t('apiKeys.computer.unchosen');
      return change(() => source.choose(use, id), done, id === 'plus' ? 'plus' : id === null ? 'row:none' : pickerFocus);
    };
    if (plus && plusRowVisible(plus)) {
      const { row, selectable } = plusKeyRow({ info: plus, checked: viaPlus, onChoose: () => void choose('plus'),
        onLogin: () => { void source.loginPlus().catch(() => {}); } });
      group.append(row);
      if (!call && viaPlus && (plus.limitReached || !selectable)) {
        const text = plus.limitReached && selectable ? t('apiKeys.computer.plusLimit') : t('apiKeys.computer.plusUnusable');
        const warning = el('p', 'rm-err', text);
        warning.setAttribute('role', 'alert');
        group.append(warning);
        if (plus.profileUrl && plus.signedIn) {
          const actions = el('div', 'rm-acts');
          const manage = el('button', 'btn btn-quiet', t('settings.plus.manage')) as HTMLButtonElement;
          manage.type = 'button';
          manage.onclick = () => openExternalLink(plus.profileUrl);
          actions.append(manage);
          group.append(actions);
        }
      }
    }
    const sub = document.createElement('span');
    if (selected) {
      sub.append(statusLine(selected), ' · ', manageLink(source.openKeys));
    } else if (!selected) sub.append(t('apiKeys.delegation.selectKey'));
    const pickerOptions = {
      keys: entries, current: selected?.id ?? null, label: selectLabel, focusKey: pickerFocus,
      provider: 'openrouter', noNone: true, choose,
      noneLabel: t('apiKeys.delegation.selectKey'),
      register: () => { focus.current = registerFocus; setRegistering(true); },
    };
    const picker = keys && !deferred ? keySelect(pickerOptions) : null;
    picker?.element.addEventListener('click', (event: Event) => event.stopPropagation());
    picker?.element.addEventListener('keydown', (event: Event) => event.stopPropagation());
    group.append(keyRadioRow({
      name: 'OpenRouter', checked: Boolean(selected) && !deferred,
      disabled: !picker, sub: deferred ? t('apiKeys.deferredShort') : sub,
      end: picker?.element, onChoose: picker?.open, focusKey: 'row:decider',
    }));
    if (!call) group.append(keyRadioRow({ name: t('apiKeys.computer.none'), sub: t('apiKeys.computer.noneSub'),
      checked: !viaPlus && !selected, disabled: !keys, onChoose: () => void choose(null), focusKey: 'row:none' }));
    box.append(group);
    const form = registering && keys && !deferred ? registerForm({
      provider: 'openrouter', label: title, storage: keys.storage, openPage: source.openKeys, focusKey: registerFocus,
      onSubmit: (key: string) => void change(async () => {
        await source.register(use, key);
        focus.current = pickerFocus;
        setRegistering(false);
      }, call ? t('voice.settings.saved') : t('apiKeys.computer.registered')),
      onCancel: () => { focus.current = pickerFocus; setRegistering(false); },
    }) : null;
    if (form) box.append(form);
    if (focus.current) {
      preserveFocus(box, focus.current)();
      focus.current = null;
    }
    return () => {
      if (box.contains(document.activeElement)) focus.current ??= (document.activeElement as HTMLElement).dataset.fk ?? pickerFocus;
      if (picker?.button.getAttribute('aria-expanded') === 'true') picker.button.click();
      group.remove();
      form?.remove();
    };
  }, [call, source, keys, t, registering, selection, viaPlus, plus, deferred, use, title, selectLabel, pickerFocus, registerFocus, refresh]);

  return <section className="nf-section"><h4>{title}</h4>
    <div className="nf-card" ref={root} />
    <p className="mp-note">{call ? t('apiKeys.call.note') : t('apiKeys.computer.note')}</p>
    <p className="rm-state" role="status">{message}</p>
  </section>;
}
