import { useEffect, useState } from 'react';
import type { MenuItem } from '../../components/Menu';
import { SelectMenu } from '../../patterns/SelectMenu';
import { Button } from '../../components/Button';
import { SettingRow } from '../../patterns/SettingRow';
import { useSettingChanges } from '../../patterns/SettingSave';
import { SettingSection } from '../../patterns/SettingSection';
import { useSettingScope } from '../settings-scope';
import type { Translate } from '../types';

type Vocab = { models?: Record<string, VocabItem>; modes?: Record<string, VocabItem> };
type VocabItem = { label?: string; resolvesTo?: string; note?: string };
type Agent = { id: string; label: string };
type Layer = 'folder' | 'host' | 'account' | 'default';
type Read = { value: unknown; source: Layer; default?: unknown };
type ConnectionKind = 'cli' | 'account' | 'endpoint';

export interface ChatDefaultsSource {
  agents: () => readonly Agent[];
  loadVocab: (agent: string) => Promise<Vocab | null | undefined>;
  loadEfforts: (selection: { backend: string; model: string }) => Promise<Record<string, { label?: string }> | null | undefined>;
  /** 設定が変わった出来事（prefs・settingsChanged）で読み直す */
  subscribe?: (listener: (event: { type?: string }) => void) => () => void;
  /** そのエージェントの接続先の管理 */
  openConns: (agent: string) => void;
  /** 接続先の候補と、この PC の既定（互換の接続先は、この PC の既定にだけできる） */
  connections: {
    load: (agent: string) => Promise<unknown>;
    choices: (agent: string, account: string) => { kind: ConnectionKind; id: string; label: string; note?: string }[];
    defaultOf: (agent: string) => { kind: ConnectionKind; id: string };
    setDefault: (agent: string, target: { account: string } | { id: string }) => Promise<unknown>;
  };
}

const KEYS = ['backend', 'model', 'effort', 'mode', 'account'] as const;
type Key = typeof KEYS[number];

const text = (value: unknown) => typeof value === 'string' ? value : '';

/**
 * 設定 › チャット › 新しいチャット。選んだ範囲の層だけを読み書きする。
 * この範囲で変えた値だけに ↺ を付ける（↺ はこの範囲のその項目だけを外す）
 */
