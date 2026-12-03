// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { GitPullRequests, type GitPullRequestsProps } from '../../web/ui/side-tools/GitPullRequests';
import { t } from '../../web/i18n.mjs';
import { sortPrs } from '../../web/git-prs.mjs';

vi.mock('../../web/i18n.mjs', async () => {
  const [{ default: i18next }, { default: ui }] = await Promise.all([
    import('i18next'), import('../../web/locales/ja/ui.json'),
  ]);
  const translations = i18next.createInstance();
  await translations.init({ lng: 'ja', defaultNS: 'ui', resources: { ja: { ui } } });
  return { t: translations.t.bind(translations) };
});
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

type PullRequest = GitPullRequestsProps['prs'][number];
const pr = (number: number, extra: Partial<PullRequest> = {}): PullRequest => ({
  number, url: `https://github.com/example/pleiad/pull/${number}`, repo: 'example/pleiad', ...extra,
});

let cleanup: (() => void) | undefined;
afterEach(() => { cleanup?.(); cleanup = undefined; });

function render(props: Partial<GitPullRequestsProps> = {}) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const update = (next: Partial<GitPullRequestsProps>) => {
    act(() => root.render(<GitPullRequests prs={[]} reason={null} loading={false} revision={0} {...next} />));
  };
  cleanup = () => { act(() => root.unmount()); host.remove(); };
  update(props);
  return { host, update, row: (number: number) => host.querySelector<HTMLElement>(`[data-n="${number}"]`)! };
}

test('Git pull requests keep their state order, expand to all entries and focus the next link', () => {
  const prs = [pr(1, { state: 'closed' }), pr(2, { state: 'merged' }), pr(3, { state: 'draft' }),
    pr(4, { state: 'open' }), pr(5, { state: 'open' }), pr(6)];
  expect(sortPrs(prs).map((row: PullRequest) => row.number)).toEqual([4, 5, 3, 2, 1, 6]);
  expect(prs.map(row => row.number)).toEqual([1, 2, 3, 4, 5, 6]);
  const { host, update, row } = render();
  expect(host.childElementCount).toBe(0);
  update({ prs: prs.slice(0, 3) });
  expect(host.querySelector('button')).toBeNull();
  update({ prs });
  const numbers = () => [...host.querySelectorAll('a[data-n]')].map(link => link.getAttribute('data-n'));
  expect(numbers()).toEqual(['4', '5', '3']);
  const more = host.querySelector('button')!;
  expect(more.getAttribute('aria-label')).toBe(t('git.prs.moreLabel', { count: 3 }));
  expect(more.getAttribute('aria-expanded')).toBe('false');
  expect(more.textContent).toBe(t('git.prs.more', { count: 3 }));
  act(() => more.click());
  expect(numbers()).toEqual(['4', '5', '3', '2', '1', '6']);
  expect(document.activeElement).toBe(row(2));
  expect(host.querySelector('button')).toBeNull();
  expect(row(1).classList.contains('done')).toBe(true);
  expect(row(2).classList.contains('done')).toBe(true);
  expect(new Set([1, 2, 3, 4].map(n => row(n).querySelector('svg')?.outerHTML)).size).toBe(4);
  update({ prs, revision: 1 });
  expect(numbers()).toEqual(['4', '5', '3']);
});

test('Git pull requests announce state, checks and child ownership with safe external links', () => {
  const { row } = render({ prs: [
    pr(412, { title: 'Fix the thing', state: 'open', checks: 'pass' }),
    pr(21, { title: 'Child work', state: 'open', checks: 'fail', child: true }),
    pr(20, { title: 'Mine', state: 'open' }),
  ] });
  const link = row(412);
  expect(link.tagName).toBe('A');
  expect(link.getAttribute('href')).toBe(pr(412).url);
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  expect(link.querySelector('[title="Fix the thing"]')?.textContent).toBe('Fix the thing');
  expect(link.textContent).toContain('#412');
  expect(link.querySelector('.s')?.textContent).toContain(t('git.prs.state.open'));
  expect(link.querySelector('.cw')?.textContent).toBe(t('git.prs.check.pass'));
  expect(link.outerHTML).not.toMatch(/--diff-|style="[^"]*color/);
  expect(row(21).querySelector('.ci.bad')).not.toBeNull();
  expect(row(21).getAttribute('title')).toBe(t('git.prs.titleChild', { number: 21 }));
  expect(row(21).getAttribute('aria-label')).toContain(t('git.prs.child'));
  expect(row(21).getAttribute('aria-label')).toContain(t('git.prs.check.fail'));
  expect(row(21).textContent).not.toContain(t('git.prs.child'));
  expect(row(20).getAttribute('title')).toBe(t('git.prTitle', { number: 20 }));
  expect(row(20).getAttribute('aria-label')).not.toContain(t('git.prs.child'));
  expect(row(20).querySelector('.ci')).toBeNull();
});

test('Git pull requests keep known links while loading and show the GitHub CLI fallback', () => {
  const prs = [pr(7), pr(8, { state: 'open', title: 'Known' })];
  const { host, row, update } = render({ prs, loading: true, reason: 'no-gh' });
  expect(row(7).tagName).toBe('DIV');
  expect(row(7).textContent).toBe('#7');
  expect(row(7).querySelectorAll('.history-line')).toHaveLength(2);
  expect(row(8).tagName).toBe('A');
  expect(host.querySelector('p')).toBeNull();
  update({ prs });
  expect(row(7).tagName).toBe('A');
  expect(row(7).textContent).toContain('example/pleiad');
  expect(row(7).querySelector('.s, .history-line')).toBeNull();
  expect(host.querySelector('p')).toBeNull();
  update({ prs, reason: 'no-gh' });
  expect(host.querySelector('p')?.textContent).toBe(t('git.prs.noGh'));
  update({ prs, reason: 'no-auth' });
  expect(host.querySelector('p')?.textContent).toBe(t('git.prs.noAuth'));
  expect(t('git.prs.noAuth')).not.toBe(t('git.prs.noGh'));
});

test.each(['a"><img src=x onerror=window.__xss=1>', "b' onmouseover='window.__xss=2",
  '<script>window.__xss=3</script>', '"><svg onload=window.__xss=4>'])('Git pull requests render untrusted attributes as text (%s)', evil => {
  const url = `https://github.com/a/b/pull/9?q=${evil}`;
  const { host, row } = render({ prs: [pr(1, { title: evil, repo: evil, url, state: 'merged', child: true, number: '9"><x' }),
    pr(2, { url: 'javascript:alert(1)', state: 'open', title: evil })] });
  expect(host.querySelector('a')?.getAttribute('href')).toBe(url);
  expect(host.querySelector('a')?.getAttribute('data-n')).toBe('9"><x');
  expect(host.querySelector('a')?.textContent).toContain(evil);
  expect(row(2).tagName).toBe('DIV');
  expect(host.querySelector('img, script, x, [onerror], [onmouseover], [onload]')).toBeNull();
});
