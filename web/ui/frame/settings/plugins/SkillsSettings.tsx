import { useEffect, useRef, useState } from 'react';
import { t } from '../../../../i18n.mjs';
import { Button } from '../../../components/Button';
import { Input, Textarea } from '../../../components/Input';
import { scopedReset } from '../../../patterns/SettingRow';
import { useSettingChanges } from '../../../patterns/SettingSave';
import { SettingSection } from '../../../patterns/SettingSection';
import { DocList } from './DocList';
import {
  AddButton, CONFIRM_MS, ChangedMark, CloseButton, LoadState, NoFolder, PluginRow, WholeSwitch, useLoad, usePluginPlace, useStatus, type PluginsSource,
} from './shared';

type Layer = 'account' | 'host';
type Skill = {
  name: string; description: string; body?: string; source: Layer; on: boolean; places: 'all' | { folders?: string[] };
  from?: { on?: string; places?: string }; shadows?: boolean;
  layers?: { account?: { on?: boolean } | null; host?: { on?: boolean | null } | null };
};
type Draft = { name: string; description: string; body: string; existing?: Layer | null };

const invoke = (source: PluginsSource, op: string, args: Record<string, unknown> = {}) =>
  source.request('invoke', { op, args });

// i18n-dynamic: settings.plugins.skillLayer.
const layerName = (layer: Layer) => t(`settings.plugins.skillLayer.${layer}`);

/**
 * 今、エージェントへ渡している Skill の一覧とオン・オフ。
 * 上段は Pleiad に登録した Skill（アカウント／この PC。U-1-13 の context.pleiadSkills）、下段はエージェントの設定ファイルから見つかった Skill。
 */
export function SkillsSettings({ source }: { source: PluginsSource }) {
  const place = usePluginPlace();
  const status = useStatus();
  if (place.noFolder) return <NoFolder />;
  return <>
    <PleiadSkills source={source} place={place} run={status.run} />
    {/* ファイルの Skill の決まりにはアカウントの層が無いので、アカウントの範囲には出さない（この PC とフォルダーで変える） */}
    {place.scope !== 'account' && <SettingSection title={t('settings.plugins.skillFilesTitle')} help={t('settings.plugins.help.files')}>
      <DocList source={source} kind="skill" place={place} empty={t('settings.plugins.skillsEmpty')} run={status.run} />
    </SettingSection>}
    {status.node}
  </>;
}

