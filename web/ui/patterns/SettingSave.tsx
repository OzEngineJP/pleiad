import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import { t } from '../../i18n.mjs';
import { useCurrentScope, useSettingScope } from '../frame/settings-scope';
import { Button } from '../components/Button';
import { RunningMark } from '../components/RunningMark';
import type { createStoppedSettings } from '../data/stopped-settings.mjs';

type Connection = ReturnType<typeof createStoppedSettings>;
type Job = { key: string; section: string; scope?: string; folder?: string; separate?: boolean; toggle?: () => void; row?: string; label?: string; value?: unknown; error?: string; retry: () => void };
type State = { jobs: Job[]; stopped: boolean; revision: number; reads: Map<string, { scope?: string; folder?: string; message?: string; missing?: boolean; at?: number; unknown?: boolean }> };
const empty: State = { jobs: [], reads: new Map(), stopped: false, revision: 0 };
const idle = () => empty;
const noop = () => () => {};
const Context = createContext<{ jobs: Job[]; stopped: boolean; revision: number; refresh?: () => Promise<void> }>({ jobs: [], stopped: false, revision: 0 });

export const useSettingChanges = () => useContext(Context);

export function SaveResult({ job }: { job?: Job }) {
  if (!job) return null;
  return job.error ? <span role="alert" className="setting-save-error">{job.error}{' '}
    <Button className="btn btn-quiet" onClick={job.retry}>{t('stopped.retry')}</Button>
  </span> : <RunningMark title={t('pending.loading')} />;
}

function KeepScopeBar() {
  useSettingScope();
  return null;
}

export function SettingSection({ connection, id, children }: {
  connection?: Connection | null; id: string; children: ReactNode;
}) {
  const state = useSyncExternalStore<State>(connection?.subscribe ?? noop, connection?.getSnapshot ?? idle);
  const scope = useCurrentScope();
  if (!connection) return children;
  const jobs = state.jobs.filter(job => job.section === id && (!scope || ((!job.scope || job.scope === scope.scope)
    && (!job.folder || job.folder === scope.folder))));
  const saved = state.reads.get(id);
  const read = scope && ((saved?.scope && saved.scope !== scope.scope) || (saved?.folder && saved.folder !== scope.folder))
    ? undefined : saved;
  const refresh = () => connection.refresh(id) as Promise<void>;
  const refreshing = jobs.find(job => job.key === 'read/' + id);
  return <Context.Provider value={{ jobs, stopped: state.stopped, revision: state.revision, refresh }}>
    {read?.missing ? <KeepScopeBar /> : children}
    {read?.at && <small className="mp-note">{t('stopped.lastRead', { time: new Date(read.at).toLocaleString() })}</small>}
    {(read?.missing || read?.unknown) && <div className="mp-note">{read.message ?? t('stopped.background')}{' '}
      {!refreshing && <Button className="btn" onClick={() => void refresh().catch(noop)}>{t('stopped.fetch')}</Button>}
    </div>}
    {jobs.filter(job => !job.row || job.separate).map(job => <div className="setting-row" key={job.key}>
      <span className="setting-row-info">{job.label}</span><SaveResult job={job} />
    </div>)}
  </Context.Provider>;
}
