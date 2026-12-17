/** Test-only pageOpen provider mirroring core/browser-unify-ws.mjs's contract:
 *  regular pages { kind, path?, suffix, url }, HTML files { kind:'html', path, key, url },
 *  visualizations { kind:'viz', hash, entry, url }.
 *  HTML files get the same key URL shape as the server: http://f<16 hex>.localhost:<isolated port>/f/<base64url key>/<name>
 *  (the screen only accepts that shape before sending it to Chrome; web/browser-unify.mjs isolatedHtmlUrl). */
export const FIXTURE_HTML_KEY = `fixture${'K'.repeat(36)}`;
export const FIXTURE_HTML_MARK = 'f0123456789abcdef';
export function pageOpenFixture(origin) {
  return async ({ sessionId, kind, path, hash, entry, tab }) => {
    const owner = `screen:${sessionId}/page:${tab ?? ''}`;
    const params = new URLSearchParams({ sessionId, kind, path:path ?? '', hash:hash ?? '', entry:entry ?? '', watchOwner:owner });
    const name = path?.split(/[\\/]/).at(-1);
    const url = kind === 'git' ? `${origin}/_pleiad/s/${encodeURIComponent(sessionId)}/git`
      : kind === 'html' ? `http://${FIXTURE_HTML_MARK}.localhost:${new URL(origin).port}/f/${FIXTURE_HTML_KEY}/${encodeURIComponent(name ?? '')}`
      : kind === 'file' && path?.endsWith('/actual.md')
      ? `${origin}/_pleiad/s/${encodeURIComponent(sessionId)}/file?${new URLSearchParams({ path, watchOwner:owner })}`
      : `${origin}/fixture-page?${params}`;
    return {
      url,
      kind, path, hash, entry,
      key: kind === 'html' ? FIXTURE_HTML_KEY : undefined,
      suffix: kind === 'dir' ? '/' : '',
      title: name ?? '月ごとの売上',
    };
  };
}
