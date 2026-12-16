import exceptions from '../visible-exceptions.json' with { type: 'json' };
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';

async function channels(client) {
  const invoke = (op, args) => client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
  const create = name => invoke('channels.create', { name, members: [bot.id] });
  for (let i = 0; i < 80; i++) await create('Other ' + i);
  const { id: channelId } = await create('History');
  const post = (text, threadId) => invoke('channels.post', { channelId, text, threadId });
  for (let i = 1; i <= 300; i++) {
    const root = await post('Root ' + i);
    await post('Short', root.id);
  }
  const root = await post('Root 301');
  for (let i = 1; i <= 600; i++) await post('Reply ' + i, root.id);
  return { channelId, root: root.id };
}

export const selectors = {
  chat: '#thread .m[data-uuid]', sessions: '#groups .row', tasks: '#workList [data-key]',
  child: '#workBody .m', posts: '#chFeed .post[data-post-id]', replies: '#chThread .th-replies .post[data-post-id]',
  channels: '#groups .chsec-head', toc: '.toc-list .toc-row', search: '#groups .side-search-result',
};
export function visible(selectors) {
  const result = {};
  for (const [kind, selector] of Object.entries(selectors)) {
    const rows = [];
    for (const node of document.querySelectorAll(selector)) {
      const r = node.getBoundingClientRect();
      let top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom);
      for (let parent = node.parentElement; parent && top < bottom; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflowY === 'visible') continue;
        const box = parent.getBoundingClientRect();
        top = Math.max(top, box.top);
        bottom = Math.min(bottom, box.bottom);
      }
      if (top < bottom && node.contains(document.elementFromPoint((r.left + r.right) / 2, (top + bottom) / 2))) {
        rows.push({ id: node.dataset.uuid ?? node.dataset.postId ?? node.dataset.key, text: node.textContent.trim().slice(0, 65), top, bottom });
      }
    }
    result[kind] = rows;
  }
  return result;
}

// Count deliveries, including duplicates across pages, transports and push events.
export function deliveries(scene) {
  const counts = {};
  let bytes = 0;
  function receive(name, data, size, args = {}) {
    if (!data) return;
    let rows = 0;
    function add(key, list) {
      if (!Array.isArray(list) || !list.length) return;
      counts[key] = (counts[key] ?? 0) + list.length;
      rows += list.length;
    }
    add('body', data.messages);
    add(args.threadId ? 'replies' : 'posts', data.posts);
    add('order', data.order);
    if (name !== 'lineage' && name !== 'sessions.search') add('sessions', data.sessions);
    add('channels', data.channels);
    add('threads', data.threads);
    add('tasks', data.tasks);
    add('toc', name === 'loadSession' && args.older?.toc ? data.rows : data.toc);
    add('search', data.hits);
    if (name === 'listSessions') add('sessions', data.rows ?? data);
    if (name === 'sessions.search' && data.sessions?.length) {
      add('search', data.sessions);
    }
    if (name === 'agentTasks') {
      add('tasks', data);
      for (const group of data.groups ?? []) add('tasks', group.rows);
    }
    if (name === 'listMessages') add('body', data);
    if (name === 'sessions.subagentPage') {
      add('parents', data.parents);
      for (const parent of data.parents ?? []) add('tasks', parent.children);
    }
    if (/toc/i.test(name)) add('toc', data.items ?? data.rows ?? data);
    if (data.post || data.message?.uuid) add('body', [data]);
    if (data.task?.taskId) add('tasks', [data]);

    if (rows) bytes += size;
  }
  for (const { name, reply, args } of scene.requests) if (reply) receive(name, reply.data, reply.bytes, args);
  for (const { raw, bytes } of scene.events) {
    const frame = JSON.parse(raw);
    const event = frame.event ?? frame;
    receive(event.type, event, bytes);
  }
  return { counts, bytes };
}

