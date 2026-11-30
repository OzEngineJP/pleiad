import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Button } from '../components/Button';

export function createChannelComposer(id: string, skills: boolean, t: (key: string, args?: Record<string, string>) => string) {
  const container = document.createDocumentFragment();
  const root = createRoot(container);
  const sendLabel = t('channels:feed.composer.send');
  let form!: HTMLFormElement;
  flushSync(() => root.render(
    <form id={id} className="ch-composer" noValidate ref={node => { if (node) form = node; }}>
      <div className="ch-hint" hidden />
      <div className="ch-wake-confirm card" hidden role="group" aria-label={t('channels:feed.wakeConfirm.label')}>
        <span className="ch-wake-count" />
        <Button className="btn">{t('channels:feed.wakeConfirm.cancel')}</Button>
        <Button className="btn btn-primary">{t('channels:feed.wakeConfirm.wake')}</Button>
      </div>
      <ul id={id + 'Mentions'} className="mention-list" role="listbox" aria-label={t('channels:feed.mention.label')} hidden />
      {skills && <ul id={id + 'Skills'} className="clist ch-skill-list" role="listbox" aria-label={t('chat.composer.skills')} hidden />}
      <div className="ch-box">
        <div id={id + 'Input'} className="ch-input" aria-label={t('channels:feed.composer.label')}
          aria-autocomplete="list" aria-haspopup="listbox" aria-controls={id + 'Mentions' + (skills ? ' ' + id + 'Skills' : '')} />
        <div className="ch-row">
          <span className="ch-note" role="status" />
          <Button type="submit" className="btn btn-primary ch-send" title={sendLabel} aria-label={sendLabel}>
            <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 3L10 14M21 3l-7 18-4-7-7-4z" /></svg>
          </Button>
        </div>
      </div>
    </form>
  ));
  const find = <E extends HTMLElement = HTMLElement>(selector: string) => form.querySelector<E>(selector)!;
  const hint = find('.ch-hint');
  const hints = createRoot(hint);
  let hintName = '';
  return {
    form, list: find('.mention-list'), skillList: find('.ch-skill-list'), box: find('.ch-box'),
    input: find('.ch-input'), note: find('.ch-note'), send: find<HTMLButtonElement>('.ch-send'),
    wakeCard: find('.ch-wake-confirm'), wakeText: find('.ch-wake-count'),
    wakeCancel: find<HTMLButtonElement>('.ch-wake-confirm button:first-of-type'),
    wakeButton: find<HTMLButtonElement>('.ch-wake-confirm button:last-of-type'),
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
