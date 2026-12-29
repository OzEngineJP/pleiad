import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from '../../components/Button';
import { Glyph } from '../../components/Glyph';
import { Switch } from '../../components/Switch';
import { ConfirmDialog } from '../../patterns/ConfirmDialog';
import { SettingRow } from '../../patterns/SettingRow';
import { SettingSection } from '../../patterns/SettingSection';
import { folderIcon } from '../../../icons.mjs';
import type { createSharingSettings } from '../../../sharing-settings-source.mjs';
import { PlusIcon } from '../icons';
import type { Translate } from '../types';
import './remote-settings.css';

export type SharingSettingsSource = ReturnType<typeof createSharingSettings>;
type Workspace = { id: string; name: string; folders: string[]; secrets: string[] };
type SecretRow = { id: string; label?: string; env?: { name: string } | null };
type Adding = { tenantId: string; path: string };

const secretName = (row: SecretRow) => row.label || row.env?.name || row.id;

/**
 * 設定 › ホストと端末 › 共有。PC で、メンバーにこの PC を使ってもらう同意（メンバーを入れるかの唯一の関所）と、
 * 組織ワークスペースごとに使ってよい作業フォルダー・秘密情報を選ぶ（core/remote/shared-host-policy.mjs）。
 * 部品は設定の共通部品（SettingRow・SettingSection・Switch・ConfirmDialog）だけで、新しい見た目は作らない
 */
export function SharingSettings({ source, t }: { source: SharingSettingsSource; t: Translate }) {
  const { view, error: loadError } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [secrets, setSecrets] = useState<SecretRow[]>();
  const [confirming, setConfirming] = useState(false);
  const [adding, setAdding] = useState<Adding | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { void source.refresh(); }, [source]);
  useEffect(() => {
    let alive = true;
    source.listSecrets().then(list => {
      if (alive) setSecrets(Array.isArray(list?.rows) ? list.rows as SecretRow[] : []);
    }, () => { if (alive) setSecrets([]); });
    return () => { alive = false; };
  }, [source]);

  async function run(change: () => Promise<unknown>) {
    setError('');
    setBusy(true);
    try { await change(); return true; } catch (failure) {
      setError(t('settings.sharing.saveFailed', { error: String((failure as Error)?.message ?? failure) }));
      return false;
    } finally { setBusy(false); }
  }
  const saveWorkspace = (workspace: Workspace, patch: Partial<Pick<Workspace, 'folders' | 'secrets'>>) =>
    run(() => source.setWorkspace(workspace.id, { folders: patch.folders ?? workspace.folders, secrets: patch.secrets ?? workspace.secrets }));

  async function addFolder(workspace: Workspace) {
    if (source.chooseFolder) {
      const picked = await source.chooseFolder();
      if (picked) await saveWorkspace(workspace, { folders: [...workspace.folders, picked] });
      return;
    }
    setAdding({ tenantId: workspace.id, path: '' });
  }

  if (!view) return loadError ? <p className="mp-note rm-strong" role="status" aria-live="polite">{loadError}</p> : null;
  const consented = view.consented;
  const addingTo = adding ? view.workspaces.find(w => w.id === adding.tenantId) : undefined;
  const recent = (source.recentFolders() ?? []).filter(folder => !addingTo?.folders.includes(folder)).slice(0, 5);
  return <div className="setting-section sharing-settings">
    <SettingRow item="sharing" label={t('settings.sharing.consent')} description={t('settings.sharing.consentNote')}
      toggle={{ checked: consented, disabled: busy, name: t('settings.sharing.consent'),
        onChange: () => { if (consented) void run(() => source.setConsent(false)); else setConfirming(true); } }} />
    {consented && view.workspacesError && <p className="mp-note rm-strong">{t('settings.sharing.workspacesFailed')}</p>}
    {consented && !view.workspaces.length && !view.workspacesError && <p className="mp-note">{t('settings.sharing.noWorkspaces')}</p>}
    {consented && view.workspaces.map(workspace => <section className="setting-section" key={workspace.id} aria-labelledby={`sharing-${workspace.id}`}>
      <div className="setting-section-head"><h4 id={`sharing-${workspace.id}`}>{workspace.name || t('settings.sharing.unnamed')}</h4></div>
      <SettingSection sub item="sharing" title={t('settings.sharing.folders')}
        actions={<Button className="btn hs-add-small" disabled={busy} onClick={() => void addFolder(workspace)}><PlusIcon />{t('settings.sharing.addFolder')}</Button>}>
        {!workspace.folders.length && <p className="hs-empty hs-warn">{t('settings.sharing.noFolders')}</p>}
        {workspace.folders.map(folder => <SettingRow unlisted item="sharing" key={folder} icon={<Glyph markup={folderIcon} />} label={folder}>
          <Button className="btn" disabled={busy} aria-label={t('settings.sharing.removeFolderNamed', { folder })}
            onClick={() => void saveWorkspace(workspace, { folders: workspace.folders.filter(f => f !== folder) })}>
            {t('settings.sharing.removeFolder')}
          </Button>
        </SettingRow>)}
      </SettingSection>
      <SettingSection sub item="sharing" title={t('settings.sharing.secrets')}>
        {secrets && !secrets.length && <p className="hs-empty">{t('settings.sharing.noSecrets')}</p>}
        {(secrets ?? []).map(row => {
          const on = workspace.secrets.includes(row.id);
          return <SettingRow unlisted item="sharing" pressable key={row.id} label={secretName(row)}>
            <Switch checked={on} disabled={busy} aria-label={t('settings.sharing.useSecret', { name: secretName(row) })}
              onClick={() => void saveWorkspace(workspace, { secrets: on ? workspace.secrets.filter(id => id !== row.id) : [...workspace.secrets, row.id] })} />
          </SettingRow>;
        })}
      </SettingSection>
    </section>)}
    <p className="mp-note rm-strong" role="status" aria-live="polite">{error}</p>
    {confirming && <ConfirmDialog title={t('settings.sharing.confirmTitle')} message={t('settings.sharing.confirmMessage')}
      confirmLabel={t('settings.sharing.confirm')} confirmDisabled={busy} onClose={() => setConfirming(false)}
      onConfirm={() => void run(() => source.setConsent(true)).then(ok => { if (ok) setConfirming(false); })} />}
    {adding && addingTo && <ConfirmDialog title={t('settings.sharing.addFolder')} confirmLabel={t('settings.sharing.add')}
      confirmDisabled={busy} onClose={() => setAdding(null)}
      input={{ label: t('settings.sharing.folderPath'), value: adding.path, required: true, onChange: path => setAdding({ ...adding, path }) }}
      onConfirm={() => void saveWorkspace(addingTo, { folders: [...addingTo.folders, adding.path.trim()] }).then(ok => { if (ok) setAdding(null); })}>
      {recent.map(folder => <Button key={folder} className="btn" onClick={() => setAdding({ ...adding, path: folder })}><code>{folder}</code></Button>)}
    </ConfirmDialog>}
  </div>;
}
