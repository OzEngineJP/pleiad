// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { act } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useState } from 'react';
import { Menu } from '../../web/ui/components/Menu';
import { Popover } from '../../web/ui/components/Popover';
import { createMenuPresentation } from '../../web/ui/components/MessageOverlays';
import { copyIcon, replyIcon, REPLY_PATH } from '../../web/icons.mjs';
import { selectableText } from '../../web/text-copy.mjs';

afterEach(cleanup);

test.each(['escape', 'outside'])('only the front surface closes on %s and restores focus', gesture => {
  function Example() {
    const [parent, setParent] = useState(false);
    const [child, setChild] = useState(false);
    return <>
      <button onClick={() => setParent(true)}>Parent opener</button>
      {parent && <Popover label="Parent" anchor={{ x: 0, y: 0 }} onClose={() => setParent(false)}>
        <button onClick={() => setChild(true)}>Child opener</button>
        {child && <Menu label="Child" anchor={{ x: 0, y: 0 }} onClose={() => setChild(false)}
          items={[{ label: 'Action' }]} />}
      </Popover>}
    </>;
  }
  render(<Example />);
  function open(name: string) {
    const opener = screen.getByRole('button', { name });
    opener.focus();
    fireEvent.click(opener);
    return opener;
  }
  const parent = open('Parent opener');
  const child = open('Child opener');
  expect(document.activeElement).toBe(screen.getByRole('menuitem'));
  function dismiss() {
    if (gesture === 'escape') fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    else {
      fireEvent.pointerDown(document.body);
      fireEvent.pointerUp(document.body);
      fireEvent.click(document.body);
    }
  }
  dismiss();
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(child);
  dismiss();
  expect(screen.queryByRole('region')).toBeNull();
  expect(document.activeElement).toBe(parent);
});

const menuRoot = () => createRoot(document.createDocumentFragment());
const opened: ReturnType<typeof createMenuPresentation>[] = [];
afterEach(() => { act(() => { opened.splice(0).forEach(menu => menu.close()); }); });
function presentation() {
  const menu = createMenuPresentation(menuRoot);
  opened.push(menu);
  return menu;
}
// A real press is pointerdown, pointerup, then click; a dismissed press swallows that click.
function press(target: Element) {
  fireEvent.pointerDown(target);
  fireEvent.pointerUp(target);
  fireEvent.click(target);
}

test('a menu draws the shared icon of each item, and of the tool buttons, in the icon slot', () => {
  render(<Menu anchor={{ x: 0, y: 0 }} onClose={() => {}} items={[
    { label: 'Reply', icon: replyIcon },
    { label: 'Plain' },
    { tools: [{ label: 'Copy tool', icon: copyIcon }] },
  ]} />);
  const drawn = screen.getByRole('menuitem', { name: 'Reply' }).querySelector('svg.i');
  expect(drawn?.getAttribute('viewBox')).toBe('0 0 24 24');
  expect(drawn?.querySelector('path')?.getAttribute('d')).toBe(REPLY_PATH);
  expect(screen.getByRole('menuitem', { name: 'Reply' }).textContent).toBe('Reply');
  expect(screen.getByRole('menuitem', { name: 'Plain' }).querySelector('svg')).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Copy tool' }).querySelectorAll('svg.i path')).toHaveLength(2);
});

function post() {
  render(<div data-testid="post" tabIndex={-1}><p>Message text</p><button>Inner button</button></div>);
  const element = screen.getByTestId('post');
  element.focus();
  return element;
}
const rows = [{ label: 'Reply', icon: replyIcon }];

test('a menu opened from a focused container closes when the container is pressed outside the menu', () => {
  const container = post();
  const menu = presentation();
  act(() => { menu.open(10, 10, rows); });
  expect(screen.getByRole('menu')).toBeTruthy();
  press(screen.getByText('Message text'));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(container);
});

