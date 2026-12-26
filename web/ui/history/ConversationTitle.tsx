import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useStore } from 'zustand';
import type { createUiStore } from '../data/ui-store.mjs';
import { ShownButton } from '../components/Shown';
import { WAND_PATH } from '../../icons.mjs';
import { Input } from '../components/Input';

export interface TitleActions {
  save: (id: string, title: string) => void;
  suggest: (id: string) => Promise<string | undefined>;
}
export interface TitleTranslations {
  subscribe: (listener: () => void) => () => void;
  placeholder: () => string;
  titleLabel: () => string;
  suggestLabel: () => string;
}

// The chat uses the default ids. The channel thread mounts a second copy with its own ids (web/channels/thread.mjs).
export type TitleIds = { field: string; edit: string; wand: string };
const CHAT_TITLE_IDS: TitleIds = { field: 'titleField', edit: 'titleEdit', wand: 'titleWand' };

export function ConversationTitle({ store, actions, translations, ids = CHAT_TITLE_IDS }: {
  store: ReturnType<typeof createUiStore>;
  actions: TitleActions;
  translations: TitleTranslations;
  ids?: TitleIds;
}) {
  const header = useStore(store, state => state.header);
  const current = useStore(store, state => state.current);
  const placeholder = useSyncExternalStore(translations.subscribe, translations.placeholder);
  const titleLabel = useSyncExternalStore(translations.subscribe, translations.titleLabel);
  const suggestLabel = useSyncExternalStore(translations.subscribe, translations.suggestLabel);
  const input = useRef<HTMLInputElement>(null);
  const title = header.id === current ? header.title : '';
  const busy = header.id === current && header.busy;
  const titleStatus = header.id === current ? header.titleStatus : null;
  useLayoutEffect(() => {
    if (input.current) input.current.value = title;
  }, [current, title]);

  async function suggest() {
    if (!current) return;
    const value = await actions.suggest(current);
    if (value === undefined || store.getState().current !== current || !input.current) return;
    const field = input.current;
    // The store notification enables the field when the suggestion completes.
    requestAnimationFrame(() => {
      if (input.current !== field || store.getState().current !== current || field.disabled) return;
      field.value = value;
      field.focus();
      field.select();
    });
  }

  return <span className={busy ? 'title-field generating' : 'title-field'} id={ids.field} data-save-status={titleStatus ?? undefined}>
    <Input id={ids.edit} ref={input} placeholder={placeholder} aria-label={titleLabel} autoComplete="off"
      disabled={!current || busy || (header.id === current && header.locked)} aria-busy={busy || titleStatus === 'saving'}
      onBlur={event => { if (current && !busy) actions.save(current, event.currentTarget.value.trim()); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key !== 'Enter') return;
        event.preventDefault();
        event.currentTarget.blur();
      }} />
    <ShownButton className={busy ? 'btn btn-icon busy' : 'btn btn-icon'} id={ids.wand} title={suggestLabel}
      shown={Boolean(header.suggest)} kind="fast" disabled={!current || busy || header.locked || !header.suggest || header.unsent} onClick={suggest}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={WAND_PATH} /></svg>
    </ShownButton>
  </span>;
}