const surfaces = {
  body: ['chat', 'child'], posts: ['posts'], replies: ['replies'], sessions: ['sessions'], order: ['sessions'],
  channels: ['channels'], threads: ['posts'], tasks: ['tasks'], parents: ['tasks'],
  toc: ['toc'], search: ['search'],
};
function budget(kind, seen, before, name) {
  return surfaces[kind].reduce((sum, key) => {
    const rows = seen[key];
    if (!rows.length) return sum;
    const fresh = /scroll|top/.test(name) ? rows.filter(row => !before[key].some(old => (old.id ?? old.text) === (row.id ?? row.text))) : rows;
    const latest = ['open', 'parent', 'child', 'tasks', 'channel', 'thread', 'reopen'].includes(name)
      && ['chat', 'child', 'posts', 'replies'].includes(key);
    return sum + (fresh.length ? fresh.length + (latest ? 2 : 4) : 0);
  }, 0);
}

// The fixture has consecutive numbers. Check the rendered range independently of
// the network allowance, even when the whole response is still grandfathered.
function checkView(key, name, seen, before, anchor, narrow) {
  const expected = {
    open: 'chat', sidebar: 'sessions', 'list-scroll': 'sessions', 'chat-scroll': 'chat',
    'chat-top': 'chat', parent: 'chat', tasks: 'tasks', child: 'child', back: 'chat',
    search: 'search', select: 'chat', channel: 'posts', 'feed-scroll': 'posts',
    channels: 'channels', 'channels-scroll': 'channels', thread: 'replies',
    'reply-scroll': 'replies', 'reply-top': 'replies', reopen: 'chat', toc: 'toc', 'toc-scroll': 'toc',
  }[name];
  if (!expected) return;
  const rows = seen[expected];
  assert.ok(rows.length, key + ': no visible ' + expected);
  if (name === 'tasks' && !narrow) assert.ok(seen.child.length, key + ': missing selected child');
  if (name.endsWith('-scroll')) {
    assert.notEqual(rows[0].text, before[expected][0].text, key + ': scroll did not reveal another row');
  }
  if (name === 'parent') return;
  if (name === 'tasks' && !narrow) assert.match(seen.child.at(-1).text, /message 2399/);
  const number = row => Number(row.text.match(/(?:message |Root |Reply )(\d+)/)?.[1]);
  const target = { open: 2399, reopen: 2399, child: 2399, select: 120, channel: 301, thread: 600 }[name];
  if (target) assert.ok(rows.some(r => number(r) === target), key + ': missing row ' + target);
  if (name === 'back') assert.ok(rows.some(r => r.text === anchor.text), key + ': lost previous position ' + anchor.text);
  if (!['chat', 'posts', 'replies', 'toc'].includes(expected)) return;
  for (let i = 1; i < rows.length; i++) {
    assert.equal(number(rows[i]), number(rows[i - 1]) + (expected === 'toc' ? 2 : 1), key + ': missing or reordered row');
    assert.ok(rows[i].top - rows[i - 1].bottom < 64, key + ': blank gap before ' + rows[i].text);
  }
  const height = rows.at(-1).bottom - rows[0].top;
  assert.ok(height > 240, key + ': only ' + Math.round(height) + 'px filled');
}

