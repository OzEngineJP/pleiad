// @vitest-environment jsdom
// 接続先のカード（web/ui/agents/ConnCard.tsx）のログアウトまわり。旧 tests/unit/conn-card-logout.mjs（web/conn-card.mjs）の期待を同じに移した:
//   - 押した操作の失敗は、押したカードの中に赤の一文（.mp-state[role=alert]）で出す
//   - 外す前の確かめ（ConnConfirm）は、渡した文で確かめられる。渡さなければ今までの削除の文。Esc は［やめる］と同じ
//   - 確かめを挟むのは印 logoutConfirm を持つエージェントだけ（Antigravity）
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConnCard, ConnConfirm } from '../../web/ui/agents/ConnCard';
import { AGENTS, agentPresentation } from '../../core/backends/agents.mjs';

// jsdom では辞書（web/locales）を読めないので、鍵をそのまま並べる
vi.mock('../../web/i18n.mjs', () => ({
  t: (key: string, values: Record<string, string> = {}) => Object.keys(values).length ? `${key} ${JSON.stringify(values)}` : key,
}));

afterEach(() => cleanup());

test('a failure sentence shows inside the card, after the status line, and only when there is one', () => {
  const { container, rerender } = render(<ConnCard name="CLI のログイン" status="ログイン済み"
    actions={[{ label: 'ログアウト', act: 'logout', onClick: () => {} }]} note="ログアウトできませんでした: agy がログアウトを受け付けませんでした" />);
  const note = container.querySelector('[role="alert"]') as HTMLElement;
  expect(note.tagName).toBe('P');
  expect(note.classList.contains('mp-state')).toBe(true);
  expect(note.textContent).toBe('ログアウトできませんでした: agy がログアウトを受け付けませんでした');
  expect(container.querySelector('.mp-card')!.lastElementChild).toBe(note);
  rerender(<ConnCard name="CLI のログイン" status="ログイン済み" />);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test('the confirmation asks with the given sentence, its buttons call back, and Escape is the same as cancel', () => {
  let no = 0, yes = 0;
  const text = 'Antigravity からログアウトしますか？';
  const { container } = render(<ConnConfirm text={text} yesLabel="conn.logout" onNo={() => { no++; }} onYes={() => { yes++; }} />);
  expect(container.querySelector('p')!.textContent).toBe(text);
  const noBtn = container.querySelector('[data-confirm="no"]') as HTMLElement, yesBtn = container.querySelector('[data-confirm="yes"]') as HTMLElement;
  expect(noBtn.textContent).toBe('conn.cancel');
  expect(yesBtn.textContent).toBe('conn.logout');
  expect(yesBtn.classList.contains('danger')).toBe(true);
  fireEvent.click(noBtn);
  expect([no, yes]).toEqual([1, 0]);
  fireEvent.click(yesBtn);
  expect(yes).toBe(1);
  const box = container.querySelector('.mp-confirm') as HTMLElement;
  const esc = fireEvent.keyDown(box, { key: 'Escape' });
  expect(no).toBe(2);
  expect(esc).toBe(false);   // preventDefault された
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(no).toBe(2);
});

test('without a sentence the confirmation is the delete one, with the key note when asked', () => {
  const { container } = render(<ConnConfirm name="仕事" withKey onNo={() => {}} onYes={() => {}} />);
  expect(container.querySelector('p')!.textContent).toBe(`conn.confirmDelete ${JSON.stringify({ name: '仕事' })}conn.keyAlsoDeleted`);
  expect(container.querySelector('[data-confirm="yes"]')!.textContent).toBe('conn.delete');
});

test('only agents with the logoutConfirm mark confirm a logout (Antigravity), not by id', () => {
  for (const id of ['claude', 'codex', 'grok']) {
    expect((AGENTS as any)[id].logoutConfirm).toBeNull();
    expect((agentPresentation as any)(id).logoutConfirm).toBeNull();
  }
  expect((agentPresentation as any)('antigravity').logoutConfirm).toBe('conn.logoutConfirm.antigravity');
});
