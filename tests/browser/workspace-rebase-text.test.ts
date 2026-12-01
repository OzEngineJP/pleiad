import { expect, test } from 'vitest';
import { rebaseText } from '../../web/ui/workspace-pages/model';

// rebaseText(base, mine, theirs): the text the person typed (mine) moved across what others changed since base (theirs).
// These ran in tests/unit/plus-workspace-live.mjs, which imported model.ts straight from Node; Node 22.16 cannot load .ts, so they live here.

test('same paragraph: the typing moves by the characters others added before it', () => {
  expect(rebaseText('abc', 'abcX', 'Yabc')).toBe('YabcX');
  expect(rebaseText('abc', 'aXbc', 'abcY')).toBe('aXbcY');
});

test('both add at the same place: the other side comes first, so both screens end in the same order', () => {
  expect(rebaseText('ab', 'abX', 'abY')).toBe('abYX');
});

test('a deletion inside a range the other side already deleted is not deleted twice', () => {
  expect(rebaseText('abcdef', 'abef', 'abf')).toBe('abf');
});

test('nothing done by the other side keeps mine; nothing done by me keeps theirs', () => {
  expect(rebaseText('x', 'xy', 'x')).toBe('xy');
  expect(rebaseText('x', 'x', 'xz')).toBe('xz');
});

test('does not split a surrogate pair (emoji)', () => {
  expect(rebaseText('😀', '😀a', 'b😀')).toBe('b😀a');
});
