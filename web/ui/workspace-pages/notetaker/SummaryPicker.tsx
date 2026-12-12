import { useEffect, useReducer, useRef, useState } from 'react';
import { t } from '../../../i18n.mjs';
import { resolvedModel } from '../../../composer-labels.mjs';
import { AgentCardPop, type CardState } from '../../composer/AgentCard';
import { Popover } from '../../components/Popover';
import { below } from '../tree/PageMenu';
import { composer, saveSummaryChoice, summaryChoice } from './choice.mjs';

type Choice = { backend: string; model: string; effort: string; account: string; endpoint: string };
const defaults = (backend: string): Choice => ({
  backend, model: '', effort: '', account: composer.prefs?.backends?.[backend]?.account ?? '', endpoint: '',
});

export function SummaryPicker({ opener, close }: { opener: HTMLElement; close: () => void }) {
  const [choice, setChoice] = useState<Choice | null>(() => summaryChoice());
  const { backends } = composer;
  const preferred = backends.find((b: { id: string }) => b.id === composer.prefs?.backend);
  const current = choice ?? defaults(preferred?.id || backends[0]?.id || '');
  const { backend, model, effort, account, endpoint } = current;
  const [catalog, setCatalog] = useState<{ key: string; models: Record<string, unknown>; efforts: Record<string, unknown> }>();
  const key = JSON.stringify([backend, account, endpoint, model]);
  useEffect(() => {
    let active = true;
    if (!choice) return;
    void Promise.all([
      composer.loadVocab(backend, account, '', '').catch(() => ({})),
      composer.effortsLoader.load({ backend, account, endpoint, model }).catch(() => ({})),
    ]).then(([vocab, efforts]) => {
      if (!active) return;
      const models = vocab?.models ?? {};
      setCatalog({ key, models, efforts: efforts ?? {} });
      if (!model && !endpoint && models['']) {
        const saved = summaryChoice();
        if (saved && key === JSON.stringify([saved.backend, saved.account, saved.endpoint, saved.model])) {
          saveSummaryChoice({ ...saved, label: resolvedModel(models, '').label });
        }
      }
    });
    return () => { active = false; };
  }, [key, backend, account, endpoint, model, !!choice]);
  const ready = catalog?.key === key;
  const models = ready ? catalog.models : {};
  const update = (next: Choice | null) => {
    setChoice(next);
    saveSummaryChoice(next && { ...next, label: next.model ? resolvedModel(models, next.model).label : composer.endpointViewOf(next.backend, next.endpoint)?.row?.roles?.main ?? '' });
  };
  const [, render] = useReducer(n => n + 1, 0);
  const state = useRef<CardState>({ target: {}, on: {}, hide: close, view: 'top', q: '' }).current;
  state.target = {
    backend, backends, backendSwitchable: backends.length > 1, autoPick: !choice,
    agentView: (id: string) => {
      const b = backends.find((row: { id: string }) => row.id === id);
      return b.requiresPlusSignIn ? { usable: false, status: t('settings.agents.loggedOut') } : composer.agentRows.condensed(composer.rowAgent(b));
    },
    model, models, modelsPending: !ready, effort, efforts: ready ? catalog.efforts : {}, effortsPending: !ready,
    account, accounts: composer.accountList(backend).length ? composer.accountOptionsOf(backend, account, composer.usageSource.get(backend)?.quota, model) : null,
    endpoint: composer.endpointViewOf(backend, endpoint),
  };
  state.on = {
    autoPick: (on: boolean) => update(on ? null : current),
    backend: (id: string) => update(defaults(id)),
    model: (value: string) => update({ ...current, model: value, effort: '' }),
    effort: (value: string) => update({ ...current, effort: value }),
    endpoint: (id: string) => update({ ...defaults(backend), endpoint: id, account: '' }),
    conn: ({ account }: Choice) => update({ ...defaults(backend), account }),
  };
  return <Popover className="pop cpop nt-picker" label={t('workspacePages.notetaker.summaryModel')} role="dialog"
    opener={opener} anchor={below(opener)} onClose={close}>
    <AgentCardPop state={state} render={render} />
  </Popover>;
}
