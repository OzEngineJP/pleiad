import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../i18n.mjs';
import { initializeEnv, page, query, reportPageState, reportPageView, text } from '../../pages/bridge.mjs';
import { installPageDownloads } from '../../pages/media.mjs';
import { Button } from '../components/Button';
import { DelayedWait } from '../components/DelayedWait';
import type { CreateRoot } from '../side-tools/mountContent';
import type { GitPanelViews } from './GitPage';
import { PageError } from './Error';
import { FilePage } from './FilePage';
import { PAGE_TOUCHED } from './Media';
import { PluginList } from './Lists';
import { readFile, readPlugins, type PageFile, type Plugins } from './model';
import { NewPage } from './NewPage';
import { Skeleton, skeletonKind } from './Skeleton';
import './page.css';

const GitPage = lazy(() => import('./GitPage').then(({ GitPage }) => ({ default: GitPage })));
const filePage = ['file', 'dir', 'attachment'].includes(page);
const watchesChanges = filePage || page === 'new' || page === 'git';
const activity = ['pointerdown', 'keydown', 'scroll', 'input', 'selectstart', 'copy', PAGE_TOUCHED];
type Read = { revision: number; state: 'ready' | 'failed'; error?: unknown };
type FileRead = { value: PageFile; revision: number };
/**
 * 読み直しで作り直さない印。HTML は同じ紙のまま枠だけ読み込み直す（Media.tsx の HtmlFrame）ので、プレビューの倍率と位置が残り、
 * 短くなったら届く所で止まる。ほかの種類は今までどおり読み終えた版へ差し替える
 */
const keyOf = (file: FileRead) => file.value.kind === 'html' ? `html:${file.value.path}` : String(file.revision);

function FileSnapshot({ file, hidden, languageRevision, source, onSource, onPart, finish }: {
  file: FileRead; hidden: boolean; languageRevision: number; source: boolean; onSource: (source: boolean) => void;
  onPart: (part: 'head' | 'tail') => void;
  finish: (file: FileRead, error?: unknown) => void;
}) {
  const complete = useCallback((error?: unknown) => finish(file, error), [file, finish]);
  return <div style={hidden ? { display:'none' } : { display:'contents' }}>
    <FilePage key={languageRevision} file={file.value} attachment={page === 'attachment'} source={source} onSource={onSource}
      onPart={onPart} finish={complete} />
  </div>;
}

