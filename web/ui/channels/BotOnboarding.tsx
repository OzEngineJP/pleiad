import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { isComposingKey } from '../../keyboard.mjs';
import { Button } from '../components/Button';
import { Input, Textarea } from '../components/Input';
import { Menu } from '../components/Menu';
import { Popover } from '../components/Popover';

type Draft = { step: number; name: string; color: number; persona: string; hostId: string; folders?: { path: string; access: string }[]; backend?: string };
type Host = { id: string; name: string; state: string; askable: boolean };
type Screen = {
  draft: Draft; busy: boolean; error: string; focus: boolean;
  organization?: boolean; hosts: Host[]; hostLabel: (host: Host) => string;
  folders?: ReactNode;
  edit?: (patch: Partial<Draft>) => void;
  go: (step: number) => void; create: () => void; pick: (color: number) => void; hostPick: (id: string) => void;
  icon: (slot: HTMLElement, color: number, className: string, size: number) => void;
  labels: {
    title: string; name: string; namePlaceholder: string; color: string; colors: string[];
    host: string; persona: string; personaPlaceholder: string; back: string; next: string; create: string;
  };
};

function BotFace({ color, className, icon }: Pick<Screen, 'icon'> & { color: number; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    icon(ref.current!, color, className, 32);
  }, [color, className, icon]);
  return <span ref={ref} />;
}

type Swatches = Pick<Screen, 'icon' | 'pick'> & {
  current: number; title: string; colors: string[]; selected?: Ref<HTMLButtonElement>;
};

function BotColors({ current, title, colors, icon, pick, selected }: Swatches) {
  return <div className="bp-swatches" role="group" aria-label={title}>
    {colors.map((label, index) => <Button key={label} className="bp-swatch" data-color={index + 1}
      ref={index + 1 === current ? selected : undefined} title={label} aria-label={label}
      aria-pressed={index + 1 === current} onClick={() => pick(index + 1)}>
      <BotFace color={index + 1} icon={icon} className="bp-swatch-face" />
    </Button>)}
  </div>;
}

type ColorPicker = Omit<Swatches, 'selected'> & { opener: HTMLButtonElement; close: () => void };

export function BotColorPicker({ opener, close, ...swatches }: ColorPicker) {
  const selected = useRef<HTMLButtonElement>(null);
  const bounds = opener.getBoundingClientRect();
  return <Popover label={swatches.title} className="pop cpop bp-color-pop" opener={opener}
    anchor={{ x: bounds.left, y: bounds.bottom + 6 }} initialFocus={selected} onClose={close}>
    <div id="botColorPop">
      <h4 className="bp-color-t">{swatches.title}</h4>
      <BotColors {...swatches} selected={selected} />
    </div>
  </Popover>;
}

// 作るホストを選ぶ 1 つの欄（U-4-3）。押すと下に一覧が開き、選ぶと閉じる。
function HostSelect({ draft, hosts, hostLabel, labels, hostPick }: Pick<Screen, 'draft' | 'hosts' | 'hostLabel' | 'labels' | 'hostPick'>) {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const current = hosts.find(host => host.id === draft.hostId) ?? hosts[0];
  return <>
    <Button ref={button} className="bp-ob-host-select" aria-haspopup="menu" aria-expanded={anchor !== null}
      onClick={event => {
        if (anchor) { setAnchor(null); return; }
        const bounds = event.currentTarget.getBoundingClientRect();
        setAnchor({ x: bounds.left, y: bounds.bottom + 6 });
      }}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="12" rx="2" /><path d="M9 20h6M12 16.5V20" /></svg>
      <span className="bp-ob-host-name">{hostLabel(current)}</span>
      <svg className="bp-ob-host-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
    </Button>
    {anchor && <Menu label={labels.host} anchor={anchor} opener={() => button.current} onClose={() => setAnchor(null)}
      items={hosts.map(host => ({
        key: host.id, label: hostLabel(host), radio: true, checked: host.id === draft.hostId, disabled: !host.askable,
        onClick: () => { draft.hostId = host.id; hostPick(host.id); },
      }))} />}
  </>;
}

