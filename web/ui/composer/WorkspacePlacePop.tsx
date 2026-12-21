import { desktopBridge } from '../../shell-bridge.mjs';
import { flushSync } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { RunningMark } from '../components/RunningMark';
import { HostPickerList } from '../patterns/HostPickerList';
import { t } from '../../i18n.mjs';
import { relTime } from '../../dom.mjs';
import { isComposingKey } from '../../keyboard.mjs';
import { parentOf, baseName } from '../../path-names.mjs';
import { ownHostIdOrNull } from '../../host-ref.mjs';

// 入力欄の「作業場所」のポップ（#cwdPop・スレッド・作業の欄の同じ面）。上にホスト（HostPickerList）、下にフォルダー。
//   target.place があるときだけホストの 1 行を出す（Chats の入力欄）。無い欄（作業の欄など）はフォルダーだけ。
//   place: { hosts, mainHostId, childHostIds, mainFixed?, mainLocked?, childDisabled?, explanation?, summaryNote?, folderUnavailable?, hostKind?, wslWait?, homeDir? }
//   on: { cwd(path), mainHost(id), childHost(id, allowed), wakeMain(), worktreeSplit(), worktreeBack() }

type Loose = Record<string, any>;
type PlaceState = {
  target: Loose;
  on: Loose;
  hide: (focus?: boolean) => void;
  listFolders: (dir: string) => Promise<Loose>;
  pop: HTMLElement;
  /** ホストの一覧を開いているか（開いている間は面の全部が一覧になる） */
  pickerOpen: boolean;
  /** 打ったパスを確かめている番号。新しく確かめ始める・面を閉じると進み、前の結果は捨てる */
  seq: number;
  /** 面を開くたびに進める。中の状態（確かめの途中・辿っているフォルダー）を持ち越さない */
  epoch: number;
};

const FOLDER = 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z';
const FOLDER_ADD = 'M12 11v5M9.5 13.5h5';
/** 確かめが長引いたときだけ、欄の右端に弧と「確認しています…」を出す（短いあいだはちらつかせない） */
const CHECKING_DELAY_MS = 150;
/** 無いパスのとき、あるところまで上へたどる段数の上限 */
const MAX_WALK_UP = 12;

function Glyph({ paths, className = 'i' }: { paths: string[]; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true">{paths.map((d, index) => <path key={index} d={d} />)}</svg>;
}

function BranchGlyph() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
    {[[6.75, 5.4], [6.75, 18.6], [17.25, 8.1]].map(([cx, cy]) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={2.4} />)}
    <path d="M6.75 7.8v8.4M17.25 10.5c0 3.3-2.4 4.35-5.4 4.8-2.85.45-5.1 1.05-5.1 2.1" />
  </svg>;
}

function Option({ on, main, sub, right, title, onPick, optionRef }: {
  on?: boolean; main: string; sub?: string; right?: string; title?: string; onPick: () => void; optionRef?: (node: HTMLButtonElement | null) => void;
}) {
  return <Button ref={optionRef} className="copt cmono" role="option" aria-selected={on ? 'true' : 'false'} title={title} onClick={onPick}>
    <span className="tick">{on ? '✓' : ''}</span>
    <span className="cbody"><span className="main">{main}</span>{sub && <span className="sub">{sub}</span>}</span>
    {right && <span className="r">{right}</span>}
  </Button>;
}