test.each([
  ['the page body', () => document.body],
  ['an unrelated control', () => screen.getByRole('button', { name: 'Outside control' })],
])('a menu opened without an opener closes on a press on %s', (_, target) => {
  render(<button>Outside control</button>);
  post();
  const menu = presentation();
  act(() => { menu.open(10, 10, rows); });
  press(target());
  expect(screen.queryByRole('menu')).toBeNull();
});

test('a menu closes on Escape and gives focus back to the element that had it', () => {
  const container = post();
  const menu = presentation();
  act(() => { menu.open(10, 10, rows); });
  expect(screen.getByRole('menu')).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(container);
});

test('pressing inside the menu or on the named opener does not dismiss it', () => {
  render(<button>Named opener</button>);
  const opener = screen.getByRole('button', { name: 'Named opener' });
  const menu = presentation();
  act(() => { menu.open(10, 10, rows, undefined, { opener }); });
  press(opener);
  expect(screen.getByRole('menu')).toBeTruthy();
  fireEvent.pointerDown(screen.getByRole('menuitem', { name: 'Reply' }));
  expect(screen.getByRole('menu')).toBeTruthy();
  press(document.body);
  expect(screen.queryByRole('menu')).toBeNull();
});

test('a container named as the opener gets focus back but does not keep the menu open when pressed', () => {
  const container = post();
  const menu = presentation();
  // The sidebar names the focused row (or the whole list) as the opener so focus can return to it.
  act(() => { menu.open(10, 10, rows, undefined, { opener: () => container }); });
  expect(screen.getByRole('menu')).toBeTruthy();
  press(screen.getByText('Message text'));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(container);
});

test('menu actions preserve an open child across a rename and return focus to the current opener', async () => {
  render(<><button>Original opener</button><button>Current opener</button></>);
  const original = screen.getByRole('button', { name: 'Original opener' });
  const current = screen.getByRole('button', { name: 'Current opener' });
  let opener = original;
  let moves = 0;
  const menu = createMenuPresentation(() => createRoot(document.createDocumentFragment()));
  let update: ReturnType<typeof menu.open>;
  const rows = () => [{ label: 'Disabled', disabled: true }, {
    key: 'section', label: `Section ${moves}`, action: { label: `Actions ${moves}`, sub: () => [{
      label: 'Move', keepOpen: true, onClick: () => { moves++; opener = current; update(rows()); },
    }] },
  }, { label: 'End' }];
  act(() => { update = menu.open(20, 30, rows(), undefined, { opener: () => opener }); });
  const section = screen.getByRole('menuitem', { name: 'Section 0' });
  expect(document.activeElement).toBe(section);
  fireEvent.keyDown(section, { key: 'End' });
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'End' }));
  fireEvent.keyDown(document.activeElement!, { key: 'Home' });
  fireEvent.keyDown(section, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Actions 0' }));
  await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' }); });
  const move = screen.getByRole('menuitem', { name: 'Move' });
  expect(document.activeElement).toBe(move);
  fireEvent.click(move);
  fireEvent.click(move);
  expect(screen.getByRole('menuitem', { name: 'Actions 2' }).getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(move);
  fireEvent.keyDown(move, { key: 'Escape' });
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Actions 2' }));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(document.activeElement).toBe(current);
});

const copyLabels = { loading: '', input: 'Input', copied: 'Copied', copyFailed: 'Copy failed' };
function sheet(items: Parameters<ReturnType<typeof createMenuPresentation>['open']>[2], opts: { onClose?: () => void } = {}) {
  const menu = createMenuPresentation(menuRoot, undefined, copyLabels);
  opened.push(menu);
  act(() => { menu.open(0, 0, items, undefined, { sheet: true, ...opts }); });
  return menu;
}

