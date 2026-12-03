import type { MountRoot } from '../entry';
import { flushSync } from 'react-dom';
import { Button } from '../components/Button';
import { ThreadReplyTarget, type ReplyTarget } from './ThreadReply';

type Translate = (key: string, args?: Record<string, string>) => string;
type WakeActions = { cancelWake: () => void; confirmWake: () => void };

export function createComposerNotices(createRoot: MountRoot, t: Translate, actions: WakeActions) {
  const container = document.createElement('div');
  container.style.display = 'contents';
  const root = createRoot(container);
  let hint!: HTMLDivElement;
  let wakeCard!: HTMLDivElement;
  let wakeText!: HTMLSpanElement;
  let wakeButton!: HTMLButtonElement;
  const showReplyTarget = (target?: ReplyTarget) => flushSync(() => root.render(<>
    <div className="ch-hint" ref={node => { if (node) hint = node; }} hidden />
    <div className="ch-wake-confirm card" ref={node => { if (node) wakeCard = node; }} hidden role="group" aria-label={t('channels:feed.wakeConfirm.label')}>
      <span className="ch-wake-count" ref={node => { if (node) wakeText = node; }} />
      <Button className="btn" onClick={actions.cancelWake}>{t('channels:feed.wakeConfirm.cancel')}</Button>
      <Button className="btn btn-primary" ref={node => { if (node) wakeButton = node; }} onClick={actions.confirmWake}>{t('channels:feed.wakeConfirm.wake')}</Button>
    </div>
    {target && <ThreadReplyTarget {...target} />}
  </>));
  showReplyTarget();
  const hints = createRoot(hint);
  let hintName = '';
  return {
    container, wakeCard, wakeText, wakeButton, showReplyTarget,
    showHint(name: string, call: () => void) {
      if (name === hintName) return;
      hintName = name;
      flushSync(() => hints.render(name && <>
        <span>{t('channels:feed.hint.nobody')}</span>
        <Button onMouseDown={event => event.preventDefault()} onClick={call}>{t('channels:feed.hint.call', { name })}</Button>
      </>));
      hint.hidden = !name;
    },
    destroy() { hints.unmount(); root.unmount(); container.remove(); },
  };
}

type ComposerActions = {
  submit: () => void;
  fit: () => void;
} & WakeActions;

export function createChannelComposer(createRoot: MountRoot, id: string, skills: boolean, t: Translate, actions: ComposerActions) {
  const container = document.createElement('div');
  container.style.display = 'contents';
  const root = createRoot(container);
  const sendLabel = t('channels:feed.composer.send');
  let form!: HTMLFormElement;
  const elements: Partial<Record<'list' | 'skillList' | 'box' | 'input' | 'note' | 'send', HTMLElement>> = {};
  const capture = (key: keyof typeof elements) => (node: HTMLElement | null) => { if (node) elements[key] = node; };
  flushSync(() => root.render(
    <form id={id} className="ch-composer" noValidate ref={node => { if (node) form = node; }}
      onFocus={actions.fit} onSubmit={event => { event.preventDefault(); actions.submit(); }}>
      <ul id={id + 'Mentions'} ref={capture('list')} className="mention-list" role="listbox" aria-label={t('channels:feed.mention.label')} hidden />
      {skills && <ul id={id + 'Skills'} ref={capture('skillList')} className="clist ch-skill-list" role="listbox" aria-label={t('chat.composer.skills')} hidden />}
      <div className="ch-box" ref={capture('box')} onPointerDown={event => {
        if (!(event.target instanceof Element) || event.target.closest('button, .md-b, [contenteditable]')) return;
        event.preventDefault();
        elements.input?.focus();
      }}>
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
  const notices = createComposerNotices(createRoot, t, actions);
  form.prepend(notices.container);
  return {
    ...notices, ...elements, container, form,
    destroy() { notices.destroy(); root.unmount(); container.remove(); },
  };
}