/** ブラウザー版の「フォルダーを選ぶ…」。サーバーが返す一覧を面の中で辿る */
function FolderBrowser({ start, listFolders, onChoose, onError }: {
  start: string; listFolders: PlaceState['listFolders']; onChoose: (path: string) => void; onError: (text: string) => void;
}) {
  const [req, setReq] = useState(start);
  const [data, setData] = useState<Loose | null>(null);
  const [busy, setBusy] = useState(true);
  const seq = useRef(0);
  const keepError = useRef(false);
  const lastData = useRef<Loose | null>(null);
  const firstOption = useRef<HTMLButtonElement | null>(null);
  const chooseButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const mine = ++seq.current;
    setBusy(true);
    listFolders(req).then((found) => {
      if (mine !== seq.current) return;
      lastData.current = found;
      if (!keepError.current) onError('');
      keepError.current = false;
      setData(found);
      setBusy(false);
    }, (error: Error) => {
      if (mine !== seq.current) return;
      onError(error.message);
      setBusy(false);
      // 開けなかったら、開けていたところに留まる（最初から開けなければホーム）
      if (!lastData.current && req) { keepError.current = true; setReq(''); }
    });
  }, [req]);

  // 開いたら最初の行（無ければ「このフォルダーにする」）へ焦点
  useEffect(() => { if (data) (firstOption.current ?? chooseButton.current)?.focus(); }, [data]);

  if (!data) return <div className="cbrowse" aria-busy={busy ? 'true' : undefined} />;
  const join = (name: string) => data.path.replace(/[\\/]+$/, '') + (data.path.includes('\\') ? '\\' : '/') + name;
  const rows: { key: string; main: string; sub?: string; title?: string; go: () => void }[] = [];
  if (data.parent) rows.push({ key: '..', main: '..', sub: t('composer.cwd.up'), go: () => setReq(data.parent) });
  for (const root of (data.roots ?? []) as string[]) if (root !== data.path) rows.push({ key: `root:${root}`, main: root, sub: t('composer.cwd.drive'), go: () => setReq(root) });
  for (const name of data.dirs as string[]) rows.push({ key: `dir:${name}`, main: name, title: join(name), go: () => setReq(join(name)) });
  const label = t('composer.cwd.foldersIn', { path: data.path });
  return <div className="cbrowse" aria-busy={busy ? 'true' : undefined}>
    <div className="crumb" title={data.path}>{data.path}</div>
    {rows.length
      ? <div className="clistbox" role="listbox" aria-label={label}>
        {rows.map((row, index) => <Option key={row.key} main={row.main} sub={row.sub} title={row.title} onPick={row.go} optionRef={index === 0 ? (node) => { firstOption.current = node; } : undefined} />)}
      </div>
      : <p className="cnote">{t('composer.cwd.noFolders')}</p>}
    {data.truncated && <p className="cnote">{t('composer.cwd.truncated')}</p>}
    <div className="go"><Button ref={chooseButton} className="btn btn-primary" onClick={() => onChoose(data.path)}>{t('composer.cwd.useThis')}</Button></div>
  </div>;
}

type Check = { kind: 'checking' } | { kind: 'fail'; text: string; nearest: string | null } | null;

/**
 * メインの WSL のディストロが動いていない間のフォルダーの欄（web/workspace-place.mjs の wslWait）。
 * 起動中・初回の準備中は回る印、失敗は理由とやり直し、止まっていれば起動のボタン。動き出せばフォルダーの欄に替わる
 */
function WslWait({ wait, onStart }: { wait: { kind: string; host: string }; onStart: () => void }) {
  const host = wait.host;
  if (wait.kind === 'starting' || wait.kind === 'copying') {
    return <p className="cnote cwait" role="status"><RunningMark />
      <span>{wait.kind === 'copying' ? t('app.hostNotice.wslCopying.title', { host }) : t('app.hostNotice.wslStarting.title', { host })}</span></p>;
  }
  if (wait.kind === 'noNode' || wait.kind === 'failed') {
    const key = wait.kind === 'noNode' ? 'wslNoNode' : 'wslStartFailed';
    return <div role="alert">
      <p className="cmsg fail">{`✕ ${wait.kind === 'noNode' ? t('app.hostNotice.wslNoNode.title', { host }) : t('app.hostNotice.wslStartFailed.title', { host })}`}</p>
      <p className="cmsg hint">{wait.kind === 'noNode' ? t('app.hostNotice.wslNoNode.body') : t('app.hostNotice.wslStartFailed.body')}</p>
      <div className="cwait-go"><Button className={key === 'wslNoNode' ? 'btn' : 'btn btn-primary'} onClick={onStart}>
        {wait.kind === 'noNode' ? t('app.hostNotice.wslNoNode.action') : t('app.hostNotice.wslStartFailed.action')}</Button></div>
    </div>;
  }
  return <div>
    <p className="cnote">{t('composer.place.wslStoppedNote', { host })}</p>
    <div className="cwait-go"><Button className="btn btn-primary" onClick={onStart}>{t('composer.place.wslStart')}</Button></div>
  </div>;
}