test('a copy item shows its ✓ and closes the menu only after the copy succeeded', async () => {
  let settle!: (copied: boolean) => void;
  const onClose = vi.fn();
  sheet([{ label: 'Copy', confirm: true, onClick: () => new Promise<boolean>(resolve => { settle = resolve; }) }], { onClose });
  const row = screen.getByRole('menuitem', { name: 'Copy' });
  fireEvent.click(row);
  expect(row.classList.contains('done')).toBe(false);
  await act(async () => settle(true));
  expect(row.classList.contains('done')).toBe(true);
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull(), { timeout: 2_000 });
  expect(onClose).toHaveBeenCalledOnce();
});

test.each([['answers false', async () => false], ['throws', async () => { throw new Error('denied'); }]])(
  'a copy item that %s says so on the row, keeps the menu open, and can be pressed again', async (_name, denied) => {
    const copy = vi.fn<() => Promise<boolean>>().mockImplementationOnce(denied).mockImplementation(async () => true);
    sheet([{ label: 'Copy', confirm: true, onClick: copy }]);
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Copy' })); });
    const row = screen.getByRole('menuitem', { name: 'Copy failed' });
    expect(row.classList.contains('done')).toBe(false);
    expect(row.querySelector('[aria-live]')?.textContent).toBe('Copy failed');
    await new Promise(resolve => setTimeout(resolve, 700));
    expect(row.isConnected).toBe(true);
    await act(async () => { fireEvent.click(row); });
    expect(screen.getByRole('menuitem', { name: 'Copy' }).classList.contains('done')).toBe(true);
  });

test('a menu dismissed while a copy is pending does not close the menu opened after it', async () => {
  let settle!: (copied: boolean) => void;
  const menu = sheet([{ label: 'Copy', confirm: true, onClick: () => new Promise<boolean>(resolve => { settle = resolve; }) }]);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy' }));
  act(() => { menu.open(0, 0, [{ label: 'Next' }]); });
  await act(async () => settle(true));
  await new Promise(resolve => setTimeout(resolve, 700));
  expect(screen.getByRole('menuitem', { name: 'Next' })).toBeTruthy();
});

function message() {
  const body = document.createElement('div');
  body.className = 'post-body body preview cut';
  body.id = 'message';
  body.dataset.raw = 'raw';
  body.innerHTML = `<h2 id="top">Heading</h2>
    <p>Before <a href="https://example.com/" data-file-path="C:/a.txt" title="hint">a link</a> <span class="mention" data-bot="owl">@Owl</span> after</p>
    <div class="table-wrap" tabindex="0"><table><tbody><tr><td colspan="2">cell</td></tr></tbody></table></div>
    <div class="code-block"><div class="code-actions"><span class="code-lang">js</span><md-code-copy></md-code-copy></div><pre><code>const a = 1;</code></pre></div>
    <md-mermaid><div class="code-block md-mermaid-ready"><div class="code-actions"></div><pre hidden><code>graph TD</code></pre><div class="figure"><svg id="fig"></svg></div></div></md-mermaid>
    <div class="msg-atts"><button class="msg-att-zoom"><img src="data:," alt="photo"></button></div>
    <div class="msg-refs"><msg-ref-card>quoted</msg-ref-card></div>
    <div class="fold-rest"><p>folded away</p></div><history-fold-controls class="fold-controls"><button>More</button></history-fold-controls>`;
  document.body.append(body);
  return body;
}
function openText(onClose?: () => void) {
  const body = message();
  const menu = sheet([{ label: 'Select text', text: () => ({ bodies: [body] }) }], { onClose });
  fireEvent.click(screen.getByRole('menuitem', { name: 'Select text' }));
  return { body, menu, dialog: screen.getByRole('dialog', { name: 'Select text' }) };
}