function PleiadSkills({ source, place, run }: {
  source: PluginsSource; place: ReturnType<typeof usePluginPlace>;
  run: (action: () => Promise<string | void>) => Promise<boolean>;
}) {
  const { stopped } = useSettingChanges();
  const layer: Layer = place.scope === 'account' ? 'account' : 'host';
  const enabled = !place.noFolder && !place.isFolder;
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState<Draft | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const armTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (armTimer.current) clearTimeout(armTimer.current); }, []);
  const { data: loaded, error, reload } = useLoad<{ skills?: Skill[] }>(source,
    () => invoke(source, 'context.pleiadSkills'), [layer], enabled);
  const data = loaded?.skills ?? null;

  if (place.isFolder) return null;
  if (place.noFolder) return null;

  // アカウントの範囲では、この PC の同名の Skill に覆われたアカウントの Skill（shadows）も出す
  const rows = (data ?? []).filter(skill => layer === 'host' || skill.source === 'account' || skill.shadows);
  const toggleOpen = (name: string) => setOpened(prev => {
    const next = new Set(prev);
    if (!next.delete(name)) next.add(name);
    return next;
  });
  // アカウントの範囲では、この PC の上書きを除いたアカウントの層の値を見せる（上書きは注記で知らせる）
  const shownOn = (skill: Skill) => (layer === 'account' && skill.layers ? Boolean(skill.layers.account?.on) : skill.on);
  // この PC の範囲で、アカウントの Skill にこの PC の層の上書き（入り切り・場所）があるときだけ、行に「アカウントの値に戻す」を出す
  const rowReset = (skill: Skill) => {
    if (layer !== 'host' || skill.source !== 'account') return undefined;
    const onHere = typeof skill.layers?.host?.on === 'boolean';
    const placesHere = skill.from?.places === 'host';
    return scopedReset({
      changed: onHere || placesHere, scope: place.scope, scopes: place.scopes, name: skill.name,
      onReset: () => void run(async () => {
        await invoke(source, 'context.setPleiadSkill', { name: skill.name, scope: 'host', on: null, ...(placesHere ? { places: null } : {}) });
        await reload();
        return t('context.scope.reverted', { from: t('pattern.scope.account') });
      }),
    });
  };
  const toggle = (skill: Skill) => run(async () => {
    // アカウントの Skill をこの PC の範囲で切り替えるときは、この PC の層に入り切りだけを重ねる
    const writeLayer = skill.source === 'account' && layer === 'host' ? 'host' : layer;
    await invoke(source, 'context.setPleiadSkill', { name: skill.name, scope: writeLayer, on: !shownOn(skill) });
    await reload();
    return t('context.saved');
  });
  const edit = async (skill: Skill) => {
    try {
      const full = await invoke(source, 'context.pleiadSkills', { name: skill.name });
      setDraft({ name: full.name, description: full.description ?? '', body: full.body ?? '', existing: full.source ?? skill.source });
    } catch (e) {
      await run(async () => { throw e; });
    }
  };
  const askDelete = (skill: Skill) => {
    if (armed !== skill.name) {
      setArmed(skill.name);
      if (armTimer.current) clearTimeout(armTimer.current);
      armTimer.current = setTimeout(() => setArmed(current => (current === skill.name ? null : current)), CONFIRM_MS);
      return;
    }
    setArmed(null);
    void run(async () => {
      await invoke(source, 'context.deletePleiadSkill', { name: skill.name });
      await reload();
      return t('context.saved');
    });
  };
  const submit = async (value: Draft): Promise<string | null> => {
    const name = value.name.trim();
    const description = value.description.trim();
    const body = value.body.trim();
    if (!name) return t('settings.plugins.skillForm.nameRequired');
    if (!description) return t('settings.plugins.skillForm.descriptionRequired');
    if (!body) return t('settings.plugins.skillForm.bodyRequired');
    try {
      const queued = stopped && !value.existing;
      if (queued) setDraft(null);
      await invoke(source, 'context.savePleiadSkill', {
        name, description, body,
        scope: value.existing ?? layer,
        // 新規のときだけ入にする。編集では on を送らず、今の入り切りを保つ
        ...(value.existing ? {} : { on: true }),
      });
      if (!queued) setDraft(null);
      await reload();
      return null;
    } catch (e) { return (e as Error).message; }
  };

  return <SettingSection className="cx-pleiad-skills" title={t('settings.plugins.pleiadSkillsTitle')} help={t('settings.plugins.help.skills')}
    actions={layer === 'account' && <span className="plg-note">{t('settings.plugins.accountReach')}</span>}>
    {error && <LoadState error={error} loading={false} />}
    {!error && !data && <LoadState error={null} loading />}
    {data && <div className="cx-list" role="group" aria-label={t('settings.plugins.pleiadSkillsTitle')}>
      {rows.map(skill => {
        // この PC の同名の Skill が勝っていて、アカウントの Skill そのものは読めない行（アカウントの範囲だけ）
        const shadowed = layer === 'account' && skill.source !== 'account';
        const ownLayer = skill.source === layer;
        const canEdit = ownLayer;
        const open = opened.has(skill.name);
        const on = shadowed ? false : shownOn(skill);
        const hostOn = layer === 'account' && !shadowed ? skill.layers?.host?.on : undefined;
        const note = shadowed ? t('settings.plugins.skillShadowed')
          : typeof hostOn === 'boolean' ? (hostOn ? t('settings.plugins.hostOverrideOn') : t('settings.plugins.hostOverrideOff')) : '';
        // 保存先は名前の横の札、渡す場所は選んだフォルダーだけのときに出す（どちらも開いた中に全部ある）
        const sub = shadowed ? note : [
          skill.description,
          skill.places === 'all' ? '' : t('settings.plugins.skillPlacesFolders', { n: skill.places.folders?.length ?? 0 }),
          note,
        ].filter(Boolean).join(' · ');
        const reset = shadowed ? undefined : rowReset(skill);
        return <div key={skill.name}>
          <PluginRow data-key={skill.name} saveKey={skill.name} name={skill.name} off={!on} open={open} onToggle={() => toggleOpen(skill.name)} sub={sub}
            marks={<>
              {skill.source === 'account' && layer !== 'account' && <span className="cbadge">{layerName('account')}</span>}
              {reset && <ChangedMark reset={reset} />}
            </>}>
            {shadowed ? <span className="cx-sw0" aria-hidden="true" />
              : <WholeSwitch state={on ? 'true' : 'false'} next={on ? 'off' : 'on'} name={skill.name} saveKey={skill.name} onToggle={() => toggle(skill)} />}
          </PluginRow>
          {open && <div className="cx-peek">
            <div className="fm facts">
              <span className="k">{t('settings.plugins.skillLayerLabel')}</span><span className="v">{layerName(shadowed ? 'account' : skill.source)}</span>
              {!shadowed && <>
                <span className="k">{t('settings.plugins.skillPlacesLabel')}</span><span className="v">{skill.places === 'all' ? t('settings.plugins.skillPlacesAll') : (skill.places.folders ?? []).join(', ')}</span>
              </>}
            </div>
            {(skill.source === 'account' || shadowed) && <p className="cx-sub">{t('settings.plugins.accountReach')}</p>}
            <div className="acts">
              {canEdit && <Button className="btn btn-quiet" onClick={() => void edit(skill)}>{t('settings.plugins.skillEdit')}</Button>}
              {canEdit && <Button className="btn" onClick={() => askDelete(skill)}>{armed === skill.name ? t('settings.plugins.skillDeleteConfirm') : t('settings.plugins.skillDelete')}</Button>}
            </div>
          </div>}
        </div>;
      })}
      {!rows.length && !draft && <p className="cx-empty">{t('settings.plugins.pleiadSkillsEmpty')}</p>}
      {draft
        ? <SkillForm draft={draft} layer={draft.existing ?? layer} onChange={setDraft} onSubmit={submit} />
        : <AddButton label={t('settings.plugins.skillAdd')} onClick={() => setDraft({ name: '', description: '', body: '', existing: null })} />}
    </div>}
  </SettingSection>;
}

