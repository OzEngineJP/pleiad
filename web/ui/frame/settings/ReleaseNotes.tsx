import { useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { t } from '../../../i18n.mjs';
import { planNotes, stripUnsafeLinks, FOLD_LIMIT, FOLD_SHOWN, PAGE } from '../../../release-notes.mjs';
import { renderMarkdown } from '../../../render.mjs';
import { Button } from '../../components/Button';

type Group = ReturnType<typeof planNotes>['groups'][number];
type Release = Group['rows'][number] & {
  version: string;
  date?: string;
  title?: string;
  body?: string;
  sections?: { title: string; items: string[] }[];
};

function MarkdownBody({ body }: { body: string }) {
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = content.current!;
    const fragment = host.ownerDocument.createRange().createContextualFragment(renderMarkdown(body));
    stripUnsafeLinks(fragment);
    host.append(fragment);
    return () => { host.textContent = ''; };
  }, [body]);
  return <div className="rn-content" ref={content} />;
}

function ReleaseBody({ release }: { release: Release }) {
  if (typeof release.body === 'string') return <MarkdownBody body={release.body} />;
  return <div className="rn-content">
    {(Array.isArray(release.sections) ? release.sections : []).map((section, index) =>
      <ReleaseSection key={index} section={section} />)}
  </div>;
}

function ReleaseSection({ section }: { section: NonNullable<Release['sections']>[number] }) {
  return <>
    <h4>{section.title}</h4>
    <ul>{(Array.isArray(section.items) ? section.items : []).map((item, index) => <li key={index}>{item}</li>)}</ul>
  </>;
}

type NotesState = ReturnType<typeof createReleaseNotesState>;
export function createReleaseNotesState() {
  return { shape: '', opened: new Set<string>(), shown: new Map<string, number>() };
}

export function scrollToReleaseHeading(heading: HTMLDivElement | null, reduceMotion: () => boolean) {
  heading?.scrollIntoView?.({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
  return Boolean(heading);
}

function NoteRow({ release, current, opened, fresh, focus }:
  { release: Release; current: string; opened: Set<string>; fresh: boolean; focus: boolean }) {
  const [open, setOpen] = useState(() => opened.has(release.version));
  const [read, setRead] = useState(open);
  const head = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { if (focus) head.current?.focus(); }, [focus]);
  function toggle() {
    if (open) opened.delete(release.version);
    else {
      opened.add(release.version);
      setRead(true);
    }
    setOpen(!open);
  }
  const date = String(release.date ?? '').replaceAll('-', '/');
  const meta = [release.version, date, release.version === current ? t('updates.notes.current') : ''].filter(Boolean).join(' · ');
  return <div className={`rn-row${open ? ' open' : ''}${fresh ? ' rn-in' : ''}`}>
    <Button className="rn-head" aria-expanded={open} onClick={toggle} ref={head}>
      <svg className="rn-chev" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="rn-txt">
        <span className="rn-meta">{meta}</span>
        <span className="rn-title">{release.title || `Pleiad ${release.version}`}</span>
      </span>
    </Button>
    <div className="rn-body"><div>{read && <ReleaseBody release={release} />}</div></div>
  </div>;
}

function NoteGroup({ group, current, retained, headingRef, reduceMotion }: {
  group: Group; current: string; retained: NotesState; headingRef?: Ref<HTMLDivElement>; reduceMotion: () => boolean;
}) {
  const releases = group.rows as Release[];
  const initial = group.past ? PAGE : releases.length > FOLD_LIMIT ? FOLD_SHOWN : releases.length;
  const [count, setCount] = useState(() => retained.shown.get(group.key) ?? initial);
  const [firstNew, setFirstNew] = useState(-1);
  const [animated, setAnimated] = useState<Set<number>>(() => new Set());
  function showMore() {
    const next = Math.min(releases.length, group.past ? count + PAGE : releases.length);
    retained.shown.set(group.key, next);
    setFirstNew(count);
    if (!reduceMotion()) {
      const added = releases.slice(count, next).map((_, index) => count + index);
      setAnimated(previous => new Set([...previous, ...added]));
    }
    setCount(next);
  }
  return <div className="rn-group">
    {group.head && <div className="rn-gh" ref={headingRef}>
      {group.head}{group.detail && <span>{group.detail}</span>}
    </div>}
    <div className="rn-list">
      {releases.slice(0, count).map((release, index) => <NoteRow
        key={`${release.version}:${index}`} release={release} current={current} opened={retained.opened}
        fresh={animated.has(index)} focus={index === firstNew} />)}
    </div>
    {count < releases.length && <Button className="btn btn-quiet rn-more" onClick={showMore}>
      {group.past ? t('updates.notes.more') : t('updates.notes.showMore', { count: releases.length - count })}
    </Button>}
  </div>;
}

export function ReleaseNotes({ info, state, retained, headingRef, reduceMotion }: Parameters<typeof planNotes>[0] & {
  retained: NotesState; headingRef?: Ref<HTMLDivElement>; reduceMotion: () => boolean;
}) {
  const { current, groups } = planNotes({ info, state });
  const shape = JSON.stringify(groups.map(group => [group.key, (group.rows as Release[]).map(release => release.version)]));
  const autoOpened = groups.flatMap(group => {
    const first = group.rows[0] as Release | undefined;
    return first && (group.open || (groups.length === 1 && group.past)) ? [first.version] : [];
  });
  const defaults = JSON.stringify(autoOpened);
  const active = useMemo(() => retained.shape === shape ? retained : {
    shape, opened: new Set<string>([...retained.opened, ...JSON.parse(defaults)]), shown: new Map<string, number>(),
  }, [retained, shape, defaults]);
  useLayoutEffect(() => { Object.assign(retained, active); }, [retained, active]);
  return <div>{groups.map(group => <NoteGroup
    key={`${shape}:${group.key}`} group={group} current={current} retained={active}
    headingRef={group.key === 'skip' ? headingRef : undefined} reduceMotion={reduceMotion} />)}</div>;
}
