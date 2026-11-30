import type { MountRoot } from '../entry';
import { flushSync } from 'react-dom';
import { Button } from '../components/Button';

export function createChannelComposer(createRoot: MountRoot, id: string, skills: boolean, t: (key: string, args?: Record<string, string>) => string) {
  const container = document.createDocumentFragment();
  const root = createRoot(container);
  const sendLabel = t('channels:feed.composer.send');
  let form!: HTMLFormElement;
  const elements: Partial<Record<'hint' | 'list' | 'skillList' | 'box' | 'input' | 'note' | 'send' | 'wakeCard' | 'wakeText' | 'wakeCancel' | 'wakeButton', HTMLElement>> = {};
  const capture = (key: keyof typeof elements) => (node: HTMLElement | null) => { if (node) elements[key] = node; };
  flushSync(() => root.render(
    <form id={id} className="ch-composer" noValidate ref={node => { if (node) form = node; }}>
      <div className="ch-hint" ref={capture('hint')} hidden />
      <div className="ch-wake-confirm card" ref={capture('wakeCard')} hidden role="group" aria-label={t('channels:feed.wakeConfirm.label')}>
        <span className="ch-wake-count" ref={capture('wakeText')} />
        <Button className="btn" ref={capture('wakeCancel')}>{t('channels:feed.wakeConfirm.cancel')}</Button>
        <Button className="btn btn-primary" ref={capture('wakeButton')}>{t('channels:feed.wakeConfirm.wake')}</Button>
      </div>
      <ul id={id + 'Mentions'} ref={capture('list')} className="mention-list" role="listbox" aria-label={t('channels:feed.mention.label')} hidden />
      {skills && <ul id={id + 'Skills'} ref={capture('skillList')} className="clist ch-skill-list" role="listbox" aria-label={t('chat.composer.skills')} hidden />}
      <div className="ch-box" ref={capture('box')}>
        <div id={id + 'Input'} ref={capture('input')} className="ch-input" aria-label={t('channels:feed.composer.label')}
          aria-autocomplete="list" aria-haspopup="listbox" aria-controls={id + 'Mentions' + (skills ? ' ' + id + 'Skills' : '')} />
        <div className="ch-row">
          <span className="ch-note" ref={capture('note')} role="status" />
          <Button type="submit" ref={capture('send')} className="btn btn-primary ch-send" title={sendLabel} aria-label={sendLabel}>
            <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 3L10 14M21 3l-7 18-4-7-7-4z" /></svg>
          </Button>
        </div>
      </div>
    </form>
  ));
  const hint = elements.hint!;
  const hints = createRoot(hint);
  let hintName = '';
  return {
    form, ...elements,
    showHint(name: string, call: () => void) {
      if (name === hintName) return;
      hintName = name;
      flushSync(() => hints.render(name && <>
        <span>{t('channels:feed.hint.nobody')}</span>
        <Button onMouseDown={event => event.preventDefault()} onClick={call}>{t('channels:feed.hint.call', { name })}</Button>
      </>));
      hint.hidden = !name;
    },
    destroy() { hints.unmount(); container.append(form); root.unmount(); },
  };
}