function FolderSection({ state }: { state: PlaceState }) {
  const d = state.target;
  const cwd: string = d.cwd ?? '';
  const inputRef = useRef<HTMLInputElement>(null);
  const [check, setCheck] = useState<Check>(null);
  const [invalid, setInvalid] = useState(false);
  const [running, setRunning] = useState(false);
  const [browseFrom, setBrowseFrom] = useState<{ dir: string; n: number } | null>(null);
  const [error, setError] = useState('');

  const commit = (raw: string) => {
    const value = String(raw ?? '').trim();
    if (!value) return;
    state.hide();
    if (value !== cwd) state.on.cwd?.(value);
  };

  /** 打ったパス・最近の行は、決める前にフォルダーがあるか確かめる。無ければ面を開いたまま、理由とあるところまでのパスを出す */
  async function verify(raw: string) {
    const value = String(raw ?? '').trim();
    if (!value) return;
    if (value === cwd) { state.hide(); return; }
    const mine = ++state.seq;
    setCheck(null);
    const timer = setTimeout(() => {
      if (mine !== state.seq) return;
      setRunning(true);
      setCheck({ kind: 'checking' });
    }, CHECKING_DELAY_MS);
    const settle = () => { clearTimeout(timer); setRunning(false); };
    let found: Loose | null = null;
    try { found = await state.listFolders(value); }
    catch (failure: any) {
      if (mine !== state.seq) return;
      // あるところまで上へたどる（ENOENT のときだけ。権限などはそのフォルダーの理由を出す）
      let nearest: string | null = null;
      if (failure.code === 'ENOENT') {
        for (let dir = parentOf(value), n = 0; dir && n < MAX_WALK_UP; dir = parentOf(dir), n++) {
          const reached = await state.listFolders(dir).catch(() => null);
          if (mine !== state.seq) return;
          if (reached) { nearest = reached.path; break; }
        }
      }
      settle();
      setCheck({ kind: 'fail', text: failure.code === 'ENOENT' ? t('composer.cwd.notFound') : failure.message, nearest });
      setInvalid(true);
      if (state.pop.contains(document.activeElement) || document.activeElement?.tagName === 'BODY') inputRef.current?.focus();
      return;
    }
    if (mine !== state.seq) return;
    settle();
    setCheck(null);
    setInvalid(false);
    commit(found?.path || value);
  }

  const desktop = desktopBridge(window);
  const ownHost = d.place?.localHostId ?? ownHostIdOrNull();
  const mainIsLocal = !d.place || (ownHost != null && d.place.mainHostId === ownHost);

  const chooseFolder = async () => {
    setError('');
    // デスクトップ版でメインが手元のときだけ OS のダイアログ（選んだ値も verify で確かめてから保存する）。
    // 別のホストやブラウザー版は、メインのホストの一覧を辿る FolderBrowser を開く
    if (mainIsLocal && desktop?.chooseFolder) {
      const picked = await desktop.chooseFolder().catch(() => null);
      const chosen = typeof picked === 'string' ? picked : picked?.path ?? picked?.[0];
      if (chosen) {
        if (inputRef.current) inputRef.current.value = chosen;
        void verify(chosen);
      }
      return;
    }
    setBrowseFrom({ dir: cwd, n: (browseFrom?.n ?? 0) + 1 });
  };

  // WSL のディストロでフォルダーが未指定・ホームのままなら、その中のフォルダーを並べておく（起動を待った先ですぐ選べるように）
  const wslHome = d.place?.hostKind === 'wsl' && !d.place?.wslWait && !d.place?.folderUnavailable && (!cwd || cwd === d.place?.homeDir);
  useEffect(() => {
    if (wslHome) setBrowseFrom(previous => previous ?? { dir: cwd, n: 1 });
  }, [wslHome]);

  const current = d.worktree?.current;
  const busyNote = d.worktreeBusy ? t('worktree.busyNote', { who: d.worktreeBusy.who }) : null;
  const recents = (d.recent ?? []) as { value: string; time?: number }[];
  const recentLabel = t('composer.cwd.recent');

  if (d.place?.wslWait) return <WslWait wait={d.place.wslWait} onStart={() => state.on.wakeMain?.()} />;
  if (d.place?.folderUnavailable) return <p className="cnote">{t('composer.place.folderUnavailable')}</p>;

  if (Array.isArray(d.allowedFolders)) {
    const allowed = d.allowedFolders as { path: string; accessLabel?: string }[];
    const title = t('channels:bot.folders.title');
    if (d.unlimitedFolders) return <>
      <div className="chead">{title}</div>
      <div className="clistbox" role="listbox" aria-label={title}>
        <Option on main={t('channels:bot.folders.all')} onPick={() => undefined} />
      </div>
      {allowed.length > 0 && <div className="clistbox folders-off" role="listbox" aria-disabled="true" style={{ opacity: .45, pointerEvents: 'none' }}>
        {allowed.map(folder => <Option key={folder.path} main={baseName(folder.path)} sub={folder.path}
          right={folder.accessLabel ?? ''} title={folder.path} onPick={() => undefined} />)}
      </div>}
    </>;
    return <>
      <div className="chead">{title}</div>
      {allowed.length
        ? <div className="clistbox" role="listbox" aria-label={title}>
          {allowed.map(folder => <Option key={folder.path} on={folder.path === cwd} main={baseName(folder.path)} sub={folder.path}
            right={folder.accessLabel ?? ''} title={folder.path} onPick={() => commit(folder.path)} />)}
        </div>
        : <p className="cnote">{t('channels:bot.folders.none')}</p>}
    </>;
  }

  return <>
    {current && <div className="wt-splitbar">
      <BranchGlyph /><b>{t('worktree.label')}</b>
      <span className="wt-orig">· {t('worktree.from', { path: '⁣p⁣' }).split('⁣').filter(Boolean).map((piece: string, index: number) => piece === 'p' ? <code key={index}>{current.origin}</code> : piece)}</span>
      <Button className="btn btn-quiet" onClick={() => { state.hide(); state.on.worktreeBack?.(); }}>{t('worktree.back')}</Button>
    </div>}
    <div className="cpath-wrap">
      <Input ref={inputRef} key={`${d.place?.mainHostId ?? ''}|${cwd}`} className="cpath" defaultValue={cwd} placeholder={t('composer.cwd.placeholder')} aria-label={t('composer.cwd.inputLabel')}
        aria-invalid={invalid ? 'true' : undefined} autoComplete="off" spellCheck={false}
        onKeyDown={event => { if (isComposingKey(event) || event.key !== 'Enter') return; event.preventDefault(); void verify(event.currentTarget.value); }}
        onInput={() => { state.seq++; setInvalid(false); setCheck(null); setRunning(false); }} />
      {running && <RunningMark title={t('composer.cwd.checking')} />}
    </div>
    <div className="cmsgs" role="status">
      {check?.kind === 'checking' && <p className="cmsg checking visually-hidden">{t('composer.cwd.checking')}</p>}
      {check?.kind === 'fail' && <>
        <p className="cmsg fail">{`✕ ${check.text}`}</p>
        {check.nearest && <p className="cmsg hint"><code>{check.nearest}</code>{` ${t('composer.cwd.exists')}`}
          <Button className="btn link" onClick={() => setBrowseFrom({ dir: check.nearest as string, n: (browseFrom?.n ?? 0) + 1 })}>{t('composer.cwd.chooseFrom')}</Button></p>}
      </>}
    </div>
    {mainIsLocal && <>
      <div className="chead">{recentLabel}</div>
      {recents.length
        ? <div className="clistbox" role="listbox" aria-label={recentLabel}>
          {recents.map(recent => <Option key={recent.value} on={recent.value === cwd} main={baseName(recent.value)} sub={recent.value} right={recent.time ? relTime(recent.time) : ''} title={recent.value}
            onPick={() => { if (inputRef.current) inputRef.current.value = recent.value; void verify(recent.value); }} />)}
        </div>
        : <p className="cnote">{t('composer.cwd.noRecent')}</p>}
    </>}
    <Button className="caction" onClick={() => { void chooseFolder(); }}><Glyph paths={[FOLDER, FOLDER_ADD]} /><span>{t('composer.cwd.choose')}</span></Button>
    {busyNote && <p className="wt-busy-note">{busyNote}</p>}
    {d.worktree?.canSplit && <Button className="caction wt-start" onClick={() => { state.hide(); state.on.worktreeSplit?.(); }}><BranchGlyph /><span>{t('worktree.start')}</span></Button>}
    {browseFrom && <FolderBrowser key={browseFrom.n} start={browseFrom.dir} listFolders={state.listFolders} onChoose={commit} onError={setError} />}
    <p className="cerr" role="alert">{error}</p>
  </>;
}

