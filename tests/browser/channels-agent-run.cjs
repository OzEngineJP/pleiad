// playwright-cli -s=channels-agent-run run-code --filename=tests/browser/channels-agent-run.cjs
// Start an isolated fake server on port 7433 with PLEIAD_TOKEN=channels-test.
// bot の画面のエージェント・モデルの表示（承認済み 2026-12-01）: 返答の頭のロゴ・モデルは Post.turn から、
// 使用量の上限の切り替えの行（Post.notice）は設定の跡と同じ形（ロゴつきの太字・時刻は右端）。ロジックは tests/unit/channels-agent-run.mjs
async (page, { url = 'http://127.0.0.1:7433/?token=channels-test' } = {}) => {
  await page.goto(url);
  await page.getByRole('button', { name: 'あとで', exact: true }).click({ timeout: 3000 }).catch(() => {});
  await page.locator('#faceChannels').click();
  const shown = await page.evaluate(async () => {
    const { fillPost } = await import('/channels/post.mjs');
    const { createChannelPosts } = await import('/generated/react.mjs');
    const models = { '': { resolvesTo: 'smart' }, smart: { label: 'Smart' }, fast: { label: 'Fast' } };
    const host = {
      state: {
        backends: [{ id: 'fake', label: 'Fake (test)' }, { id: 'antigravity', label: 'Antigravity' }],
        sessions: [{ id: 's_row', backend: 'fake', model: 'smart' }],
      },
      renderAssistantMarkdown: (text) => `<p>${text}</p>`,
      loadModels: async () => models,
    };
    const ctx = { host, bots: new Map([['b_owl', { id: 'b_owl', name: 'Owl', icon: '🦉', backend: 'fake', model: '' }]]),
      actions: { react() {}, quick() {}, openThread() {}, menu() {} } };
    const base = { channelId: 'c_test', threadId: 'p_root', at: Date.now(), mentions: [], reactions: {} };
    const bot = { author: { kind: 'bot', botId: 'b_owl' }, state: 'done' };
    const from = { backend: 'fake', model: 'smart' }, to = { backend: 'antigravity', model: 'fast' };
    const fixture = document.createElement('div');
    document.body.append(fixture);
    const rows = createChannelPosts(fixture, (node, post) => fillPost(node, post, ctx));
    const posts = () => [
      // 返答の記録がある（既定と違うモデル）→ ロゴ + 「· Fast」
      { ...base, ...bot, id: 'p_turn', text: '記録つき', turn: { botId: 'b_owl', sessionId: 's_row', backend: 'antigravity', model: 'fast' } },
      // 記録のない古い返答 → 会話の行（fake・既定のモデル）のロゴだけ
      { ...base, ...bot, id: 'p_old', text: '記録なし', turn: { botId: 'b_owl', sessionId: 's_row' } },
      // 切り替えの知らせ（無言の再試行）
      { ...base, id: 'p_switched', author: { kind: 'system' }, text: '使用量の上限のため smart から fast に切り替えました',
        notice: { kind: 'limitSwitched', botId: 'b_owl', from, to } },
      // 書いている途中で止まった知らせ（止めた側はエージェント名・替わる先はモデル名）
      { ...base, id: 'p_stopped', author: { kind: 'system' }, text: 'Owl は Fake (test) の使用量の上限に達したため、この応答を止めました。',
        notice: { kind: 'limitStopped', botId: 'b_owl', from, to } },
      // 記録の無い古いシステム投稿は本文のまま
      { ...base, id: 'p_plain_sys', author: { kind: 'system' }, text: '古い知らせの本文' },
    ];
    // モデルの一覧（host.loadModels）は 1 度目の描画で取りに行き、届いてから 2 度目で名前になる（実画面は届くと描き直す）
    rows.show({ posts: posts() });
    await new Promise((resolve) => setTimeout(resolve, 300));
    rows.show({ posts: posts() });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const q = (id) => fixture.querySelector(`[data-post-id="${id}"]`);
    const head = (id) => {
      const h = q(id)?.querySelector('.post-head');
      return { logo: Boolean(h?.querySelector('.row-be')), title: h?.querySelector('.row-be')?.getAttribute('title') ?? null, model: h?.querySelector('.post-model')?.textContent ?? null };
    };
    const sys = (id) => {
      const r = q(id);
      const text = r?.querySelector('.sys-trace-text') ?? r?.querySelector('.post-body');
      return { cls: r?.className, text: text?.textContent.trim(), values: [...(text?.querySelectorAll('.st-v') ?? [])].map((v) => ({ text: v.textContent, logo: Boolean(v.querySelector('.row-be')) })),
        when: Boolean(r?.querySelector('.sys-trace-when')), headDisplay: r ? getComputedStyle(r.querySelector('.post-head')).display : null };
    };
    const result = { turn: head('p_turn'), old: head('p_old'), switched: sys('p_switched'), stopped: sys('p_stopped'), plain: sys('p_plain_sys') };
    rows.show();
    fixture.remove();
    return result;
  });
  const bad = [];
  if (!shown.turn.logo || shown.turn.model !== '· Fast' || !/Fast/.test(shown.turn.title ?? '')) bad.push('turn');
  if (!shown.old.logo || shown.old.model !== null) bad.push('old');
  // テスト用の fake にはブランドのロゴが無く、ロゴの場所に ◇ の字が入る（文は ◇ を除いて比べる）
  if (!/trace/.test(shown.switched.cls ?? '') || shown.switched.text?.replaceAll('◇', '') !== '使用量の上限のため Smart から Fast に切り替えました'
    || shown.switched.values.length !== 2 || !shown.switched.values.every((v) => v.logo) || !shown.switched.when || shown.switched.headDisplay !== 'none') bad.push('switched');
  if (/trace/.test(shown.stopped.cls ?? '') || !shown.stopped.text?.includes('Fake (test)') || !shown.stopped.text?.includes('Fast') || shown.stopped.values.length !== 2) bad.push('stopped');
  if (shown.plain.text !== '古い知らせの本文' || shown.plain.values.length !== 0) bad.push('plain');
  if (bad.length) throw Error(`${bad.join(',')}: ${JSON.stringify(shown)}`);
  return shown;
}
