import { useEffect, useState, type MouseEvent } from 'react';
import { Button } from '../../components/Button';
import { SettingRow, type SettingSource } from '../../patterns/SettingRow';
import { useSettingChanges } from '../../patterns/SettingSave';
import { useSettingScope } from '../settings-scope';
import type { Translate } from '../types';

type Vocab = { models?: Record<string, VocabItem>; modes?: Record<string, VocabItem> };
type VocabItem = { label?: string; resolvesTo?: string; note?: string };
type MenuItem = { label: string; hint?: string; checked?: boolean; onClick: () => void };
type Agent = { id: string; label: string };
type Layer = 'folder' | 'host' | 'account' | 'default';
type Read = { value: unknown; source: Layer };

export interface ChatDefaultsSource {
  agents: () => readonly Agent[];
  loadVocab: (agent: string) => Promise<Vocab | null | undefined>;
  loadEfforts: (selection: { backend: string; model: string }) => Promise<Record<string, { label?: string }> | null | undefined>;
  showMenu: (x: number, y: number, items: MenuItem[], title: string) => unknown;
  /** 設定が変わった出来事（prefs・settingsChanged）で読み直す */
  subscribe?: (listener: (event: { type?: string }) => void) => () => void;
  /** そのエージェントの接続先の管理（既定の接続先はそこで選ぶ） */
  openConns: (agent: string) => void;
}

const KEYS = ['backend', 'model', 'effort', 'mode', 'account'] as const;
type Key = typeof KEYS[number];

const text = (value: unknown) => typeof value === 'string' ? value : '';

function Chevron() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M10 7l5 5-5 5" />
  </svg>;
}

/**
 * 設定 › エージェント › チャットの既定値。選んだ範囲（帯）の層だけを読み書きする。
 * 上の範囲の値は薄く出し、この範囲で変えた値だけに ↺ を付ける（↺ はこの範囲のその項目だけを外す）
 */
