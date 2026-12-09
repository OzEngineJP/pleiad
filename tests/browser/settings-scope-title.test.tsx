// @vitest-environment jsdom
// 設定の帯の題: 範囲ごとに「アカウントの…」「この PC の…」「フォルダーの…」へ変わる（pageTitle に範囲を受け取る関数を渡せる）。
// 関数でない題は今までどおり、範囲によらず同じ
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ScopedSection, useScopeFolders, useSettingScope, type SettingsScopeSource } from '../../web/ui/frame/settings-scope';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const source: SettingsScopeSource = { invoke: vi.fn(async () => ({})) };

function Body() {
  const place = useSettingScope();
  return <p data-testid="scope">{place?.scope}</p>;
}

function Page({ pageTitle }: { pageTitle: React.ComponentProps<typeof ScopedSection>['pageTitle'] }) {
  const folders = useScopeFolders(source);
  return <ScopedSection scopes={['account', 'host', 'folder']} source={source} folders={folders}
    title="既定の題" icon={null} heading={<h3 data-testid="head">見出し</h3>} pageTitle={pageTitle}>
    <Body />
  </ScopedSection>;
}

const band = () => document.querySelector('.settings-scope-band') as HTMLElement;
const segment = (index: number) => document.querySelectorAll<HTMLButtonElement>('.scope-header-bar-seg button')[index];

test('帯の題: pageTitle が範囲を受け取る関数なら、範囲を替えるたびに題が変わり、本文の見出しは帯の題があるので残る', async () => {
  render(<Page pageTitle={({ scope }) => <h3 data-testid="title">{`題:${scope}`}</h3>} />);
  await screen.findByTestId('scope');
  expect(screen.getByTestId('title').textContent).toBe('題:host');
  fireEvent.click(segment(0));
  expect(screen.getByTestId('title').textContent).toBe('題:account');
  fireEvent.click(segment(2));
  expect(screen.getByTestId('title').textContent).toBe('題:folder');
  expect(band()).not.toBeNull();
  expect(screen.queryByTestId('head')).not.toBeNull();
});

test('帯の題: 関数でない題は範囲によらず同じで、題が無ければ項目の題を使う', async () => {
  const fixed = render(<Page pageTitle={<h3 data-testid="title">固定の題</h3>} />);
  await screen.findByTestId('scope');
  expect(screen.getByTestId('title').textContent).toBe('固定の題');
  fireEvent.click(segment(0));
  expect(screen.getByTestId('title').textContent).toBe('固定の題');
  fixed.unmount();
  render(<Page pageTitle={undefined} />);
  await screen.findByTestId('scope');
  expect(band().textContent).toContain('既定の題');
});

test('帯の題の辞書: 3 つの範囲の題が日本語・英語にそろい、名前の差し込み口を持つ', () => {
  for (const locale of ['ja', 'en']) {
    const ui = JSON.parse(readFileSync(resolve(__dirname, `../../web/locales/${locale}/ui.json`), 'utf8'));
    for (const scope of ['account', 'host', 'folder']) expect(ui.settings.scopeTitle[scope], `${locale}.${scope}`).toContain('{{name}}');
  }
  const ja = JSON.parse(readFileSync(resolve(__dirname, '../../web/locales/ja/ui.json'), 'utf8')).settings.scopeTitle;
  expect([ja.account, ja.host, ja.folder]).toEqual(['アカウントの{{name}}', 'この PC の{{name}}', 'フォルダーの{{name}}']);
});
