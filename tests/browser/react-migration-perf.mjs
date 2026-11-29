import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.PW_CORE ??= 'playwright-core';
const root = fileURLToPath(new URL('../../', import.meta.url));
const target = process.env.PLEIAD_PERF_ROOT ?? root;
const { startRig, makeRoot, runScript, historyScript, writeScript } =
  await import(process.env.PLEIAD_PERF_ROOT
    ? pathToFileURL(path.join(target, 'tests/lib/child-modal-rig.mjs')).href
    : '../lib/child-modal-rig.mjs');

const viewport = { width: 1536, height: 900 };
const iterations = Number(process.env.PLEIAD_PERF_ITERATIONS ?? 30);
assert(Number.isSafeInteger(iterations) && iterations > 0);
const listSize = 6933;
const historyDelay = 200;
const output = path.resolve(process.argv[2] ?? 'temporary/react-perf/run.json');
const raw = [];
const rig = await startRig({
  tag: 'react-perf', viewport, executablePath: process.env.PW_CHROMIUM ?? null,
  env: { AGENT_HOST_LOCALE: 'en' },
});

try {
  await rig.client.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
  const ordinary = await makeRoot(rig, 'echo:ordinary fixture');
  const large = await makeRoot(rig, 'echo:large fixture');
  await runScript(rig, large, writeScript(rig.base, 'large', historyScript({ messages: 300, tools: 50, tag: 'large fixture' })));
  const messages = [
    [ordinary, 'ordinary fixture', 'openOrdinary'],
    [large, 'large fixture 299', 'openLarge'],
  ];

  for (let iteration = -1; iteration < iterations; iteration++) {
    const context = await rig.browser.newContext({ viewport, locale: 'en-US', reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      let lastStatus;
      await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
        const host = socket.connectToServer();
        const requests = new Map();
        let synthetic = [];
        socket.onMessage(raw => {
          const message = JSON.parse(raw);
          if (['listSessions', 'loadSession', 'setStatus'].includes(message.command)) requests.set(message.id, message);
          host.send(raw);
        });
        host.onMessage(raw => {
          const response = JSON.parse(raw);
          const request = requests.get(response.id);
          if (response.kind !== 'response' || !request) return socket.send(raw);
          requests.delete(response.id);
          if (request.command === 'setStatus') lastStatus = response;
          if (request.command === 'loadSession') {
            setTimeout(() => { if (!page.isClosed()) socket.send(raw); }, historyDelay);
            return;
          }
          if (request.command === 'listSessions' && response.ok) {
            // Keep the real host's version and wire shape. Copy only public sidebar fields
            // from an actual fixture row to create the extra rows.
            const result = response.result;
            const rows = Array.isArray(result) ? result : result.rows;
            if (Array.isArray(result) || result.full) {
              const template = rows.find(row => row.id === ordinary);
              assert(template, 'fixture missing from listSessions');
              synthetic = Array.from({ length: listSize - rows.length }, (_, i) => ({
                ...template, id: 'perf-synthetic-' + i, title: 'Synthetic conversation ' + i,
                status: 'Fixture archive', lastModified: '2000-01-01T00:00:00.000Z',
              }));
              rows.push(...synthetic);
            } else if (result.order) {
              result.order.push(...synthetic.map(row => row.id));
            }
            return socket.send(JSON.stringify(response));
          }
          socket.send(raw);
        });
      });

      await page.addInitScript(() => {
        localStorage.setItem('agent-host-lang', 'en');
        window.perfTasks = [];
        new PerformanceObserver(list => window.perfTasks.push(...list.getEntries().map(task => ({
          start: task.startTime, duration: task.duration,
        })))).observe({ type: 'longtask', buffered: true });
        window.perfWatch = (checks, navigation = false) => {
          const start = navigation ? 0 : performance.now();
          window.perfResult = new Promise(resolve => {
            const times = {};
            function frame() {
              for (const [label, { selector, editable, content }] of Object.entries(checks)) {
                const node = document.querySelector(selector);
                if (times[label] === undefined && node?.getClientRects().length &&
                    (!editable || (!node.readOnly && !node.disabled && !node.closest('[inert]'))) &&
                    (!content || node.textContent.includes(content))) times[label] = performance.now() - start;
              }
              if (Object.keys(times).length !== Object.keys(checks).length) return requestAnimationFrame(frame);
              const end = performance.now();
              // Allow observer delivery of work overlapping the final frame.
              setTimeout(() => resolve({ times, tasks: window.perfTasks.filter(task =>
                task.start < end && task.start + task.duration > start) }), 50);
            }
            requestAnimationFrame(frame);
          });
        };
        window.perfWatch({ first: { selector: '#groups .row[data-session]' } }, true);
      });
      const collect = async operation => {
        const result = await page.evaluate(() => Promise.race([
          window.perfResult,
          new Promise((_, reject) => setTimeout(() => reject(Error('display milestone timed out')), 10000)),
        ]));
        if (iteration >= 0) raw.push({ iteration, operation, ...result });
      };
      await page.goto(rig.url);
      await collect('startup');
      await page.evaluate(() => {
        const dialog = document.getElementById('onboardingDialog');
        if (dialog.open) dialog.close();
      });
      for (const [id, content, operation] of messages) {
        const selector = `#groups .row[data-session="${id}"]`;
        await page.locator(selector).evaluate((node, { selector, content }) => {
          window.perfWatch({
            first: { selector: selector + '.sel' },
            editable: { selector: '#prompt', editable: true },
            body: { selector: '#thread', content },
          });
          node.click();
        }, { selector, content });
        await collect(operation);
      }

      for (const [id, operation] of [['faceChannels', 'switchToBot'], ['faceChats', 'switchToChat']]) {
        await page.locator('#' + id).evaluate(node => {
          window.perfWatch({ first: { selector: '#' + node.id + '[aria-pressed="true"]' } });
          node.click();
        });
        await collect(operation);
      }

      const status = iteration % 2 ? 'Fixture A' : 'Fixture B';
      await page.locator(`#groups .row[data-session="${ordinary}"]`).dispatchEvent('contextmenu', { clientX: 120, clientY: 160 });
      await page.getByText('Change status', { exact: true }).click();
      const statusInput = page.getByPlaceholder('New status', { exact: true });
      await statusInput.fill(status);
      await statusInput.evaluate((node, selector) => {
        node.addEventListener('keydown', () => window.perfWatch({ first: { selector } }), { capture: true, once: true });
      }, `[data-side-key="group:${status}"] .row[data-session="${ordinary}"]`);
      await statusInput.press('Enter');
      await collect('changeStatus');
      await expectStatus();
      assert.deepEqual(errors, []);
      async function expectStatus() {
        for (let n = 0; n < 100 && !lastStatus; n++) await new Promise(resolve => setTimeout(resolve, 20));
        assert(lastStatus?.ok, 'host did not accept the status change');
      }
    } finally {
      await context.close();
    }
  }
} finally {
  const chromium = rig.browser.version();
  await rig.close();
  const stats = numbers => {
    const sorted = [...numbers].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return {
      median: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
      p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
      max: sorted.at(-1),
    };
  };
  const summary = {};
  for (const operation of new Set(raw.map(sample => sample.operation))) {
    const samples = raw.filter(sample => sample.operation === operation);
    const tasks = samples.flatMap(sample => sample.tasks);
    summary[operation] = {
      times: Object.fromEntries(Object.keys(samples[0].times).map(key => [key, stats(samples.map(row => row.times[key]))])),
      longTasks: tasks.length, stops: tasks.filter(task => task.duration >= 100).length,
      longestTask: Math.max(0, ...tasks.map(task => task.duration)),
    };
  }
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify({
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: target, encoding: 'utf8' }).trim(),
    script: execFileSync('git', ['hash-object', fileURLToPath(import.meta.url)], { cwd: root, encoding: 'utf8' }).trim(),
    node: process.version, platform: process.platform, chromium,
    viewport, iterations, listSize, historyDelay, raw, summary,
  }, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}