export function checkVolume(key, name, seen, before, scene, allowed = exceptions) {
  const { counts, bytes } = deliveries(scene);
  const errors = [];
  let maxBytes = 8192;
  // 取得がゼロになった種類も、残っている例外から拾う。
  const kinds = Object.keys(allowed).filter(label => label.startsWith(key + ' ')).map(label => label.slice(key.length + 1));
  for (const kind of new Set([...Object.keys(counts), ...kinds])) {
    const n = counts[kind] ?? 0;
    const limit = budget(kind, seen, before, name);
    const label = key + ' ' + kind;
    const previous = allowed[label] ?? 0;
    const ceiling = Math.max(limit, previous);
    // 広い画面の初回だけ、起動時の channels.list が 1 回か 2 回（3 回の実測は 164, 164, 82）。
    // 一覧 1 回分の差だけを認め、間の件数や 82 件未満は見逃さない。
    const singlePage = label === '1280 open channels' && previous === 164 && n === 82;
    if (previous && (n <= limit || (n < previous && !singlePage))) {
      const fix = n <= limit ? '例外を消してください' : '例外を ' + n + ' 件に下げてください';
      errors.push(label + ': 実測 ' + n + ' 件、許容 ' + limit + ' 件、例外 ' + previous + ' 件。' + fix);
    }
    maxBytes += ceiling * ({ sessions: 1024, order: 48, channels: 384, threads: 320, tasks: 480, body: 320 }[kind] ?? 640);
    if (n > limit) console.log(label + ': ' + n + ' rows, allowed ' + limit);
    if (n > ceiling) errors.push(`${label}: received ${n} rows, allowed ${limit} (exception ${ceiling}). Fetch only the visible page.`);
  }
  if (bytes > maxBytes) errors.push(`${key}: received ${bytes} bytes, allowed ${maxBytes}. Remove hidden payloads.`);
  assert.equal(errors.length, 0, errors.join('\n'));
}