export function ChatDefaultsSettings({ source, t }: { source: ChatDefaultsSource; t: Translate }) {
  const scope = useSettingScope();
  const [saved, setRows] = useState<Partial<Record<Key, Read>>>({});
  const rows = { ...saved };
  const changes = useSettingChanges();
  for (const job of changes.jobs) {
    if (scope && scope.scope !== 'workspace' && job.row && job.value !== undefined) {
      rows[job.row as Key] = { value: job.value, source: scope.scope };
    }
  }
  const [vocab, setVocab] = useState<Vocab>({});
  const [efforts, setEfforts] = useState<Record<string, { label?: string }>>({});
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const folderMissing = scope?.scope === 'folder' && !scope.folder;
  const agents = source.agents();
  // 未設定のとき、新しい会話は有効なエージェントの先頭で始まる。その先頭を、今効いている値として見せる
  const agentId = text(rows.backend?.value) || agents[0]?.id || '';
  const modelId = text(rows.model?.value);

  useEffect(() => source.subscribe?.(event => {
    if (event?.type === 'prefs' || event?.type === 'settingsChanged') setRevision(value => value + 1);
  }), [source]);

  useEffect(() => {
    if (!scope || folderMissing) { setRows({}); return; }
    let alive = true;
    Promise.all(KEYS.map(key => scope.get(key).then(
      (result): [Key, Read | undefined] => [key, result ? { value: result.value, source: result.source } : undefined],
      (): [Key, Read | undefined] => [key, undefined]))).then(list => {
      if (alive) setRows(Object.fromEntries(list.filter(([, read]) => read)));
    });
    return () => { alive = false; };
  }, [scope, folderMissing, revision, changes.revision]);

  useEffect(() => {
    if (!agentId) { setVocab({}); return; }
    let alive = true;
    source.loadVocab(agentId).then(next => { if (alive) setVocab(next ?? {}); }, () => { if (alive) setVocab({}); });
    return () => { alive = false; };
  }, [source, agentId, changes.revision]);

  useEffect(() => {
    if (!agentId) { setEfforts({}); return; }
    let alive = true;
    source.loadEfforts({ backend: agentId, model: modelId }).then(next => { if (alive) setEfforts(next ?? {}); }, () => { if (alive) setEfforts({}); });
    return () => { alive = false; };
  }, [source, agentId, modelId, changes.revision]);

  if (!scope) return null;
  if (folderMissing) return <p className="mp-note chat-defaults-note">{t('settings.chatDefaults.pickFolder')}</p>;

  const scopeName = (layer: string) => t(`pattern.scope.${layer}`);
  const sourceOf = (key: Key): SettingSource => {
    const read = rows[key];
    if (!read || read.source === 'default') return { kind: 'default' };
    return read.source === scope.scope
      ? { kind: 'local', scopeName: scopeName(read.source) }
      : { kind: 'inherited', scopeName: scopeName(read.source) };
  };
  const resetOf = (key: Key, backend?: string) => rows[key]?.source === scope.scope
    ? { onReset: () => void run(() => scope.reset(key, backend ? { backend } : {})),
      targetScope: scope.scope === 'host' ? scopeName('account') : scope.scope === 'folder' ? scopeName('host') : undefined }
    : undefined;
  async function run(change: () => Promise<unknown>) {
    setError('');
    try { await change(); setRevision(value => value + 1); } catch (failure) {
      if ((failure as { settingFailed?: boolean }).settingFailed) return;
      setError(String((failure as Error)?.message ?? failure));
    }
  }
  const write = (key: Key, value: string, backend?: string) => run(() => scope.set(key, value, backend ? { backend } : {}));
  const open = (event: MouseEvent<HTMLElement>, title: string, items: MenuItem[]) => {
    const box = event.currentTarget.getBoundingClientRect();
    source.showMenu(box.left, box.bottom + 4, items, title);
  };
  const picker = (label: string, value: string, items: () => MenuItem[]) =>
    <Button className="chat-defaults-pick" aria-haspopup="menu" aria-label={`${label}: ${value}`}
      onClick={event => open(event, label, items())}>
      <span className="chat-defaults-value">{value}</span><Chevron />
    </Button>;

  const agentLabel = agents.find(agent => agent.id === agentId)?.label ?? agentId;
  const itemLabel = (items: Record<string, VocabItem> | undefined, id: string) => {
    const item = items?.[id];
    return id === '' ? t('settings.chatDefaults.useDefault') : item?.label ?? id;
  };
  const effortIds = Object.keys(efforts);
  const effort = text(rows.effort?.value);

  return <div className="chat-defaults" data-scope={scope.scope}>
    <h4 className="chat-defaults-sub">{t('settings.chatDefaults.agentAndModel')}</h4>
    <SettingRow item="backend" label={t('settings.chatDefaults.agent')} source={sourceOf('backend')} reset={resetOf('backend')}>
      {picker(t('settings.chatDefaults.agent'), agentLabel, () => agents.map(agent => ({
        label: agent.label, checked: agent.id === agentId, onClick: () => void write('backend', agent.id),
      })))}
    </SettingRow>
    <SettingRow item="account" label={t('settings.chatDefaults.connection')} source={sourceOf('account')} reset={resetOf('account', agentId)}>
      <Button className="chat-defaults-pick" onClick={() => agentId && source.openConns(agentId)}>
        <span className="chat-defaults-value">{text(rows.account?.value) || t('settings.chatDefaults.connectionDefault')}</span><Chevron />
      </Button>
    </SettingRow>
    <SettingRow item="model" label={t('settings.chatDefaults.model')} source={sourceOf('model')} reset={resetOf('model', agentId)}>
      {picker(t('settings.chatDefaults.model'), itemLabel(vocab.models, modelId), () =>
        Object.entries(vocab.models ?? {}).map(([id, item]) => ({
          label: itemLabel(vocab.models, id), hint: id === '' ? item.resolvesTo : undefined,
          checked: id === modelId, onClick: () => void write('model', id, agentId),
        })))}
    </SettingRow>
    {effortIds.length > 1 && <SettingRow item="effort" label={t('settings.chatDefaults.effort')} source={sourceOf('effort')} reset={resetOf('effort', agentId)}>
      {picker(t('settings.chatDefaults.effort'), itemLabel(efforts, effort), () => effortIds.map(id => ({
        label: itemLabel(efforts, id), checked: id === effort, onClick: () => void write('effort', id, agentId),
      })))}
    </SettingRow>}
    <SettingRow item="mode" label={t('settings.chatDefaults.mode')} source={sourceOf('mode')} reset={resetOf('mode', agentId)}>
      {picker(t('settings.chatDefaults.mode'), itemLabel(vocab.modes, text(rows.mode?.value)), () =>
        Object.entries(vocab.modes ?? {}).map(([id, item]) => ({
          label: itemLabel(vocab.modes, id), hint: item.note, checked: id === text(rows.mode?.value),
          onClick: () => void write('mode', id, agentId),
        })))}
    </SettingRow>
    <p className="mp-note chat-defaults-note" role="status" aria-live="polite">
      {error ? t('settings.chatDefaults.saveFailed', { error }) : ''}
    </p>
  </div>;
}
