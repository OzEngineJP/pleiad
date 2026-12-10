// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';

const picker = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('../../web/emoji-picker.mjs', () => ({ openEmojiPicker: picker.open }));
vi.mock('../../web/i18n.mjs', () => ({ t: (key: string) => key }));

import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { ReactionAddButton, ReactionRow } from '../../web/ui/channels/Reactions';
import { FoldRow, type FoldRowApi } from '../../web/ui/channels/FoldRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

const hosts: HTMLElement[] = [];
function mount(node: React.ReactNode, className?: string) {
  const host = document.createElement('div');
  if (className) host.className = className;
  document.body.append(host);
  hosts.push(host);
  flushSync(() => createRoot(host).render(node));
  return host;
}
afterEach(() => { for (const host of hosts.splice(0)) host.remove(); picker.open.mockReset(); });

const human = { kind: 'human' };
const bot = { kind: 'bot' };
const nameOf = (author: { kind?: string }) => author.kind ?? '';

test('reaction pills keep the original DOM and toggle my own reaction', () => {
  const onToggle = vi.fn();
  const host = mount(<ReactionRow post={{ reactions: { '👍': [human, bot], '🎉': [bot] } }} nameOf={nameOf} onToggle={onToggle} />, 'reactions');
  const pills = [...host.querySelectorAll<HTMLButtonElement>('button.react-pill')];
  expect(pills.map((p) => p.dataset.emoji)).toEqual(['👍', '🎉']);
  expect(pills[0].className).toBe('react-pill mine');
  expect(pills[0].getAttribute('aria-pressed')).toBe('true');
  expect(pills[1].getAttribute('aria-pressed')).toBe('false');
  expect(pills[0].getAttribute('aria-label')).toBe('👍 2 · human' + 'channels:feed.reactionSep' + 'bot');
  expect(pills[0].querySelector('.react-emoji')!.textContent).toBe('👍');
  expect(pills[0].querySelector('.react-n')!.textContent).toBe('2');
  expect(host.querySelectorAll('button.react-add')).toHaveLength(1);
  pills[0].click();
  pills[1].click();
  expect(onToggle.mock.calls).toEqual([['👍', false], ['🎉', true]]);
});

test('no pills renders an empty row with no add button', () => {
  const host = mount(<ReactionRow post={{ reactions: {} }} nameOf={nameOf} onToggle={() => {}} />, 'reactions');
  expect(host.children).toHaveLength(0);
});

test('the add button opens the emoji picker and tells whether I already reacted', () => {
  const onToggle = vi.fn();
  const host = mount(<ReactionAddButton post={{ reactions: { '👍': [human] } }} onToggle={onToggle} className="post-tool add" />);
  const button = host.querySelector<HTMLButtonElement>('button.post-tool.add')!;
  expect(button.getAttribute('aria-haspopup')).toBe('dialog');
  expect(button.querySelectorAll('svg.i path')).toHaveLength(3);
  const outer = vi.fn();
  document.body.addEventListener('click', outer);
  button.click();
  document.body.removeEventListener('click', outer);
  expect(outer).not.toHaveBeenCalled();
  const call = picker.open.mock.calls[0][0];
  expect(call.anchor).toBe(button);
  call.onPick('👍');
  call.onPick('🎉');
  expect(onToggle.mock.calls).toEqual([['👍', true, true], ['🎉', true, false]]);
});

test('the fold row keeps details > summary and exposes body and value', () => {
  let api: FoldRowApi | undefined;
  const host = mount(<FoldRow id="botRoutines" title="Routines" ready={(next) => { api = next; }} />);
  const details = host.querySelector('details.bp-frow')!;
  expect(api!.el).toBe(details);
  expect(details.id).toBe('botRoutines');
  expect(details.querySelector('summary > svg.bp-frow-cv path')!.getAttribute('d')).toBe('M9 6l6 6-6 6');
  expect(details.querySelector('.bp-frow-t')!.textContent).toBe('Routines');
  expect(api!.body).toBe(details.querySelector('.bp-frow-body'));
  api!.setValue('3');
  expect(details.querySelector('.bp-frow-v')!.textContent).toBe('3');
  api!.setValue(null);
  expect(details.querySelector('.bp-frow-v')!.textContent).toBe('');
});