function PlacePop({ state, render }: { state: PlaceState; render: () => void }) {
  const place = state.target.place as Loose | undefined;
  if (!place) return <FolderSection key={state.epoch} state={state} />;
  const host = <HostPickerList key="hosts" hosts={place.hosts} mainHostId={place.mainHostId} childHostIds={place.childHostIds}
    mainFixed={place.mainFixed} mainLocked={place.mainLocked} childDisabled={place.childDisabled} explanation={place.explanation ?? (place.mainLocked ? t('composer.place.mainLocked') : place.mainFixed ? t('composer.place.mainFixed') : undefined)} summaryNote={place.summaryNote}
    open={state.pickerOpen} onOpenChange={open => { state.pickerOpen = open; render(); }}
    onSelectMain={id => {
      state.on.mainHost?.(id);
      // WSL のディストロを選んだら一覧を閉じ、フォルダーの欄（起動の待ち → ホームのフォルダー）へ戻す。次にすることはフォルダーを決めること
      if ((place.hosts as Loose[]).find(item => item.id === id)?.kind === 'wsl') { state.pickerOpen = false; render(); }
    }} onToggleChildHost={(id, allowed) => state.on.childHost?.(id, allowed)}
    onConnect={state.on.connectHost ? id => { state.hide(); state.on.connectHost(id); } : undefined} />;
  // 一覧を開いている間は、面の全部が一覧（戻る・Esc で 1 行に戻る）
  if (state.pickerOpen) return host;
  return <>
    {host}
    <FolderSection key={state.epoch} state={state} />
  </>;
}