export async function checkPages({ browser, server, client, ids, record, log }) {
  console.time('pages');
  const { channelId, root } = await channels(client);
  console.timeLog('pages', 'seeded');
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const narrow = viewport.width === 390;
    const page = await browser.newPage({ viewport, locale: 'en' });
    page.setDefaultTimeout(45000);
    await page.addInitScript(() => {
      window.bodies = {};
      const fetch = window.fetch;
      window.fetch = async (...args) => {
        const res = await fetch(...args);
        if (res.url.includes('/bulk/')) window.bodies[res.url.split('/').at(-1)] = await res.clone().text();
        return res;
      };
    });
    const capture = await record(page, log);
    let before, anchor;
    const step = async (name, action) => {
      const scene = await capture.scope(async scene => {
        await action();
        let last = -1;
        for (let i = 0; i < 100; i++) {
          await pause(450); // wait: deferred requests and rendering
          const count = scene.requests.length + scene.events.length;
          const pending = scene.requests.some(r => !r.reply && /^(loadSession|listSessions|listMessages|agentTasks|channels\.|sessions\.)/.test(r.name));
          if (count === last && !pending) return;
          last = count;
        }
        assert.fail(name + ' still waiting for replies');
      });
      const bodies = await page.evaluate(() => { const b = window.bodies; window.bodies = {}; return b; });
      for (const row of scene.requests) {
        if (!row.reply) continue;
        const id = JSON.parse(row.reply.raw).bulk?.split('/').at(-1);
        if (id) {
          row.reply.data = JSON.parse(bodies[id]);
          row.reply.bytes += Buffer.byteLength(bodies[id]);
        }
      }
      const seen = await page.evaluate(visible, selectors);
      const key = viewport.width + ' ' + name;
      checkView(key, name, seen, before, anchor, narrow);
      checkVolume(key, name, seen, before, scene, exceptions);
      if (name === 'chat-scroll') anchor = seen.chat[0];
      before = seen;
    };
    const chat = '#pleiad/chats/' + ids.longChat;
    const go = hash => page.evaluate(h => { location.hash = h; }, hash);
    const click = selector => page.locator(selector).first().click();
    const scroll = (selector, amount) => page.locator(selector).first().evaluate((node, dy) => {
      if (dy) node.scrollTop += dy;
      else {
        node.scrollTop = 0;
        node.dispatchEvent(new WheelEvent('wheel', { deltaY: -420 }));
      }
    }, amount);
    // The old boundary must become readable even if the implementation changes page size.
    async function older(pane, selector) {
      const first = page.locator(selector).first();
      const rowId = node => node.dataset.uuid ?? node.dataset.postId;
      const old = await first.evaluate(rowId);
      await scroll(pane, 0);
      await page.waitForFunction(({ selector, old }) => {
        const node = document.querySelector(selector);
        return node && (node.dataset.uuid ?? node.dataset.postId) !== old;
      }, { selector, old });
      const edge = page.locator(selector).and(page.locator('[data-uuid="' + old + '"], [data-post-id="' + old + '"]'));
      await edge.evaluate(node => node.scrollIntoView({ block: 'center' }));
    }
    const waitChat = () => page.locator('#thread').getByText('Long chat message 2399.').waitFor();
    await step('open', async () => {
      await page.goto(`http://127.0.0.1:${server.port}/?token=${server.token}${chat}`);
      await waitChat();
    });
    if (narrow) await step('sidebar', () => click('#openSidebar'));
    await step('list-scroll', async () => {
      // A page-sized gesture can hit the current bottom before the next page arrives.
      const height = await page.locator('#groups').evaluate(node => Math.floor(node.clientHeight * 0.85));
      await scroll('#groups', height);
      await page.waitForFunction(target => {
        const node = document.querySelector('#groups');
        if (node.scrollHeight < target * 2) return false;
        node.scrollTop = target;
        return true;
      }, height);
    });
    if (narrow) await step('close', () => page.keyboard.press('Escape'));
    await step('chat-scroll', async () => {
      // The opening page may fit exactly. In that case scroll across its upper edge.
      const room = await page.locator('#log').evaluate(node => node.scrollTop);
      if (room < 420) await older('#log', selectors.chat);
      else await scroll('#log', -420);
    });
    await step('parent', async () => {
      await go('#pleiad/chats/' + ids[0]);
      await page.locator('#workEntryButton').waitFor();
    });
    await step('tasks', async () => {
      await click('#workEntryButton');
      await page.locator(selectors.tasks).first().waitFor();
    });
    if (narrow) await step('child', () => click(selectors.tasks));
    await step('dismiss', () => page.keyboard.press('Escape'));
    await step('back', () => page.goBack());
    await step('chat-top', () => older('#log', selectors.chat));
    await step('search', async () => {
      if (narrow) await click('#openSidebar');
      await page.fill('#q', 'NeedleFixture');
      await page.locator(selectors.search).first().waitFor();
    });
    await step('select', async () => {
      await click(selectors.search);
      await page.locator('#thread').getByText(/NeedleFixture/).first().waitFor();
    });
    await step('channel', async () => {
      if (!narrow) await page.fill('#q', '');
      await go('#pleiad/channels/channel/' + channelId);
      await page.locator('#chFeed .thread-summary').first().waitFor();
    });
    await step('feed-scroll', () => scroll('#chFeed .ch-log', -420));
    if (narrow) await step('show-search', () => click('#chOpenSidebar'));
    if (narrow) await step('channels', async () => {
      if (await page.locator('#q').isVisible()) await page.fill('#q', '');
      await page.locator(selectors.channels).first().waitFor();
    });
    await step('channels-scroll', () => scroll('#groups', 420));
    if (narrow) await step('hide-channels', () => page.keyboard.press('Escape'));
    await step('thread', async () => {
      await go('#pleiad/channels/channel/' + channelId + '/' + root);
      await page.locator(selectors.replies).first().waitFor();
    });
    await step('reply-scroll', () => scroll('#chThread .th-log', -260));
    await step('reply-top', () => older('#chThread .th-log', selectors.replies));
    await step('reopen', async () => {
      await page.goto(`http://127.0.0.1:${server.port}/?token=${server.token}&toc=1${chat}`);
      await waitChat();
    });
    await step('toc', async () => { await page.keyboard.press('Control+f'); await page.locator(selectors.toc).first().waitFor(); });
    await step('toc-scroll', () => scroll('.toc-list', 420));
    await page.close();
  }
  console.timeEnd('pages');
}
