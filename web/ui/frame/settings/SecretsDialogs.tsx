import { useHostView } from '../SettingsHost';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { Input, Select, Textarea } from '../../components/Input';
import { ConfirmDialog } from '../../patterns/ConfirmDialog';
import { useShows } from '../../patterns/useShows';
import { parseDotenv, looksSecret, reservedName } from '../../../dotenv.mjs';
import type { Translate } from '../types';
import {
  KINDS, NONE, PROVIDER_CHOICES, draftProblem, draftSaveError, folderCandidates, sameScope, scopeOfKey, scopeText, sitesOf,
  type ApiKeyInfo, type Draft, type Kind, type Layer, type Row, type Scope,
} from './secrets-view';

/** 渡す場所で「フォルダーを選ぶ…」を選び、まだパスが入っていない状態 */
export const CHOOSE = '\u0000choose';

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return <label className="confirm-dialog-field">
    <span>{label}</span>
    {children}
    {hint && <small className="secrets-field-hint">{hint}</small>}
  </label>;
}

/**
 * 渡す場所（フォルダー）の選択。渡さない（noneLabel があるとき）・すべてのフォルダー・使っている場所・最近の場所・フォルダーを選ぶ…。
 * onlyNone: 「渡さない」だけを選べる（環境変数の名前が空の間）。高さは変えない
 */
export function ScopeField({ label, value, onChange, rows, recent, chooseFolder, noneLabel, onlyNone, hint, t }: {
  label: string; value: string; onChange: (key: string) => void;
  rows: readonly Row[]; recent: readonly string[];
  chooseFolder?: () => Promise<string | null>; noneLabel?: string; onlyNone?: boolean; hint?: string; t: Translate;
}) {
  const [typing, setTyping] = useState(value === CHOOSE);
  const [path, setPath] = useState('');
  const current = value === NONE || value === CHOOSE ? 'all' : scopeOfKey(value);
  const options = useMemo(() => {
    const folders = folderCandidates(current, rows, recent);
    const items = folders.map(folder => ({ key: folder, text: folder }));
    // 複数のフォルダーを持つ値は、候補の 1 件にまとめずそのまま残す
    if (current !== 'all' && current.folders.length > 1) items.unshift({ key: value, text: scopeText(current, t) });
    return items;
  }, [current, rows, recent, value, t]);
  const pick = async (next: string) => {
    if (next !== CHOOSE) { setTyping(false); setPath(''); onChange(next); return; }
    if (chooseFolder) {
      const chosen = await chooseFolder().catch(() => null);
      if (chosen) onChange(chosen);
      return;
    }
    setTyping(true);
    setPath('');
    onChange(CHOOSE);
  };
  return <>
    <Field label={label} hint={hint}>
      {onlyNone && noneLabel
        ? <Select value={NONE} disabled onChange={() => {}}><option value={NONE}>{noneLabel}</option></Select>
        : <Select value={value} onChange={event => void pick(event.currentTarget.value)}>
          {noneLabel && <option value={NONE}>{noneLabel}</option>}
          <option value="all">{t('secrets.scope.all')}</option>
          {options.map(item => <option key={item.key} value={item.key}>{item.text}</option>)}
          <option value={CHOOSE}>{t('secrets.scope.choose')}</option>
        </Select>}
    </Field>
    {typing && value !== NONE && <Field label={t('secrets.scope.pathAria')}>
      <Input type="text" autoFocus autoComplete="off" spellCheck={false} maxLength={1024}
        placeholder={t('secrets.scope.pathPlaceholder')}
        value={path}
        onChange={event => {
          const typed = event.currentTarget.value;
          setPath(typed);
          onChange(typed.trim() || CHOOSE);
        }} />
    </Field>}
  </>;
}

// i18n-dynamic: secrets.kinds.
const kindName = (kind: Kind, t: Translate) => t(`secrets.kinds.${kind === 'apiKey' ? 'api' : kind}.name`);
// i18n-dynamic: secrets.layer.
const layerName = (layer: Layer, t: Translate) => t(`secrets.layer.${layer}`);