export function BotOnboarding({ draft, focus, busy, error, labels, icon, go, create, pick, organization, hosts, hostLabel, hostPick, folders, edit = patch => Object.assign(draft, patch) }: Screen) {
  const [name, setName] = useState(draft.name);
  const focusControl = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (focus) focusControl.current?.focus();
  }, [focus, draft.step]);
  return <>
    <div className="bp-ob-face"><BotFace color={draft.color} icon={icon} className="bp-ob-av" /></div>
    <h3 className="bp-ob-t">{labels.title}</h3>
    <div className="bp-ob-dots" aria-hidden="true">
      {[1, 2, 3].map(number => <i key={number} className={number === draft.step ? 'on' : undefined} />)}
    </div>
    <div className="bp-ob-step">
      {draft.step === 1 ? <>
        <label className="bp-ob-l" htmlFor="botObName">{labels.name}</label>
        <Input ref={node => { if (node) focusControl.current = node; }} className="bp-ob-in" id="botObName" type="text" maxLength={64} autoComplete="off"
          spellCheck={false} placeholder={labels.namePlaceholder} value={name}
          onChange={event => { edit({ name: event.currentTarget.value }); setName(event.currentTarget.value); }}
          onKeyDown={event => {
            if (isComposingKey(event.nativeEvent) || event.key !== 'Enter') return;
            event.preventDefault();
            if (name.trim()) go(2);
          }} />
        {/* 作るホスト（U-4-3）。2 つ以上のホストがあるときだけ、名前の下に出す */}
        {(organization ? hosts.length > 0 : hosts.length >= 2) && <>
          <span className="bp-ob-l bp-ob-hostlabel">{labels.host}</span>
          <HostSelect draft={draft} hosts={hosts} hostLabel={hostLabel} labels={labels} hostPick={hostPick} />
        </>}
        {/* 触れてよいフォルダー。初期値は脇で絞り込んだフォルダー */}
        {folders}
      </> : draft.step === 2 ? <>
        <span className="bp-ob-l">{labels.color}</span>
        <BotColors current={draft.color} title={labels.color} colors={labels.colors}
          icon={icon} pick={pick} selected={node => { if (node) focusControl.current = node; }} />
      </> : <>
        <label className="bp-ob-l" htmlFor="botObPersona">{labels.persona}</label>
        <Textarea ref={node => { if (node) focusControl.current = node; }} className="bp-ob-in bp-ob-persona" id="botObPersona" rows={4} maxLength={6000}
          spellCheck={false} placeholder={labels.personaPlaceholder} defaultValue={draft.persona}
          onChange={event => { edit({ persona: event.currentTarget.value }); }} />
      </>}
      <div className="bp-ob-actions">
        {draft.step > 1 && <Button className="btn" onClick={() => go(draft.step - 1)}>{labels.back}</Button>}
        {draft.step < 3
          ? <Button className="btn btn-primary" disabled={draft.step === 1 && !name.trim()}
              onClick={() => go(draft.step + 1)}>{labels.next}</Button>
          : <Button className="btn btn-primary bp-create" disabled={busy} onClick={create}>{labels.create}</Button>}
      </div>
    </div>
    <p className="bp-err" role="alert" hidden={!error}>{error}</p>
  </>;
}

export function createBotOnboarding(createRoot: MountRoot, element: HTMLElement) {
  const root = createRoot(element);
  const picker = createRoot(document.createDocumentFragment());
  let previous: Draft | undefined;
  let revision = 0;
  return {
    render(props: Screen) {
      if (props.draft !== previous) revision++;
      previous = props.draft;
      flushSync(() => root.render(<BotOnboarding key={revision} {...props} />));
    },
    showColors: (props: ColorPicker | null) => flushSync(() => picker.render(props && <BotColorPicker {...props} />)),
  };
}
