import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('Vitest の起動時にも製品コードの直接読み取りを止める', () => {
  expect(() => readFileSync('core/test-guard.mjs', 'utf8')).toThrowError(
    expect.objectContaining({ code: 'TEST_SOURCE_READ' }),
  );
});
