import { fmt, t } from '../../../i18n.mjs';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '../../components/Controls';
import { Menu, type MenuItem } from '../../components/Menu';
import { Icon } from '../Icon';
import { below } from './PageMenu';
import type { WorkspaceGroup, WorkspaceItem, WorkspaceSwitcher as Switcher } from '../workspaces';

const order: WorkspaceGroup[] = ['personal', 'organization', 'shared'];
const heading = (group: WorkspaceGroup) => group === 'personal' ? t('workspacePages.pages.workspaceGroup.personal')
  : group === 'organization' ? t('workspacePages.pages.workspaceGroup.organization') : t('workspacePages.pages.workspaceGroup.shared');

/** The name on the row and in the menu. The personal workspace is the person's own pages, whatever Plus calls it. */
const nameOf = (item: WorkspaceItem) => item.kind === 'personal' ? t('workspacePages.pages.personalWorkspace') : item.name;
/** A square with the first letter: the organization's for an organization, the account's (its chosen name, else its email) for the personal one. */
const initialOf = (item: WorkspaceItem, account?: string) => (Array.from((item.kind === 'personal' ? account : '') || nameOf(item))[0] ?? '').toLocaleUpperCase();

/** 「この組織は 2026年12月29日 に削除される予定のため、読み取り専用です」。日付が読めないときは日付なしの文 */
const scheduledNote = (deleteAt: string) => {
  const date = fmt.dateTime(deleteAt, { year: 'numeric', month: 'long', day: 'numeric' });
  return date ? t('workspacePages.pages.scheduledNote', { date }) : t('workspacePages.pages.readOnly');
};

/**
 * The workspace the page list shows, above the search. One workspace to choose from: a plain name (nothing to press).
 * Several: it opens the menu of personal / organizations / pages shared with the person.
 */
export function WorkspaceSwitcher({ switcher }: { switcher: Switcher }) {
  const state = useSyncExternalStore(switcher.subscribe, switcher.getState);
  const button = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<ReturnType<typeof below> | null>(null);
  useEffect(() => {
    void switcher.refresh();
    // The list is read when the page list opens. A person who stays on this screen while an organization is made (or they join one)
    // would keep the old list, and a host that could not answer at first (not signed in yet, Plus unreachable) would keep the row hidden.
    // Ask again whenever they come back to the window.
    const again = () => { if (document.visibilityState !== 'hidden') void switcher.refresh(); };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [switcher]);
  const current = state.items.find(item => item.id === state.current);
  if (!current) return null;
  const markOf = (item: WorkspaceItem) => <span className="wp-ws-mark" aria-hidden="true">{initialOf(item, state.displayName || state.email)}</span>;
  const mark = markOf(current);
  // 削除予定の組織は読めるが書けない。開いたままの画面でその理由が分かるよう、行の下に日付つきで一行出す
  const note = current.deleteAt ? <p className="wp-ws-note">{scheduledNote(current.deleteAt)}</p> : null;
  if (state.items.length < 2) {
    return <><div className="wp-workspace" data-static="true">{mark}<span className="wp-ws-name">{nameOf(current)}</span></div>{note}</>;
  }
  const items: MenuItem[] = [];
  for (const group of order) {
    const members = state.items.filter(item => item.group === group);
    if (!members.length) continue;
    items.push({ head: heading(group) });
    for (const item of members) {
      items.push({ key: item.id, icon: markOf(item), label: nameOf(item), checked: item.id === current.id,
        ...(item.deleteAt && { hint: t('workspacePages.pages.scheduledForDeletion') }), onClick: () => { void switcher.select(item.id); } });
    }
  }
  return <>
    <Button ref={button} type="button" className="wp-workspace" aria-haspopup="menu" aria-expanded={anchor !== null}
      onClick={event => setAnchor(anchor ? null : { ...below(event.currentTarget), x: event.currentTarget.getBoundingClientRect().left, alignRight: false })}>
      {mark}<span className="wp-ws-name">{nameOf(current)}</span><Icon name="down" />
    </Button>
    {note}
    {anchor && <Menu label={t('workspacePages.pages.workspace')} anchor={anchor} opener={button.current} items={items} onClose={() => setAnchor(null)} />}
    {state.failed && <p role="alert" className="wp-error">{t('workspacePages.pages.switchFailed')}</p>}
  </>;
}
