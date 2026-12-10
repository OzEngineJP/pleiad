// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { createRangeField, formatTokens, parseTokens } from '../../web/controls/range-field.mjs';

const TICKS = [100_000, 200_000, 400_000];
const messages = {
  invalid: ({ min, max }: { min: string; max: string }) => `invalid ${min}-${max}`,
  clamped: ({ value }: { value: string }) => `clamped ${value}`,
};

function make(options: Record<string, unknown> = {}) {
  const onCommit = vi.fn();
  const field = createRangeField({ label: 'Context', numLabel: 'Context (tokens)', min: 70_000, max: 1_000_000, ticks: TICKS,
    defaultValue: 1_000_000, emptyText: 'auto', defaultMark: ' (default)', messages, onCommit, ...options });
  document.body.append(field.el);
  const track = field.el.querySelector<HTMLElement>('[role="slider"]')!;
  const num = field.el.querySelector<HTMLInputElement>('input')!;
  const status = field.el.querySelector<HTMLElement>('[role="status"]')!;
  return { field, track, num, status, onCommit };
}
const key = (track: HTMLElement, k: string, shiftKey = false) => track.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true, cancelable: true }));
const type = (num: HTMLInputElement, text: string) => { num.focus(); num.value = text; num.blur(); };

test('formatTokens and parseTokens round-trip the short forms', () => {
  expect(formatTokens(200_000)).toBe('200k');
  expect(formatTokens(1_000_000)).toBe('1M');
  expect(formatTokens(187_500)).toBe('187.5k');
  expect(formatTokens(123_456)).toBe('123,456');
  for (const text of ['200000', '200,000', '200k', '200K', '0.2M', ' 2_00_000 ']) expect(parseTokens(text), text).toBe(200_000);
  expect(parseTokens('1M')).toBe(1_000_000);
  for (const text of ['', 'abc', '12k3', '-5', '1.5']) expect(Number.isNaN(parseTokens(text)), text).toBe(true);
});

test('the bar is a slider with a spoken value, and the number is an input with its own name', () => {
  const { field, track, num, status } = make();
  expect(track.getAttribute('aria-label')).toBe('Context');
  expect(track.getAttribute('aria-valuemin')).toBe('70000');
  expect(track.getAttribute('aria-valuemax')).toBe('1000000');
  expect(track.getAttribute('aria-valuetext')).toBe('1M (default)');
  expect(num.getAttribute('aria-label')).toBe('Context (tokens)');
  expect(num.inputMode).toBe('numeric');
  expect(status.getAttribute('role')).toBe('status');
  field.set(300_000);
  expect(track.getAttribute('aria-valuetext')).toBe('300k');
  expect(num.value).toBe('300k');
});

test('with nothing selected and no default the bar reads as empty', () => {
  const { track, field } = make({ defaultValue: null });
  expect(track.getAttribute('aria-valuetext')).toBe('auto');
  expect(field.el.classList.contains('is-empty')).toBe(true);
});

test('typing commits on blur, parses short forms, and a value equal to the default goes back to unselected', () => {
  const { num, onCommit, field } = make();
  type(num, '200,000');
  expect(onCommit).toHaveBeenLastCalledWith(200_000, { note: '' });
  type(num, '0.3M');
  expect(onCommit).toHaveBeenLastCalledWith(300_000, { note: '' });
  type(num, '1000000');
  expect(onCommit).toHaveBeenLastCalledWith(null, { note: '' });
  expect(field.value()).toBeNull();
});

test('an out-of-range number is clamped to the nearer end, committed, and noted in one line', () => {
  const { num, onCommit, status } = make();
  type(num, '10');
  expect(onCommit).toHaveBeenLastCalledWith(70_000, { note: 'clamped 70k' });
  expect(status.textContent).toBe('clamped 70k');
  type(num, '5M');
  expect(onCommit).toHaveBeenLastCalledWith(null, { note: 'clamped 1M' });   // 上端は既定と同じなので「選んでいない」に戻る
  expect(status.textContent).toBe('clamped 1M');
});

test('non-numeric text is not committed: it reverts and says why', () => {
  const { num, onCommit, status, field } = make();
  field.set(300_000);
  type(num, 'lots');
  expect(onCommit).not.toHaveBeenCalled();
  expect(num.value).toBe('300k');
  expect(status.textContent).toBe('invalid 70k-1M');
  expect(field.value()).toBe(300_000);
});