/** 追加と編集のダイアログ。枠なしの入力欄・✕ ・主のボタン 1 つ（やめるボタンは置かない） */
export function ItemDialog({ mode, initial, initialError, rowId, rows, keys, recent, chooseFolder, t, onSubmit, onDelete, onClose }: {
  mode: 'add' | 'edit';
  initial: Draft;
  /** 編集する項目の id（API キーを差し替えるときの注意に使う） */
  rowId?: string;
  rows: readonly Row[];
  keys: readonly ApiKeyInfo[];
  recent: readonly string[];
  chooseFolder?: () => Promise<string | null>;
  t: Translate;
  /** 確認から戻ってきたときの、直前の失敗の理由 */
  initialError?: string;
  onSubmit: (draft: Draft) => Promise<void>;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const host = useHostView();
  const shows = useShows();
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState(initialError ?? '');
  const [busy, setBusy] = useState(false);
  const editing = mode === 'edit';
  const scopeMissing = Boolean(draft.name.trim()) && draft.scope === CHOOSE;
  const patch = (next: Partial<Draft>) => { setDraft(was => ({ ...was, ...next })); setError(''); };
  const apiKey = draft.kind === 'apiKey';
  const login = draft.kind === 'login';
  const taken = (provider: string) => provider !== 'custom' && keys.some(key => key.provider === provider);
  const submit = async () => {
    if (scopeMissing) return;
    const problem = draftProblem(draft, editing, t);
    if (problem) { setError(problem); return; }
    setBusy(true);
    try { await onSubmit(draft); }
    catch (e) { setError(draftSaveError(e, draft, t)); }
    finally { setBusy(false); }
  };
  const valueLabel = apiKey ? t('apiKeys.add.key') : login ? t('secrets.fields.password') : t('secrets.fields.value');
  const secretInput = apiKey || login || draft.kind === 'secret';
  const placeholder = editing && secretInput ? t('secrets.edit.replacePlaceholder') : '';
  // 接続先が使っているキーを差し替えると、使っている接続先を確かめ直す（わずかに料金がかかる）
  const costly = apiKey && editing && Boolean(keys.find(key => key.id === rowId)?.uses.some(use => use.kind === 'endpoint'));
  // 渡していない項目（ログイン情報・名前の無い値）の見本は、NODE_ENV で渡しているようには読めない文にする
  const notDelivered = login || (editing && !apiKey && !rows.find(row => row.id === rowId)?.env);
  const envNameField = <Field label={t('secrets.fields.envName')}>
    <Input type="text" autoComplete="off" spellCheck={false} maxLength={128}
      placeholder={apiKey ? 'OPENROUTER_API_KEY' : notDelivered ? t('secrets.fields.envNamePlaceholderNone') : 'NODE_ENV'}
      value={draft.name} onChange={event => {
        const name = event.currentTarget.value;
        // 名前を入れ始めたら、渡さないのままにせず、すべてのフォルダーへ渡す
        patch({ name, ...(!draft.name.trim() && name.trim() && draft.scope === NONE ? { scope: 'all' } : {}) });
      }} />
  </Field>;
  return <ConfirmDialog className="secrets-dialog" title={editing ? t('secrets.edit.title') : t('secrets.add.title')}
    confirmLabel={host.button && draft.layer === 'host' ? t('settingsHost.save', { name: host.name ?? '' }) : editing ? t('secrets.edit.save') : t('secrets.add.submit')} confirmDisabled={busy || scopeMissing}
    onConfirm={() => void submit()} onClose={onClose} error={error}>
    {login
      ? <Field label={t('secrets.fields.label')}>
        <Input type="text" autoComplete="off" spellCheck={false} maxLength={200} placeholder={t('secrets.fields.labelPlaceholderLogin')}
          value={draft.label} onChange={event => patch({ label: event.currentTarget.value })} />
      </Field>
      : envNameField}
    {!apiKey && !login && <Field label={t('secrets.fields.label')}>
      <Input type="text" autoComplete="off" spellCheck={false} maxLength={200} placeholder={t('secrets.fields.labelPlaceholder')}
        value={draft.label} onChange={event => patch({ label: event.currentTarget.value })} />
    </Field>}
    {!editing && <Field label={t('secrets.add.kind')}>
      <Select value={draft.kind} onChange={event => {
        const kind = event.currentTarget.value as Kind;
        patch({ kind, ...(kind === 'apiKey' ? { layer: 'host' as const } : {}) });
      }}>
        {KINDS.map(kind => <option key={kind} value={kind}>{kindName(kind, t)}</option>)}
      </Select>
    </Field>}
    {apiKey && <Field label={t('apiKeys.add.provider')}>
      <Select value={draft.provider} disabled={editing} onChange={event => patch({ provider: event.currentTarget.value })}>
        {PROVIDER_CHOICES.map(provider => {
          const used = !editing && taken(provider);
          return <option key={provider} value={provider} disabled={used}>
            {/* i18n-dynamic: apiKeys.add.providers. */}
            {t(`apiKeys.add.providers.${provider}.name`)}{used ? ` · ${t('apiKeys.add.taken')}` : ''}
          </option>;
        })}
      </Select>
    </Field>}
    {apiKey && draft.provider === 'custom' && <Field label={t('apiKeys.add.name')}>
      <Input type="text" autoComplete="off" maxLength={200} placeholder={t('apiKeys.add.namePlaceholder')}
        value={draft.customName} disabled={editing} onChange={event => patch({ customName: event.currentTarget.value })} />
    </Field>}
    {login && <>
      <Field label={t('secrets.fields.site')}>
        <Input type="text" autoComplete="off" spellCheck={false} maxLength={300} placeholder="example.com"
          value={draft.site} onChange={event => {
            const site = event.currentTarget.value;
            patch({ site, ...(!draft.site.trim() && site.trim() ? { sitesOn: true } : {}) });
          }} />
      </Field>
      <Field label={t('secrets.fields.username')}>
        <Input type="text" autoComplete="off" spellCheck={false} maxLength={200}
          value={draft.username} onChange={event => patch({ username: event.currentTarget.value })} />
      </Field>
    </>}
    <Field label={valueLabel} hint={costly ? t('apiKeys.replace.cost') : undefined}>
      <Input type={secretInput ? 'password' : 'text'} autoComplete="new-password" spellCheck={false} placeholder={placeholder}
        value={login ? draft.password : draft.value}
        onChange={event => patch(login ? { password: event.currentTarget.value } : { value: event.currentTarget.value })} />
    </Field>
    {login && shows('secrets.autofill') && <label className="secrets-check">
      <Checkbox checked={draft.sitesOn} onChange={event => patch({ sitesOn: event.currentTarget.checked })} />
      <span>{t('secrets.uses.sitesOn')}<small>{sitesOf({ ...draft, sitesOn: true }).join(', ') || t('secrets.uses.sitesEmpty')}</small></span>
    </label>}
    {draft.kind === 'var' && editing && <label className="secrets-check">
      <Checkbox checked={draft.toSecret} onChange={event => patch({ toSecret: event.currentTarget.checked })} />
      <span>{t('secrets.edit.toSecret')}<small>{t('secrets.edit.toSecretHint')}</small></span>
    </label>}
    <Field label={t('secrets.layer.label')} hint={apiKey ? t('secrets.layer.apiKeyHostOnly') : undefined}>
      <Select value={apiKey ? 'host' : draft.layer} disabled={apiKey}
        onChange={event => patch({ layer: event.currentTarget.value as Layer })}>
        <option value="account">{layerName('account', t)}</option>
        <option value="host">{host.button ? host.name : layerName('host', t)}</option>
      </Select>
    </Field>
    {login && envNameField}
    <ScopeField label={t('secrets.uses.scope')} value={draft.name.trim() ? draft.scope : NONE}
      onChange={scope => patch({ scope })} rows={rows} recent={recent} chooseFolder={chooseFolder} t={t}
      noneLabel={t('secrets.scope.none')} onlyNone={!draft.name.trim()} hint={t('secrets.uses.scopeHint')} />
    <Field label={t('secrets.fields.note')}>
      <Input type="text" autoComplete="off" maxLength={400} placeholder={t('secrets.fields.notePlaceholder')}
        value={draft.note} onChange={event => patch({ note: event.currentTarget.value })} />
    </Field>
    {editing && onDelete && <div className="secrets-dialog-aux">
      <Button className="btn danger" onClick={onDelete}>{t('apiKeys.actions.delete')}</Button>
    </div>}
  </ConfirmDialog>;
}

interface ImportRow { name: string; value: string; status: 'new' | 'overwrite' | 'exists' | 'reserved' | 'skip'; secret: boolean; locked: boolean }

/** .env の取り込み。内容を貼ると、取り込む前に 1 行ずつ状態を出す */
export function ImportDialog({ layer, rows, recent, chooseFolder, t, onImport, onClose }: {
  layer: Layer;
  rows: readonly Row[];
  recent: readonly string[];
  chooseFolder?: () => Promise<string | null>;
  t: Translate;
  onImport: (entries: { name: string; value: string; secret: boolean }[], scope: Scope, overwrite: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const host = useHostView();
  const reading = useRef(0);
  const [fileText, setFileText] = useState('');
  const [text, setText] = useState('');
  const [scope, setScope] = useState('all');
  const [overwrite, setOverwrite] = useState(false);
  const [secret, setSecret] = useState<Record<string, boolean>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const scopeMissing = scope === CHOOSE;
  const { items, malformed } = useMemo(() => {
    const chosen = scope === CHOOSE ? null : scopeOfKey(scope);
    const existing = new Map(rows.filter(row => chosen && row.layer === layer && row.env && sameScope(row.env.scope, chosen))
      .map(row => [row.env!.name.toUpperCase(), row.kind]));
    const keyNames = new Set(rows.filter(row => row.kind === 'apiKey' && row.env).map(row => row.env!.name.toUpperCase()));
    const parsed = parseDotenv(fileText || text) as { entries: { name: string; value: string }[]; malformed: string[] };
    return {
      malformed: parsed.malformed,
      items: parsed.entries.map((entry): ImportRow => {
        const upper = entry.name.toUpperCase();
        const was = existing.get(upper);
        const status = reservedName(entry.name) ? 'reserved' : keyNames.has(upper) || was === 'login' ? 'skip'
          : was ? (overwrite ? 'overwrite' : 'exists') : 'new';
        return { ...entry, status, secret: was === 'secret' ? true : secret[entry.name] ?? looksSecret(entry.name), locked: was === 'secret' };
      }),
    };
  }, [fileText, text, scope, overwrite, secret, rows, layer]);
  const going = items.filter(item => item.status === 'new' || item.status === 'overwrite');
  const submit = async () => {
    if (!going.length || scopeMissing) return;
    setBusy(true);
    try { await onImport(going.map(item => ({ name: item.name, value: item.value, secret: item.secret })), scopeOfKey(scope), overwrite); }
    catch { setError(t('stopped.rejected')); setBusy(false); }
  };
  return <ConfirmDialog className="secrets-dialog secrets-import" title={t('secrets.import.title')}
    confirmLabel={t('secrets.import.submit', { count: going.length })} confirmDisabled={busy || !going.length || scopeMissing}
    onConfirm={() => void submit()} onClose={onClose} error={error}>
    {host.button && <Field label={t('settingsHost.env')}>
      <Input type="file" onChange={async event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (!file) return;
        const version = ++reading.current;
        setText('');
        setFileText('');
        setError('');
        try {
          const content = await file.text();
          if (version === reading.current) setFileText(content);
        } catch {
          if (version === reading.current) setError(t('settingsHost.fileError'));
        }
      }} />
    </Field>}
    <Field label={t('secrets.import.text')}>
      <Textarea rows={6} spellCheck={false} autoComplete="off" placeholder={'NODE_ENV=development\nAPI_TOKEN=…'}
        value={text} onChange={event => { reading.current++; setFileText(''); setText(event.currentTarget.value); setError(''); }} />
    </Field>
    {items.length > 0 && <table className="secrets-import-table" aria-label={t('secrets.import.preview')}>
      <tbody>
        {items.map(item => <tr key={item.name}>
          <td className="secrets-mono">{item.name}</td>
          {/* i18n-dynamic: secrets.import.status. */}
          <td>{t(`secrets.import.status.${item.status}`)}</td>
          <td>{(item.status === 'new' || item.status === 'overwrite') && <label className="secrets-check">
            <Checkbox checked={item.secret} disabled={item.locked} aria-label={t('secrets.import.secretAria', { name: item.name })}
              onChange={event => { const checked = event.currentTarget.checked; setSecret(was => ({ ...was, [item.name]: checked })); }} />
            <span>{t('secrets.import.secret')}</span>
          </label>}</td>
        </tr>)}
      </tbody>
    </table>}
    {malformed.length > 0 && <p className="secrets-note">{t('secrets.import.malformed', { count: malformed.length })}</p>}
    <label className="secrets-check">
      <Checkbox checked={overwrite} onChange={event => setOverwrite(event.currentTarget.checked)} />
      <span>{t('secrets.import.overwrite')}</span>
    </label>
    <p className="secrets-note">{t('secrets.import.layer', { layer: host.button && layer === 'host' ? host.name ?? '' : layerName(layer, t) })}</p>
    <ScopeField label={t('secrets.uses.scope')} value={scope} onChange={setScope} rows={rows} recent={recent}
      chooseFolder={chooseFolder} t={t} />
  </ConfirmDialog>;
}
