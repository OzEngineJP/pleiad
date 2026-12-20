import { useCallback, useState, useSyncExternalStore } from 'react';
import type { createUiStore } from '../data/ui-store.mjs';
import { CallEntry, type Entry } from './ConversationCall';
import { Button } from '../components/Button';
import { MENU_PATH } from '../../icons.mjs';
import { ConversationTitle, type TitleActions, type TitleIds, type TitleTranslations } from '../history/ConversationTitle';
import { ConversationHeader, type HeaderActions, type HeaderIds, type HeaderTranslations } from '../history/ConversationHeader';

// スレッド（チャンネルの流れ）の題の行。題と右の入口（ToDo・目次・ブラウザー・⋮）はチャットと同じ部品で、
// 前に「≡」と「# チャンネル ›」、後ろに「✕」だけを足す。id はチャットと重ならない専用のもの
export const THREAD_IDS: TitleIds & { header: HeaderIds } = {
  field: 'thTitleField', edit: 'thTitleEdit', wand: 'thTitleWand',
  header: { todo: 'thTodoEntry', toc: 'thTocEntry', browser: 'thBrowserEntry', more: 'thMore' },
};

export type ThreadCrumb = { call?: Entry | null; channel: string; home: boolean };

export interface ThreadHeaderTranslations extends TitleTranslations, HeaderTranslations {
  sideTitle: () => string;
  sideLabel: () => string;
  sideShortcut: () => string;
  backLabel: (channel: string) => string;
  closeLabel: () => string;
}

export interface ThreadHeaderActions extends TitleActions, HeaderActions {
  openSidebar: () => void;
  back: () => void;
  close: () => void;
}

/** 組んだ後に素の側（thread.mjs）が使う要素。描画のたびに入れ替わらない */
export type ThreadHeaderParts = { marks?: HTMLSpanElement | null; side?: HTMLButtonElement | null; entries?: HTMLDivElement | null };

export function ThreadHeader({ store, crumb, translations, actions, parts }: {
  store: ReturnType<typeof createUiStore>;
  crumb: ThreadCrumb;
  translations: ThreadHeaderTranslations;
  actions: ThreadHeaderActions;
  parts: ThreadHeaderParts;
}) {
  const [entries, setEntries] = useState<HTMLDivElement | null>(null);
  const keepEntries = useCallback((node: HTMLDivElement | null) => { parts.entries = node; setEntries(node); }, [parts]);
  const keepSide = useCallback((node: HTMLButtonElement | null) => { parts.side = node; }, [parts]);
  const sideTitle = useSyncExternalStore(translations.subscribe, translations.sideTitle);
  const sideLabel = useSyncExternalStore(translations.subscribe, translations.sideLabel);
  const sideShortcut = useSyncExternalStore(translations.subscribe, translations.sideShortcut);
  const closeLabel = useSyncExternalStore(translations.subscribe, translations.closeLabel);
  const backLabel = useSyncExternalStore(translations.subscribe, () => translations.backLabel(crumb.channel));
  return <header className="top th-top">
    <Button ref={keepSide} id="chThreadOpenSidebar" className="btn btn-icon side-toggle side-opener th-side"
      title={sideTitle} aria-label={sideLabel} aria-controls="sidebar" aria-keyshortcuts={sideShortcut} onClick={actions.openSidebar}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={MENU_PATH} /></svg>
    </Button>
    <div className="th-crumb">
      <Button className="th-chan" title={backLabel} aria-label={backLabel} onClick={actions.back}>
        {!crumb.home && <span className="th-hash">#</span>}{crumb.channel}
      </Button>
      <span className="th-sep" aria-hidden="true">›</span>
      <span className="th-marks" ref={node => { parts.marks = node; }} />
      <ConversationTitle store={store} translations={translations} actions={actions} ids={THREAD_IDS} />
    </div>
    <CallEntry entry={crumb.call} />
    <div className="th-entries" ref={keepEntries}>
      {entries && <ConversationHeader store={store} header={entries} actions={actions} translations={translations} ids={THREAD_IDS.header} />}
    </div>
    <Button className="btn btn-icon th-close" title={closeLabel} aria-label={closeLabel} onClick={actions.close}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
    </Button>
  </header>;
}