test('clearing the text and leaving returns to unselected; Escape reverts without committing', () => {
  const { num, onCommit, field } = make();
  field.set(300_000);
  num.focus(); num.value = '999k';
  num.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  expect(onCommit).not.toHaveBeenCalled();
  expect(num.value).toBe('300k');
  type(num, '');
  expect(onCommit).toHaveBeenLastCalledWith(null, { note: '' });
  expect(field.value()).toBeNull();
});

test('Enter in the text commits (by leaving the field)', () => {
  const { num, onCommit } = make();
  num.focus(); num.value = '250k';
  num.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  expect(onCommit).toHaveBeenLastCalledWith(250_000, { note: '' });
});

test('arrow keys move by 1,000 (Shift: 10,000), PageUp/PageDown jump to ticks, Home/End go to the ends', () => {
  const { track, onCommit } = make({ defaultValue: null });
  const last = () => onCommit.mock.calls.at(-1)![0];
  key(track, 'Home'); expect(last()).toBe(70_000);
  key(track, 'ArrowRight'); expect(last()).toBe(71_000);
  key(track, 'ArrowRight', true); expect(last()).toBe(80_000);
  key(track, 'ArrowLeft'); expect(last()).toBe(79_000);
  key(track, 'PageUp'); expect(last()).toBe(100_000);
  key(track, 'PageUp'); expect(last()).toBe(200_000);
  key(track, 'PageUp'); key(track, 'PageUp'); expect(last()).toBe(1_000_000);
  key(track, 'PageDown'); expect(last()).toBe(400_000);
  key(track, 'End'); expect(last()).toBe(1_000_000);
  key(track, 'Home'); key(track, 'ArrowLeft'); expect(last()).toBe(70_000);   // 下端より下へは行かない
});

test('the keys ignore the up and down arrows so the surrounding rows can use them', () => {
  const { track, onCommit } = make();
  expect(key(track, 'ArrowUp')).toBe(true);   // preventDefault されない
  expect(key(track, 'ArrowDown')).toBe(true);
  expect(onCommit).not.toHaveBeenCalled();
});

function dragTo(track: HTMLElement, field: { el: HTMLElement }, at: number) {
  const rail = field.el.querySelector<HTMLElement>('.ui-range-rail')!;
  rail.getBoundingClientRect = () => ({ left: 0, width: 1000, right: 1000, top: 0, bottom: 4, height: 4, x: 0, y: 0, toJSON() {} }) as DOMRect;
  const fire = (type: string, x: number) => track.dispatchEvent(Object.assign(new MouseEvent(type, { clientX: x, button: 0, bubbles: true }), { pointerId: 1 }));
  fire('pointerdown', at); fire('pointermove', at); fire('pointerup', at);
}

test('dragging snaps to a tick or the default dot within 6px and only commits on release', () => {
  const { track, field, onCommit } = make({ defaultValue: 150_000 });
  // 対数目盛り: 70k〜1M を 1000px に。200k の位置 = ln(200/70)/ln(1000/70) * 1000
  const px = (v: number) => (Math.log(v / 70_000) / Math.log(1_000_000 / 70_000)) * 1000;
  dragTo(track, field, px(200_000) + 5);
  expect(onCommit).toHaveBeenLastCalledWith(200_000, { note: '' });
  dragTo(track, field, px(150_000) - 4);
  expect(onCommit).toHaveBeenLastCalledWith(null, { note: '' });   // 既定の点に吸い付く = 選んでいない
  dragTo(track, field, px(300_000));
  const v = onCommit.mock.calls.at(-1)![0] as number;
  expect(v % 1000).toBe(0);
  expect(Math.abs(v - 300_000)).toBeLessThan(20_000);
});

test('a disabled field takes no keys and cannot be tabbed to', () => {
  const { track, num, onCommit } = make({ disabled: true });
  key(track, 'End');
  expect(onCommit).not.toHaveBeenCalled();
  expect(track.getAttribute('aria-disabled')).toBe('true');
  expect(track.hasAttribute('tabindex')).toBe(false);
  expect(num.disabled).toBe(true);
});

test('setRange keeps the chosen value but clamps what is shown', () => {
  const { field, track } = make({ defaultValue: null });
  field.set(900_000);
  field.setRange(70_000, 400_000, TICKS);
  expect(track.getAttribute('aria-valuemax')).toBe('400000');
  expect(field.value()).toBe(900_000);
  expect(track.getAttribute('aria-valuetext')).toBe('400k');
});
