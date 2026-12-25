// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';

vi.mock('../../web/i18n.mjs', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  t: (key: string, args?: Record<string, unknown>) => args ? `${key}:${Object.values(args).join('|')}` : key,
}));

import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { BotFace } from '../../web/ui/channels/BotFace';
import { mountMentionList } from '../../web/ui/channels/MentionList';
import { createNextActions } from '../../web/ui/channels/NextActions';
import { botIcon } from '../../web/channels/bot-icon.mjs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
Object.defineProperty(window, 'matchMedia', { value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), configurable: true });

const hosts: HTMLElement[] = [];
afterEach(() => { for (const host of hosts.splice(0)) host.remove(); });
function place() {
  const host = document.createElement('div');
  document.body.append(host);
  hosts.push(host);
  return host;
}

test('BotFace draws the same DOM as botIcon for every size', () => {
  for (const [bot, className, variant] of [[{ color: 3 }, 'mention-av', null], [{ color: 9 }, 'ch-next-bot', null], [{ color: 2 }, 'x', 20], [{}, undefined, 16]] as const) {
    const host = place();
    flushSync(() => createRoot(host).render(<BotFace bot={bot} className={className} variant={variant} />));
    const legacy = (botIcon as (...args: unknown[]) => HTMLElement)(bot, className, variant);
    expect(host.innerHTML).toBe(legacy.outerHTML);
  }
});

function mention(text: string, candidates: object[]) {
  const host = place();
  const box = place();
  box.className = 'cbox';
  const input = document.createElement('textarea');
  box.append(input);
  const { list, attach } = mountMentionList(createRoot(host), { id: 'thMentions', label: 'label' });
  const onChange = vi.fn();
  const api = attach({ input, candidates: () => candidates as never, idPrefix: 'th-mention', onChange });
  input.value = text;
  input.setSelectionRange(text.length, text.length);
  input.dispatchEvent(new Event('input'));
  return { list, box, input, api, onChange };
}
const key = (name: string) => new KeyboardEvent('keydown', { key: name, cancelable: true });
const people = [
  { id: 'b1', name: 'Atlas', icon: 'A', color: 4, backend: null },
  { id: 'b2', name: 'Mira', icon: 'M', color: 2, hint: 'hint' },
  { id: 'you', name: 'あなた', icon: 'あ', you: true },
];

test('the @ list keeps the original DOM: head, options, bot colour bar, avatar, hint', () => {
  const { list, input } = mention('hi @', people);
  expect(list.hidden).toBe(false);
  expect(input.getAttribute('aria-activedescendant')).toBe('th-mention-option-0');
  expect(list.getAttribute('role')).toBe('listbox');
  const head = list.firstElementChild!;
  expect(head.outerHTML).toBe('<li class="head" role="presentation">channels:feed.mention.head</li>');
  const items = [...list.querySelectorAll('li.it')];
  expect(items.map((li) => li.id)).toEqual(['th-mention-option-0', 'th-mention-option-1', 'th-mention-option-2']);
  expect(items[0].className).toBe('it on');
  expect(items[0].getAttribute('aria-selected')).toBe('true');
  expect(items[1].getAttribute('aria-selected')).toBe('false');
  expect((items[0] as HTMLElement).dataset.bot).toBe('1');
  expect((items[0] as HTMLElement).style.getPropertyValue('--bot-color')).toBe('var(--bc4)');
  // アバターは li の直下（旧 CSS の li.it > .mention-av に依る）
  expect(items[0].firstElementChild!.className).toBe('mention-av bot-face-icon');
  expect(items[0].firstElementChild!.getAttribute('aria-hidden')).toBe('true');
  expect(items[2].firstElementChild!.outerHTML).toBe('<span class="mention-av you" aria-hidden="true">あ</span>');
  expect((items[2] as HTMLElement).dataset.bot).toBeUndefined();
  expect(items[1].querySelector('.hint')!.textContent).toBe('hint');
  expect(items[1].querySelector('.lbl')!.textContent).toBe('Mira');
});

test('the @ list follows the expanding composer before the resize callback returns', () => {
  const callbacks = new Map<Element, () => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: () => void) {}
    observe(target: Element) { callbacks.set(target, this.callback); }
    disconnect() { callbacks.clear(); }
  });
  try {
    const { list, box, api } = mention('@', people);
    expect(callbacks.has(box)).toBe(true);
    box.getBoundingClientRect = () => new DOMRect(7.4375, 653.5, 345, 80);
    callbacks.get(box)?.();
    expect(list.style.left).toBe('7.4375px');
    expect(list.style.bottom).toBe(`${window.innerHeight - 653.5 + 6}px`);
    api.close();
  } finally { vi.unstubAllGlobals(); }
});