test('selecting text swaps the menu for a sheet with an inert copy of the message', () => {
  const onClose = vi.fn();
  const { body, dialog } = openText(onClose);
  expect(screen.queryByRole('menu')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();   // the message stays marked while the sheet is open
  expect(dialog.classList.contains('menu-sheet')).toBe(true);
  expect(dialog.querySelector('.sheet-grab')).not.toBeNull();
  const text = dialog.querySelector('.text-sheet-body')!;
  expect(text.textContent!.replace(/\s+/g, ' ').trim()).toBe('Heading Before a link @Owl after cell const a = 1; graph TD folded away');
  const all = [...text.querySelectorAll('*'), text];
  expect(all.flatMap(node => [...node.attributes].map(attribute => attribute.name)).filter(name => !['class', 'style', 'colspan'].includes(name))).toEqual([]);
  expect(all.filter(node => node.localName.includes('-') || node.matches('a, button, img, .preview, .fold-rest, .msg-refs'))).toEqual([]);
  // A reply that keeps streaming, or a repaint of the thread, does not reach the copy.
  body.replaceChildren('repainted');
  expect(text.textContent).toContain('Before a link');
  body.remove();
});

test('the pressed place in a folded message is measured against its whole text', () => {
  document.body.innerHTML = '<article><div class="body"><p>先頭</p><div class="fold-rest"><p>続き</p></div></div></article>';
  const body = document.querySelector<HTMLElement>('.body')!;
  const rest = body.querySelector<HTMLElement>('.fold-rest')!;
  body.getBoundingClientRect = () => new DOMRect(0, 100, 300, 200);
  Object.defineProperties(rest, { scrollHeight: { value: 1856 }, clientHeight: { value: 56 } });
  expect(selectableText([body.closest('article')!], '.body', 200)?.at).toEqual({ index: 0, ratio: 100 / 2000 });
});

test('everything outside the text sheet is out of reach while it is open', () => {
  const aside = document.body.appendChild(document.createElement('aside'));
  const covered = document.body.appendChild(document.createElement('div'));
  covered.inert = true;   // a page that something else covers stays covered
  const { body, dialog } = openText();
  expect([body.inert, aside.inert, covered.inert]).toEqual([true, true, true]);
  for (let node: HTMLElement | null = dialog; node; node = node.parentElement) expect(node.inert).toBeFalsy();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect([body.inert, aside.inert, covered.inert]).toEqual([false, false, true]);
  for (const node of [aside, covered, body]) node.remove();
});

test('copying in the text sheet clears the selection, says so, and closes the sheet', async () => {
  const onClose = vi.fn();
  const { body, dialog } = openText(onClose);
  const text = dialog.querySelector('.text-sheet-body')!;
  fireEvent.copy(text);   // nothing is selected, so nothing was copied
  expect(dialog.textContent).not.toContain('Copied');
  getSelection()!.selectAllChildren(text.querySelector('p')!);
  await act(async () => { fireEvent.copy(text); });
  expect(screen.getByRole('status').textContent).toBe('Copied');
  await waitFor(() => expect(String(getSelection())).toBe(''));
  expect(dialog.isConnected).toBe(true);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 2_000 });
  expect(onClose).toHaveBeenCalledOnce();
  body.remove();
});

test.each(['escape', 'outside', 'grab'])('the text sheet closes on %s, and pressing inside it does not', gesture => {
  const { body, dialog } = openText();
  const text = dialog.querySelector('.text-sheet-body')!;
  fireEvent.pointerDown(text); fireEvent.pointerUp(text); fireEvent.click(text);
  expect(dialog.isConnected).toBe(true);
  if (gesture === 'escape') fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  else if (gesture === 'outside') { fireEvent.pointerDown(document.body); fireEvent.pointerUp(document.body); fireEvent.click(document.body); }
  else {
    const grab = dialog.querySelector('.sheet-grab-zone')!;
    fireEvent(grab, new MouseEvent('pointerdown', { bubbles: true, clientY: 100 }));
    fireEvent(grab, new MouseEvent('pointermove', { clientY: 200 }));
    fireEvent(grab, new MouseEvent('pointerup', { clientY: 200 }));
  }
  expect(screen.queryByRole('dialog')).toBeNull();
  body.remove();
});