function ReadOnlyPage({ container, createRoot, gitViews }: { container: HTMLElement; createRoot: CreateRoot; gitViews?: GitPanelViews }) {
  const [ready, setReady] = useState(false);
  const [envError, setEnvError] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  const [languageRevision, setLanguageRevision] = useState(0);
  const [read, setRead] = useState<Read>();
  const [pending, setPending] = useState(false);
  const [source, setSource] = useState(query.get('view') === 'source');
  const [part, setPart] = useState<'head' | 'tail'>(query.get('part') === 'tail' ? 'tail' : 'head');
  const [file, setFile] = useState<FileRead>();
  const [shownFile, setShownFile] = useState<FileRead>();
  const [plugins, setPlugins] = useState<Plugins>();
  const touched = useRef(false);
  /** 見出しの切り替え: 中の表示を替え、タブの URL（?view=）とアドレスバーにも残す */
  const changeSource = useCallback((next: boolean) => { setSource(next); reportPageView(next ? 'source' : 'preview'); }, []);
  const reread = useCallback(() => {
    touched.current = false;
    setPending(false);
    setRevision(value => value + 1);
  }, []);
  const changePart = useCallback((next: 'head' | 'tail') => {
    setPart(next);
    reread();
  }, [reread]);
  const finish = useCallback((error?: unknown) => {
    setRead({ revision, state:error ? 'failed' : 'ready', error });
  }, [revision]);
  useEffect(() => {
    const lifetime = new AbortController();
    const { signal } = lifetime;
    void initializeEnv(signal).then(() => {
      if (!signal.aborted) setReady(true);
    }, error => { if (!signal.aborted) setEnvError(error); });
    function markTouched() { touched.current = true; }
    function command(event: Event) {
      const detail = (event as CustomEvent).detail;
      const type = detail?.type;
      if (type === 'view' && filePage) setSource(detail.view === 'source');
      if (type === 'reread' || (type === 'changed' && watchesChanges && !touched.current)) reread();
      else if (type === 'changed' && watchesChanges) setPending(true);
    }
    for (const name of activity) document.addEventListener(name, markTouched, { capture:true, passive:true, signal });
    window.addEventListener('pleiad:page-command', command, { signal });
    window.addEventListener('pleiad:refresh', () => setLanguageRevision(value => value + 1), { signal });
    return () => lifetime.abort();
  }, [reread]);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    const onError = (error: unknown) => { if (!signal.aborted) finish(error); };
    if (filePage) void readFile(signal, part).then(value => {
      if (signal.aborted) return;
      document.title = `${value.name} · Pleiad`;
      setFile({ value, revision });
    }, onError);
    else if (page === 'plugins') void readPlugins(signal).then(entries => {
      if (signal.aborted) return;
      document.title = `${text('new.plugins')} · Pleiad`;
      setPlugins(entries);
      finish();
    }, onError);
    else if (page === 'new') document.title = `${text('newTab')} · Pleiad`;
    return () => controller.abort();
  }, [ready, revision, part, finish]);
  const current = read?.revision === revision ? read : undefined;
  const state = envError ? 'failed' : current?.state ?? 'loading';
  useEffect(() => {
    container.setAttribute('aria-busy', String(state === 'loading'));
    reportPageState(state);
  }, [container, state, revision]);
  const finishFile = useCallback((file: FileRead, error?: unknown) => {
    setRead(previous => previous && previous.revision > file.revision ? previous
      : { revision:file.revision, state:error ? 'failed' : 'ready', error });
    if (!error) setShownFile(previous => previous && previous.revision >= file.revision ? previous : file);
  }, []);
  const displayed = file || plugins;
  const failed = envError || (page !== 'git' && current?.state === 'failed' && current.error);
  const inPlace = Boolean(file && shownFile && keyOf(file) === keyOf(shownFile));
  const snapshots = !file ? [] : inPlace ? [file] : [shownFile, file === shownFile ? undefined : file].filter((value): value is FileRead => Boolean(value));
  return <>
    {Boolean(failed) ? <PageError error={failed} /> : ready && (
      page === 'new' ? <div className="new-page">
        <NewPage revision={revision} finish={finish} />
      </div> : page === 'git' ? <Suspense fallback={<DelayedWait label={String(t('ui:git.loading'))}><Skeleton kind="git" /></DelayedWait>}>
        <GitPage revision={revision} finish={finish} reread={reread} createRoot={createRoot} views={gitViews} />
      </Suspense>
        : file ? snapshots.map(snapshot =>
          <FileSnapshot key={keyOf(snapshot)} file={snapshot} languageRevision={languageRevision}
            hidden={!inPlace && Boolean(shownFile && shownFile !== snapshot)} source={source} onSource={changeSource}
            onPart={changePart} finish={finishFile} />)
          : plugins ? <PluginList entries={plugins} /> : null
    )}
    {state === 'loading' && !displayed && page !== 'new' && page !== 'git' &&
      <DelayedWait label={String(t('ui:git.loading'))}><Skeleton kind={skeletonKind(page, query.get('path') ?? '')} /></DelayedWait>}
    {pending && <div className="page-changed">
      <span>{text('updated.body')}</span><Button onClick={reread}>{text('updated.show')}</Button>
    </div>}
  </>;
}

export function mount(container: HTMLElement, createRoot: CreateRoot, gitViews?: GitPanelViews) {
  installPageDownloads();
  const root = createRoot(container);
  root.render(<ReadOnlyPage container={container} createRoot={createRoot} gitViews={gitViews} />);
  return () => root.unmount();
}
