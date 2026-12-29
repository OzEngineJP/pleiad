import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { t } from '../../i18n.mjs';
import { ScopeContext, useSettingScope } from '../frame/settings-scope';
import { Button } from '../components/Button';
import { RunningMark } from '../components/RunningMark';
import { WarnMark } from './WarnMark';
import type { createStoppedSettings } from '../data/stopped-settings.mjs';

type Connection = ReturnType<typeof createStoppedSettings>;
type Job = {
  key: string; section: string; scope?: string; folder?: string; backend?: string; separate?: boolean; toggle?: () => void;
  row?: string; label?: string; value?: unknown; endpoint?: string; error?: string; retry: () => void;
  /** 読み直すために起こす待ち（「取り直す」） */
  refresh?: boolean;
};
/** 読めなかったもの。item は、その理由を自分で出す行（無ければ本文の下に出す） */
type Read = { scope?: string; folder?: string; message?: string; missing?: boolean; at?: number; unknown?: boolean; item?: string };
type State = { jobs: Job[]; stopped: boolean; revision: number; reads: Map<string, Read> };
const empty: State = { jobs: [], reads: new Map(), stopped: false, revision: 0 };
const idle = () => empty;
const noop = () => () => {};
const Context = createContext<{ jobs: Job[]; stopped: boolean; revision: number; read?: Read; refresh?: () => Promise<void> }>({ jobs: [], stopped: false, revision: 0 });

export const useSettingChanges = () => useContext(Context);

/** 保存を待つ変更（回る印）と、保存できなかった変更（理由と「もう一度」） */
export function SaveResult({ job }: { job?: Job }) {
  if (!job) return null;
  return job.error ? <small className="setting-row-desc setting-row-strong" role="alert">
    <WarnMark />{job.refresh ? job.error : t('stopped.saveFailed', { reason: job.error })}{' '}
    <Button className="btn" onClick={job.retry}>{t('stopped.retry')}</Button>
  </small> : <RunningMark title={t('pending.loading')} />;
}

/** 行を持たない変更の待ち。待ちの文は出さず、回る印の名前（読み上げ・ツールチップ）だけで伝える */
function SaveWait({ refresh }: { refresh?: boolean }) {
  const name = t(refresh ? 'pending.reloading' : 'pending.saving');
  return <div className="setting-row-actions" role="status" aria-label={name}><RunningMark title={name} /></div>;
}

/** 行の失敗。saveKey の下にぶら下がるもの（saveKey/エージェント）も含めて、名前の下に並べる */
export function SaveErrors({ saveKey }: { saveKey?: string | readonly string[] }) {
  const { jobs } = useSettingChanges();
  const keys = typeof saveKey === 'string' ? [saveKey] : saveKey ?? [];
  return <>{jobs.filter(job => job.error && !job.separate && keys.some(key => job.row === key || job.row?.startsWith(key + '/')))
    .map(job => <SaveResult key={job.key} job={job} />)}</>;
}

/**
 * 設定の本文のうち、保存の口が同じひとまとまり（id は web/ui/data の requestFor に渡す名前）を包む。
 * クラウドが止まっているとき、読めなかった理由と「取り直す」・行を持たない変更（追加したものなど）を下に出し、
 * 範囲を持つページの読み書き（useSettingScope）もこの id の口へ通す。connection が無い画面では何もしない
 */
export function SettingSaves({ connection, id, children }: {
  connection?: Connection | null; id: string; children: ReactNode;
}) {
  const state = useSyncExternalStore<State>(connection?.subscribe ?? noop, connection?.getSnapshot ?? idle);
  const page = useSettingScope();
  const scope = useMemo(() => page?.forSection?.(id) ?? page, [page, id]);
  if (!connection) return children;
  // 範囲もフォルダーも持たない行の変更は、共通の範囲のもの。フォルダーの範囲の同じ行には出さない（押し直すと共通の側が変わってしまう）
  const jobs = state.jobs.filter(job => job.section === id && (!scope || ((!job.scope || job.scope === scope.scope)
    && (job.folder ? job.folder === scope.folder : !job.row || job.scope || scope.scope !== 'folder'))));
  const saved = state.reads.get(id);
  const read = scope && ((saved?.scope && saved.scope !== scope.scope) || (saved?.folder && saved.folder !== scope.folder))
    ? undefined : saved;
  const refresh = () => connection.refresh(id) as Promise<void>;
  const refreshing = jobs.find(job => job.key === 'read/' + id);
  return <Context.Provider value={{ jobs, stopped: state.stopped, revision: state.revision, read, refresh }}>
    {!read?.missing && <ScopeContext.Provider value={scope}>{children}</ScopeContext.Provider>}
    {(read?.missing || (read?.unknown && !read.item)) && <div className="setting-row">
      <div className="setting-row-info nf-info"><small className="setting-row-desc">{read.message ?? t('stopped.background')}</small></div>
      <div className="setting-row-actions">{!refreshing && <Button className="btn" onClick={() => void refresh().catch(noop)}>{t('stopped.fetch')}</Button>}</div>
    </div>}
    {jobs.filter(job => !job.row || job.separate).map(job => <div className="setting-row" key={job.key}>
      {(job.label || job.error) && <div className="setting-row-info nf-info">
        {job.label && <span className="setting-row-label nf-label">{job.label}</span>}
        {job.error && <SaveResult job={job} />}
      </div>}
      {!job.error && <SaveWait refresh={job.refresh} />}
    </div>)}
  </Context.Provider>;
}