/**
 * 入力欄の作業場所のポップ（#cwdPop・スレッドの欄・作業の欄）を React で描く。
 * チップ自身（字・アイコン・ブランチ・title）は web/composer-controls.mjs の paint が持つ（行を 1 行に収める fitComposerRow がその形を測る）。
 * initial: { target, on, hide, listFolders }。target は get() の値。target.place があればホストの 1 行が付く
 */
export function mountWorkspacePlace(createRoot: typeof import('react-dom/client').createRoot, pop: HTMLElement, initial: Loose) {
  const root = createRoot(pop);
  const state: PlaceState = {
    target: initial.target ?? {}, on: initial.on ?? {}, hide: initial.hide ?? (() => {}), listFolders: initial.listFolders ?? (() => Promise.reject(new Error('listFolders is required'))),
    pop, pickerOpen: false, seq: 0, epoch: 0,
  };
  const render = () => flushSync(() => root.render(<PlacePop state={state} render={render} />));
  render();
  return {
    paint(target: Loose) { state.target = target; if (!pop.hidden) render(); },
    render,
    /** 面を開くたびに、ホストの一覧を閉じ、フォルダーの欄の中の状態を新しくする */
    // ホストが未選択（組織につないだ使えるホストが無い）ときは、ホストの一覧を直接開く
    reset() { state.pickerOpen = Boolean(state.target.place?.unset); state.epoch++; },
    /** 閉じたとき。確かめている途中のパスは取り消す（Esc・面の外で閉じたのに、後から確かめが通って変わらないように） */
    cancel() { state.seq++; },
    dispose() { root.unmount(); },
  };
}