function SkillForm({ draft, layer, onChange, onSubmit }: {
  draft: Draft; layer: Layer; onChange: (next: Draft | null) => void; onSubmit: (value: Draft) => Promise<string | null>;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const patch = (next: Partial<Draft>) => onChange({ ...draft, ...next });
  const title = draft.existing ? t('settings.plugins.skillForm.editTitle') : t('settings.plugins.skillForm.addTitle');
  const go = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try { setError(await onSubmit(draft) ?? ''); } finally { setBusy(false); }
  };
  return <form className="cx-card mcp-form" aria-label={title} onSubmit={go}>
    <div className="cx-khead">
      <h5>{title}</h5>
      <CloseButton onClick={() => onChange(null)} />
    </div>
    <label className="mcp-field">{t('settings.plugins.skillForm.name')}
      <Input className="mono" value={draft.name} autoComplete="off" spellCheck={false} placeholder="daily-report"
        readOnly={Boolean(draft.existing)} onChange={e => patch({ name: e.target.value })} />
    </label>
    <label className="mcp-field">{t('settings.plugins.skillForm.description')}
      <Input value={draft.description} autoComplete="off" onChange={e => patch({ description: e.target.value })} />
    </label>
    <label className="mcp-field">{t('settings.plugins.skillForm.body')}
      <Textarea rows={8} spellCheck={false} value={draft.body} onChange={e => patch({ body: e.target.value })} />
    </label>
    <div className="mcp-field">
      <span>{draft.existing ? t('settings.plugins.skillForm.scope') : t('settings.plugins.skillForm.destination')}</span>
      <div className="cx-chips"><span className="cbadge">{layerName(layer)}</span></div>
      {layer === 'account' && <p className="mcp-note">{t('settings.plugins.accountReach')}</p>}
    </div>
    {error && <p className="mcp-error" role="alert">{error}</p>}
    <div className="mcp-acts"><Button type="submit" className="btn btn-primary" disabled={busy}>{t('settings.plugins.skillForm.save')}</Button></div>
  </form>;
}