export function ChatDefaultsSettings({ source, t }: { source: ChatDefaultsSource; t: Translate }) {
  const scope = useSettingScope();
  const [saved, setRows] = useState<Partial<Record<Key, Read>>>({});
  const [targets, setTargets] = useState<Partial<Record<Key, unknown>>>({});
  const parent = scope?.scope === 'host' ? 'account' : scope?.scope === 'folder' ? 'host' : null;
  const changes = useSettingChanges();
  const [vocab, setVocab] = useState<Vocab | null>(null);
  const [efforts, setEfforts] = useState<Record<string, { label?: string }>>({});
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const folderMissing = scope?.scope === 'folder' && !scope.folder;
  const agents = source.agents();
  // 停止中のクラウドで保存を待つ変更は、保存した後の値で見せる。エージェントごとの値は、選んでいるエージェントの分だけ
  const waiting = changes.jobs.filter(job => !job.error && job.row);
  // 未設定のとき、新しい会話は有効なエージェントの先頭で始まる。その先頭を、今効いている値として見せる
  const agentId = text(waiting.find(job => job.row === 'backend')?.value ?? saved.backend?.value) || agents[0]?.id || '';
  const rows = { ...saved };
  for (const job of waiting) {
    if (scope && scope.scope !== 'workspace' && job.value !== undefined && (!job.backend || job.backend === agentId)) {
      rows[job.row as Key] = { value: job.value, source: scope.scope };
    }
  }
  const modelId = text(rows.model?.value);

  useEffect(() => source.subscribe?.(event => {
    if (event?.type === 'prefs' || event?.type === 'settingsChanged') setRevision(value => value + 1);
  }), [source]);

  useEffect(() => {
    if (!scope || folderMissing) { setRows({}); return; }
    let alive = true;
    Promise.all(KEYS.map(key => scope.get(key).then(
      (result): [Key, Read | undefined] => [key, result ?? undefined],
      (): [Key, Read | undefined] => [key, undefined]))).then(list => {
      if (alive) setRows(Object.fromEntries(list.filter(([, read]) => read)));
    });
    return () => { alive = false; };
  }, [scope, folderMissing, revision, changes.revision]);

  useEffect(() => {
    if (!agentId) { setVocab({}); return; }
    let alive = true;
    source.loadVocab(agentId).then(next => { if (alive) setVocab(next ?? {}); }, () => { if (alive) setVocab({}); });
    // 接続先の候補は source が持つ。読めたら描き直して、名前を出す
    source.connections.load(agentId).then(() => { if (alive) setRevision(value => value + 1); }, () => {});
    return () => { alive = false; };
  }, [source, agentId, changes.revision]);

  useEffect(() => {
    if (!agentId) { setEfforts({}); return; }
    let alive = true;
    source.loadEfforts({ backend: agentId, model: modelId }).then(next => { if (alive) setEfforts(next ?? {}); }, () => { if (alive) setEfforts({}); });
    return () => { alive = false; };
  }, [source, agentId, modelId, changes.revision]);

  const fallback = agentId ? source.connections.defaultOf(agentId) : null;
  const hasEndpoint = scope?.scope === 'host' && fallback?.kind === 'endpoint';
  const firstAgent = agents[0]?.id;
  useEffect(() => {
    setTargets({});
    if (!scope?.getAt || !parent || folderMissing) return;
    const keys = KEYS.filter(key => saved[key]?.source === scope.scope || (key === 'account' && hasEndpoint));
    if (!keys.length) return;
    let alive = true;
    const getAt = scope.getAt;
    if (!keys.includes('backend')) keys.push('backend');
    // 親が別のエージェントなら、そのモデル・接続先などは戻り先にならない。
    void Promise.all(keys.map(async key => {
      const result = await getAt(key, parent).catch(() => undefined);
      return [key, result?.value] as const;
    })).then(entries => {
      if (!alive) return;
      const values = Object.fromEntries(entries);
      const backend = values.backend;
      setTargets(typeof backend === 'string' && (backend || firstAgent) === agentId ? values : { backend });
    });
    return () => { alive = false; };
  }, [scope, saved, parent, folderMissing, agentId, firstAgent, hasEndpoint]);

  if (!scope) return null;
  if (folderMissing) return <p className="mp-note">{t('settings.chatDefaults.pickFolder')}</p>;

  const host = scope.scope === 'host';
  // i18n-dynamic: pattern.scope.
  const targetScope = parent === 'host' && scope.hostName ? scope.hostName : parent ? t(`pattern.scope.${parent}`) : undefined;
  const resetOf = (key: Key, backend?: string) => rows[key]?.source === scope.scope
    ? { onReset: () => void run(() => scope.reset(key, backend ? { backend } : {})), targetScope, targetValue: targetLabel(key) } : undefined;
  async function run(change: () => Promise<unknown>) {
    setError('');
    try { await change(); setRevision(value => value + 1); } catch (failure) {
      if ((failure as { settingFailed?: boolean }).settingFailed) return;
      setError(String((failure as Error)?.message ?? failure));
    }
  }
  const write = (key: Key, value: string | null, backend?: string) => run(() => scope.set(key, value, backend ? { backend } : {}));

  const itemLabel = (items: Record<string, VocabItem> | undefined, id: string) =>
    id === '' ? t('settings.chatDefaults.useDefault') : items?.[id]?.label ?? id;
  const pick = (id: string, current: string, label: string, onClick: () => void, note?: string): MenuItem =>
    ({ key: id, label, radio: true, checked: id === current, note, onClick });
  const effortIds = Object.keys(efforts);
  // 止まっているクラウドで選択肢を読めていない行は、押せないようにして理由を書く。取り直すのは見出しの右の 1 つ
  const noVocab = changes.stopped && vocab !== null && !Object.keys(vocab.models ?? {}).length, noEfforts = changes.read?.item === 'effort';
  const why = (unread: boolean) => unread ? { description: t('stopped.unavailable') } : {};
  const fetching = changes.jobs.some(job => job.refresh && !job.error);
  const effort = text(rows.effort?.value), mode = text(rows.mode?.value);

  // 互換の接続先は、この PC の既定にだけなる。ほかの範囲では選べないが、先に使われることは書いておく
  const account = text(rows.account?.value);
  const connections = agentId ? source.connections.choices(agentId, account) : [];
  const choosing = host ? waiting.find(job => job.row === 'account' && job.backend === agentId) : undefined;
  const endpointId = choosing ? choosing.endpoint : fallback?.kind === 'endpoint' ? fallback.id : undefined;
  const endpoint = endpointId ? connections.find(row => row.kind === 'endpoint' && row.id === endpointId) : undefined;
  const connection = (host && endpoint) || connections.find(row => row.kind !== 'endpoint' && row.id === account) || connections[0];
  function targetLabel(key: Key) {
    const value = parent ? targets[key] : saved[key]?.default;
    if (typeof value !== 'string') return undefined;
    if (key === 'backend') return agents.find(agent => agent.id === value)?.label ?? (value || agents[0]?.label);
    if (key === 'account') return connections.find(row => row.kind !== 'endpoint' && row.id === value)?.label;
    return itemLabel(key === 'effort' ? efforts : key === 'model' ? vocab?.models : vocab?.modes, value);
  }
  const chooseConnection = (row: typeof connections[number]) => void (host
    ? run(() => source.connections.setDefault(agentId, row.kind === 'endpoint' ? { id: row.id } : { account: row.id }))
    : write('account', row.id || null, agentId));
  const connectionReset = host && endpoint ? {
    onReset: () => void run(async () => {
      await source.connections.setDefault(agentId, { id: '' });
      if (rows.account?.source === 'host') await scope.reset('account', { backend: agentId });
    }), targetScope, targetValue: targetLabel('account'),
  } : resetOf('account', agentId);

  return <SettingSection title={t('settings.chatDefaults.title')}
    actions={(noVocab || noEfforts) && !fetching && <Button className="btn" onClick={() => void changes.refresh?.().catch(() => {})}>{t('stopped.fetch')}</Button>}>
    <SettingRow item="backend" label={t('settings.chatDefaults.agent')} wide reset={resetOf('backend')}>
      <SelectMenu label={t('settings.chatDefaults.agent')} value={agents.find(agent => agent.id === agentId)?.label ?? agentId}
        items={() => agents.map(agent => pick(agent.id, agentId, agent.label, () => void write('backend', agent.id)))} />
    </SettingRow>
    <SettingRow item="account" label={t('settings.chatDefaults.connection')} wide reset={connectionReset}
      description={!host && endpoint ? t('settings.chatDefaults.hostEndpoint', { name: endpoint.label }) : undefined}>
      <SelectMenu label={t('settings.chatDefaults.connection')} value={connection?.label ?? ''} disabled={!agentId} items={() => [
        ...connections.filter(row => host || row.kind !== 'endpoint').map((row): MenuItem => ({
          key: `${row.kind}:${row.id}`, label: row.label, note: row.note, radio: true, checked: row === connection, onClick: () => chooseConnection(row),
        })),
        { sep: true },
        { key: 'manage', label: t('composer.endpoint.manage'), onClick: () => source.openConns(agentId) },
      ]} />
    </SettingRow>
    <SettingRow item="model" label={t('settings.chatDefaults.model')} wide reset={resetOf('model', agentId)} {...why(noVocab)}>
      <SelectMenu label={t('settings.chatDefaults.model')} value={itemLabel(vocab?.models, modelId)} disabled={noVocab}
        items={() => Object.entries(vocab?.models ?? {}).map(([id, item]) =>
          pick(id, modelId, itemLabel(vocab?.models, id), () => void write('model', id, agentId), id === '' ? item.resolvesTo : undefined))} />
    </SettingRow>
    {(effortIds.length > 1 || noEfforts) && <SettingRow item="effort" label={t('settings.chatDefaults.effort')} wide reset={resetOf('effort', agentId)} {...why(noEfforts)}>
      <SelectMenu label={t('settings.chatDefaults.effort')} value={itemLabel(efforts, effort)} disabled={noEfforts}
        items={() => effortIds.map(id => pick(id, effort, itemLabel(efforts, id), () => void write('effort', id, agentId)))} />
    </SettingRow>}
    <SettingRow item="mode" label={t('settings.chatDefaults.mode')} wide reset={resetOf('mode', agentId)} {...why(noVocab)}>
      <SelectMenu label={t('settings.chatDefaults.mode')} value={itemLabel(vocab?.modes, mode)} disabled={noVocab}
        items={() => Object.entries(vocab?.modes ?? {}).map(([id, item]) =>
          pick(id, mode, itemLabel(vocab?.modes, id), () => void write('mode', id, agentId), item.note))} />
    </SettingRow>
    {/* 失敗の理由。読み上げのために、空の間も置いておく */}
    <p className="setting-error" role="status" aria-live="polite">{error ? t('settings.chatDefaults.saveFailed', { error }) : ''}</p>
  </SettingSection>;
}