test('arrows wrap, Enter inserts @name and closes, Escape closes, other keys pass', () => {
  const { list, input, api, onChange } = mention('hi @', people);
  expect(api.keydown(key('ArrowUp'))).toBe(true);
  expect(list.querySelector('li.on')!.id).toBe('th-mention-option-2');
  expect(input.getAttribute('aria-activedescendant')).toBe('th-mention-option-2');
  expect(api.keydown(key('ArrowDown'))).toBe(true);
  expect(list.querySelector('li.on')!.id).toBe('th-mention-option-0');
  expect(api.keydown(key('a'))).toBe(false);
  expect(api.keydown(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }))).toBe(false);
  api.keydown(key('ArrowDown'));
  expect(api.keydown(key('Enter'))).toBe(true);
  expect(input.value).toBe('hi @Mira ');
  expect(list.hidden).toBe(true);
  expect(list.children).toHaveLength(0);
  expect(input.hasAttribute('aria-activedescendant')).toBe(false);
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(api.keydown(key('Enter'))).toBe(false);

  input.value = '@';
  input.setSelectionRange(1, 1);
  input.dispatchEvent(new Event('input'));
  expect(list.hidden).toBe(false);
  expect(api.keydown(key('Escape'))).toBe(true);
  expect(list.hidden).toBe(true);
});

test('mousedown on an option commits it without taking focus from the input', () => {
  const { list, input } = mention('@', people);
  const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  list.querySelectorAll('li.it')[1].dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(input.value).toBe('@Mira ');
  expect(list.hidden).toBe(true);
});

test('typing narrows the list and no match closes it', () => {
  const { list, input } = mention('@mi', people);
  expect([...list.querySelectorAll('li.it .lbl')].map((n) => n.textContent)).toEqual(['Mira']);
  input.value = '@zzz';
  input.setSelectionRange(4, 4);
  input.dispatchEvent(new Event('input'));
  expect(list.hidden).toBe(true);
});

test('next actions: the bot of a direct message is not mentioned, another bot is', async () => {
  for (const [botId, expected] of [['a', 'first'], ['b', '@Mira first']] as const) {
    const parent = place();
    const box = place();
    parent.append(box);
    const input = document.createElement('textarea');
    input.id = 'thPrompt';
    box.append(input);
    const bots: Record<string, object> = { a: { name: 'Atlas', color: 1 }, b: { name: 'Mira', color: 2 } };
    const suggestions = [{ id: 's1', botId, action: 'one', text: 'first', expiresAt: Date.now() + 60000 }];
    const next = createNextActions({
      createRoot, strip: document.createElement('div'), host: { state: {}, invoke: async (_op: string, args: { consumeId?: string }) => (args.consumeId ? { consumed: true, suggestions: [] } : { suggestions }) } as never, input, box,
      scope: () => ({ channelId: 'c', threadId: 't', toBot: 'a' }), botOf: (id: string) => bots[id] as never, blocked: () => false,
    });
    await next.load();
    parent.querySelector<HTMLButtonElement>('button.ch-next-primary')!.click();
    await vi.waitFor(() => expect(input.value).toBe(expected));
    next.destroy();
  }
});

test('next actions: strip keeps its DOM, shows the first suggestion and lets another one be chosen', async () => {
  const box = place();
  const parent = place();
  parent.append(box);
  const input = document.createElement('textarea');
  input.id = 'thPrompt';
  box.append(input);
  const bots: Record<string, object> = { a: { name: 'Atlas', color: 1 }, b: { name: 'Mira', color: 2 } };
  const suggestions = [
    { id: 's1', botId: 'a', action: 'one', text: 'first', expiresAt: Date.now() + 60000 },
    { id: 's2', botId: 'b', action: 'two', text: 'second', expiresAt: Date.now() + 60000 },
  ];
  const next = createNextActions({
    createRoot, strip: document.createElement('div'), host: { state: {}, invoke: async () => ({ suggestions }) } as never, input, box,
    scope: () => ({ channelId: 'c', threadId: null }), botOf: (id: string) => bots[id] as never, blocked: () => false,
  });
  const strip = parent.querySelector<HTMLElement>('.ch-next-actions')!;
  expect(strip.nextElementSibling).toBe(box);
  expect(strip.hidden).toBe(true);
  await next.load();
  expect(strip.hidden).toBe(false);
  const primary = strip.querySelector<HTMLButtonElement>('button.ch-next-primary')!;
  const more = strip.querySelector<HTMLButtonElement>('button.ch-next-more')!;
  expect(primary.hidden).toBe(false);
  expect(primary.title).toBe('channels:nextActions.action:Atlas|one');
  expect([...primary.children].map((n) => n.getAttribute('class'))).toEqual(['ch-next-bot bot-face-icon', 'ch-next-text', 'i']);
  expect(more.textContent).toBe('channels:nextActions.more:1');
  expect(more.getAttribute('aria-controls')).toBe('thPrompt-next-actions');
  expect(more.getAttribute('aria-expanded')).toBe('false');
  const choices = strip.querySelector<HTMLElement>('.ch-next-choices')!;
  expect(choices.hidden).toBe(true);
  more.click();
  expect(more.getAttribute('aria-expanded')).toBe('true');
  expect(choices.hidden).toBe(false);
  const choice = choices.querySelector<HTMLButtonElement>('button.ch-next-choice')!;
  expect(choice.title).toBe('channels:nextActions.action:Mira|two');
  choice.click();
  expect(primary.title).toBe('channels:nextActions.action:Mira|two');
  expect(choices.hidden).toBe(true);
  next.destroy();
  expect(parent.querySelector('.ch-next-actions')).toBeNull();
});
