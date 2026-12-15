import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { BUNDLE_KEY_HEADER, BUNDLE_MAX_BYTES } from '../../core/remote/static-bundle.mjs';
import { decodeBundle } from '../lib/static-bundle.mjs';
import { summarize } from '../lib/react-perf-results.mjs';
import { startPerfTrace } from '../lib/react-perf-trace.mjs';

process.env.PW_CORE ??= 'playwright-core';
const root = fileURLToPath(new URL('../../', import.meta.url));
const target = process.env.PLEIAD_PERF_ROOT ?? root;
const fixturePath = path.join(target, 'tests/lib/child-modal-rig.mjs');
const { startRig, makeRoot, runScript, historyScript, writeScript } =
  await import(pathToFileURL(fixturePath).href);

const viewport = { width: 1536, height: 900 };
const checkOnly = process.argv[2] === '--check';
const iterations = Number(process.env.PLEIAD_PERF_ITERATIONS ?? 30);
assert(Number.isSafeInteger(iterations) && iterations > 0);
const listSize = 6933;
const historyDelay = 200;
const output = path.resolve(process.argv[2] ?? 'temporary/react-perf/run.json');
const trace = process.env.PLEIAD_PERF_TRACE === '1';
const stage3Confirmations = process.env.PLEIAD_PERF_STAGE3_CONFIRMATIONS === '1';
const raw = [];
const confirmations = [];
let initialPaths = [];
let sizes;
if (trace) await mkdir(path.dirname(output), { recursive: true });
const rig = await startRig({
  tag: 'react-perf', viewport, executablePath: process.env.PW_CHROMIUM ?? null,
  env: {
    PLEIAD_LOCALE: 'en',
    PLEIAD_PERF_STAGE3_CONFIRMATIONS: stage3Confirmations ? '1' : '',
  },
});

try {
  const folder = path.join(rig.work, 'alternate-folder');
  if (stage3Confirmations) await mkdir(folder);
  await rig.client.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
  const ordinary = await makeRoot(rig, 'echo:ordinary fixture');
  const large = await makeRoot(rig, 'echo:large fixture');
  await runScript(rig, large, writeScript(rig.base, 'large', historyScript({ messages: 300, tools: 50, tag: 'large fixture' })));
  const messages = [
    [ordinary, 'ordinary fixture', 'openOrdinary'],
    [large, 'large fixture 299', 'openLarge'],
  ];

  for (let iteration = -1; iteration < (checkOnly ? 0 : iterations); iteration++) {
    const context = await rig.browser.newContext({ viewport, locale: 'en-US', reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      const recordTrace = trace && iteration >= 0;
      const saveTrace = recordTrace ? await startPerfTrace(context, page) : null;
      const wire = [];
      const traceWire = (step, command, id) => {
        if (recordTrace) wire.push({ step, command, id, at: performance.timeOrigin + performance.now() });
      };
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const failedScripts = [];
      page.on('response', response => {
        if (response.request().resourceType() === 'script' && response.status() >= 400) {
          failedScripts.push(`${response.status()} ${new URL(response.url()).pathname}`);
        }
      });
      let lastStatus;
      const writes = new Map();
      const operationRequests = [];
      let countWrites = false;
      let fullLists = 0;
      let recordedFullLists = 0;
      await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
        const host = socket.connectToServer();
        const requests = new Map();
        let synthetic = [];
        socket.onMessage(raw => {
          const message = JSON.parse(raw);
          if (countWrites && message.kind === 'command') operationRequests.push(message.command);
          if (['listSessions', 'loadSession', 'setStatus', 'newSession', 'sendMessage'].includes(message.command)
              || (stage3Confirmations && message.command === 'setTurnSettings' && message.args?.cwd === folder)
              || (recordTrace && message.kind === 'command')) {
            requests.set(message.id, { ...message, started: performance.now() });
            traceWire('sent', message.command === 'invoke' ? message.args.op : message.command, message.id);
          }
          host.send(raw);
        });
        host.onMessage(raw => {
          const response = JSON.parse(raw);
          const request = requests.get(response.id);
          if (response.kind !== 'response' || !request) return socket.send(raw);
          requests.delete(response.id);
          traceWire('received', request.command === 'invoke' ? request.args.op : request.command, response.id);
          if (request.command === 'setStatus') lastStatus = response;
          if (request.command === 'newSession' || request.command === 'sendMessage'
              || (request.command === 'setTurnSettings' && request.args?.cwd === folder)) {
            writes.set(request.command, { response, ms: performance.now() - request.started });
          }
          if (request.command === 'loadSession') {
            setTimeout(() => {
              if (page.isClosed()) return;
              traceWire('released', request.command, response.id);
              socket.send(raw);
            }, historyDelay);
            return;
          }
          if (request.command === 'listSessions' && response.ok) {
            // Keep the real host's version and wire shape. Copy only public sidebar fields
            // from an actual fixture row to create the extra rows.
            const result = response.result;
            const rows = Array.isArray(result) ? result : result.rows;
            if (Array.isArray(result) || result.full) {
              fullLists++;
              const template = rows.find(row => row.id === ordinary);
              assert(template, 'fixture missing from listSessions');
              synthetic = Array.from({ length: listSize - rows.length }, (_, i) => ({
                ...template, id: 'perf-synthetic-' + i, title: 'Synthetic conversation ' + i,
                // Keep real rows ahead of the padding in the sidebar's initial viewport.
                status: '', lastModified: Date.UTC(2000, 0, 1) - i,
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

      await page.addInitScript(({ recordTrace, checkOnly }) => {
        localStorage.setItem('pleiad-lang', 'en');
        localStorage.setItem('agent-host-lang', 'en'); // legacy-name-ok（基準の版 6a840fad1 の画面はこの名前で読む。tests/lib/child-modal-rig.mjs の LEGACY_ENV と同じ理由）
        window.perfTasks = [];
        if (!checkOnly) {
          performance.setResourceTimingBufferSize(2000);
          new PerformanceObserver(list => window.perfTasks.push(...list.getEntries().map(task => ({
            start: task.startTime, duration: task.duration,
          })))).observe({ type: 'longtask', buffered: true });
        }
        window.perfWatch = (operation, checks) => {
          const start = checkOnly || operation === 'startup' ? 0 : performance.now();
          const mark = (label, startTime) => {
            if (recordTrace) performance.mark(`perf:${operation}:${label}`, { startTime });
          };
          mark('begin', start);
          window.perfResult = new Promise(resolve => {
            const times = {};
            function frame() {
              for (const [label, { selector, editable, empty, content }] of Object.entries(checks)) {
                const node = document.querySelector(selector);
                if (times[label] === undefined && node?.getClientRects().length &&
                    (!editable || (!node.readOnly && !node.disabled && !node.closest('[inert]'))) &&
                    (!empty || (node.value ?? node.textContent).trim() === '') &&
                    (!content || node.textContent.includes(content))) {
                  const at = checkOnly ? 0 : performance.now();
                  times[label] = at - start;
                  mark(label, at);
                }
              }
              if (Object.keys(times).length !== Object.keys(checks).length) return requestAnimationFrame(frame);
              if (checkOnly) return resolve();
              const end = performance.now();
              // Allow observer delivery of work overlapping the final frame.
              setTimeout(() => resolve({ times, tasks: window.perfTasks.filter(task =>
                task.start < end && task.start + task.duration > start) }), 50);
            }
            requestAnimationFrame(frame);
          });
        };
        window.perfWatch('startup', { first: { selector: '#groups .row[data-session]' } });
      }, { recordTrace, checkOnly });
      const collect = async operation => {
        const result = await page.evaluate(() => Promise.race([
          window.perfResult,
          new Promise((_, reject) => setTimeout(() => reject(Error('display milestone timed out')), 10000)),
        ])).catch(async error => {
          const rows = await page.locator('#groups .row[data-session]').count();
          throw new Error(`${operation}: ${error.message}. Sidebar rows: ${rows}, full lists: ${fullLists}. Page errors: ${errors.join(', ')}. Script responses: ${failedScripts.join(', ')}`);
        });
        if (iteration >= 0) raw.push({ iteration, operation, ...result, fullLists: fullLists - recordedFullLists });
        recordedFullLists = fullLists;
      };
      await page.goto(rig.url);
      await collect('startup');
      await page.evaluate(() => {
        const dialog = document.getElementById('onboardingDialog');
        if (dialog.open) dialog.close();
      });
      // The first list paint can precede creation and selection of the initial
      // empty conversation. Measure later clicks from the prepared screen.
      const initialSelection = await page.locator('#groups .row.sel[data-session]:not([data-session^="pending-"])')
        .getAttribute('data-session');
      await settle('#groups', '#thread');
      if (iteration === -1 && !checkOnly) {
        // Size the startup graph once its background imports are also complete.
        await page.waitForLoadState('networkidle');
        initialPaths = await page.evaluate(() => [...new Set(performance.getEntriesByType('resource')
          .map(entry => new URL(entry.name)).filter(url => url.origin === location.origin && /\.m?js$/.test(url.pathname))
          .map(url => url.pathname))].sort());
      }
      for (const [id, content, operation] of messages) {
        const selector = `#groups .row[data-session="${id}"]`;
        await page.locator(selector).evaluate((node, { selector, content, operation }) => {
          window.perfWatch(operation, {
            first: { selector: selector + '.sel' },
            editable: { selector: '#prompt', editable: true },
            body: { selector: '#thread', content },
          });
          node.click();
        }, { selector, content, operation });
        await collect(operation);
        // Prior history can still be adding or sizing rows after its body is
        // visible. Let that work finish before timing the next click.
        await settle('#thread');
      }

      for (const [id, operation] of [['faceChannels', 'switchToBot'], ['faceChats', 'switchToChat']]) {
        await page.locator('#' + id).evaluate((node, operation) => {
          window.perfWatch(operation, { first: { selector: '#' + node.id + '[aria-pressed="true"]' } });
          node.click();
        }, operation);
        await collect(operation);
      }

      const status = iteration % 2 ? 'Fixture A' : 'Fixture B';
      await page.locator(`#groups .row[data-session="${ordinary}"]`).dispatchEvent('contextmenu', { clientX: 120, clientY: 160 });
      await page.getByText('Change status', { exact: true }).click();
      const statusInput = page.getByPlaceholder('New status', { exact: true });
      await statusInput.fill(status);
      const statusRow = `[data-side-key="group:${status}"] .row[data-session="${ordinary}"]`;
      await statusInput.evaluate((node, selector) => {
        node.addEventListener('keydown', () => window.perfWatch('changeStatus', { first: { selector } }), { capture: true, once: true });
      }, statusRow);
      const statusStart = performance.now();
      await statusInput.press('Enter');
      async function statusConfirmed() {
        if (!stage3Confirmations) return;
        await expectStatus();
        await page.locator(statusRow).and(page.locator('.row:not(.pending-row)')).waitFor();
        return performance.now() - statusStart;
      }
      const [, statusMs] = await Promise.all([collect('changeStatus'), statusConfirmed()]);
      await expectStatus();
      await settle('#groups', '#thread');
      writes.clear();
      countWrites = true;
      const create = page.locator('#newSession');
      const creationLog = stage3Confirmations ? rig.server.mark() : null;
      await create.evaluate(node => {
        window.perfWatch('createSession', { first: { selector: '#prompt:focus', editable: true, empty: true } });
        node.click();
      });
      await collect('createSession');
      const created = await expectWrite('newSession');
      await page.locator(`#groups .row.sel[data-session="${created.response.result.sessionId}"]`).waitFor();
      await settle('#groups', '#thread');
      if (iteration >= 0) Object.assign(raw.at(-1), {
        hostRoundTrip: created.ms, requests: operationRequests.splice(0),
      });
      const prompt = 'echo:stage 3b fixture';
      const sendMark = rig.client.mark();
      await page.locator('#prompt').fill(prompt);
      await page.locator('#send').evaluate((node, content) => {
        window.perfWatch('sendMessage', { first: { selector: '#thread', content } });
        node.click();
      }, prompt);
      await collect('sendMessage');
      const accepted = await expectWrite('sendMessage');
      await settle('#thread');
      if (iteration >= 0) Object.assign(raw.at(-1), {
        hostRoundTrip: accepted.ms, requests: operationRequests.splice(0),
      });
      if (stage3Confirmations) {
        const phaseLog = await rig.server.waitLine(/^\[perf-session-creation\] /, { from: creationLog, ms: 2000 });
        const creationPhases = JSON.parse(phaseLog.line.slice('[perf-session-creation] '.length));
        await page.locator('#cwdChip').click();
        const folderInput = page.locator('#cwdPop .cpath');
        await folderInput.fill(folder);
        const folderStart = performance.now();
        await folderInput.press('Enter');
        const folderWrite = await expectWrite('setTurnSettings');
        await page.locator('#cwdChip:not(.saving) .v', { hasText: path.basename(folder) }).waitFor();
        if (iteration >= 0) confirmations.push({
          statusMs, folderMs: performance.now() - folderStart, folderRoundTrip: folderWrite.ms,
          creationRoundTrip: created.ms, creationPhases,
        });
      }
      assert.deepEqual(errors, []);
      if (saveTrace) {
        const origin = await page.evaluate(() => performance.timeOrigin);
        const prefix = output.replace(/\.json$/, '') + '-' + iteration;
        await saveTrace(prefix + '.trace.json.gz');
        await writeFile(prefix + '.wire.json', JSON.stringify({ origin, wire }, null, 2));
      }
      // Each browser context starts with the same two fixture conversations. Earlier
      // iterations must not push those rows out of the virtual viewport.
      if (iteration + 1 < iterations && !checkOnly) {
        const createdId = created.response.result.sessionId;
        await rig.client.waitFor(event => event.type === 'turnEnd' && event.sessionId === createdId, { from: sendMark });
        await rig.client.cmd('deleteSession', { sessionId: createdId });
        if (initialSelection !== ordinary && initialSelection !== large && initialSelection !== createdId) {
          await rig.client.cmd('deleteUnsentSession', { sessionId: initialSelection });
        }
        await rig.client.cmd('setStatus', { sessionId: ordinary, status: '' });
      }
      async function settle(...selectors) {
        await page.evaluate(selectors => new Promise((resolve, reject) => {
          let timer;
          const delay = 120;
          const observer = new MutationObserver(schedule);
          const timeout = setTimeout(() => {
            observer.disconnect();
            clearTimeout(timer);
            reject(new Error(`screen did not settle: ${selectors.join(', ')}`));
          }, 10000);
          function schedule() {
            clearTimeout(timer);
            timer = setTimeout(() => {
              clearTimeout(timeout);
              observer.disconnect();
              requestAnimationFrame(() => resolve());
            }, delay);
          }
          for (const selector of selectors) {
            observer.observe(document.querySelector(selector), {
              childList: true, subtree: true, ...(selector === '#thread' && { attributeFilter: ['class'] }),
            });
          }
          schedule();
        }), selectors);
      }
      async function expectStatus() {
        for (let n = 0; n < 100 && !lastStatus; n++) await new Promise(resolve => setTimeout(resolve, 20));
        assert(lastStatus?.ok, 'host did not accept the status change');
      }
      async function expectWrite(command) {
        for (let n = 0; n < 100 && !writes.has(command); n++) await new Promise(resolve => setTimeout(resolve, 20));
        const write = writes.get(command);
        assert(write?.response.ok, `host did not accept ${command}`);
        return write;
      }
    } finally {
      await context.close();
    }
  }
  if (checkOnly) console.log('Display milestones passed in one browser context.');
  else sizes = await collectSizes();
} finally {
  const chromium = rig.browser.version();
  await rig.close();
  if (!checkOnly) {
    const summary = summarize(raw);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify({
      commit: process.env.PLEIAD_PERF_COMMIT ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: target, encoding: 'utf8' }).trim(),
      script: execFileSync('git', ['hash-object', fileURLToPath(import.meta.url)], { cwd: root, encoding: 'utf8' }).trim(),
      fixture: execFileSync('git', ['hash-object', fixturePath], { cwd: root, encoding: 'utf8' }).trim(),
      node: process.version, platform: process.platform, chromium,
      viewport, iterations, listSize, historyDelay, sizes, raw, summary,
      ...(stage3Confirmations && { confirmations }),
    }, null, 2));
    console.log(JSON.stringify(summary, null, 2));
  }
}

async function collectSizes() {
  const base = new URL(rig.url);
  const fetchAsset = (name, headers) => {
    const url = new URL(name, base);
    url.search = base.search;
    return fetch(url, { headers }).catch(error => {
      const { exitCode, signalCode } = rig.server.child;
      throw new Error(`Cannot fetch ${url.pathname} after browser trials (host exit: ${exitCode}, signal: ${signalCode})`, { cause: error });
    });
  };
  let initialJs = 0;
  for (const name of initialPaths) {
    const response = await fetchAsset(name);
    assert(response.ok, `cannot measure ${name}`);
    initialJs += gzipSync(Buffer.from(await response.arrayBuffer()), { level: 6 }).length;
  }
  const bundle = await fetchAsset('/static-bundle', { 'accept-encoding': 'gzip' });
  assert(bundle.ok && bundle.headers.get('content-encoding') === 'gzip', 'host must serve a compressed static bundle');
  const staticGzip = Number(bundle.headers.get('content-length'));
  const bytes = Buffer.from(await bundle.arrayBuffer());
  assert(staticGzip > 0 && bytes.length <= BUNDLE_MAX_BYTES);
  const { key, files } = decodeBundle(bytes);
  assert.equal(bundle.headers.get(BUNDLE_KEY_HEADER), key);
  const html = files.get('/index.html').body.toString();
  assert.match(html, /<meta name="pleiad-build" content="[^"]+"/);
  for (const name of ['/generated/react.mjs', '/generated/store.mjs']) {
    if ((await fetchAsset(name)).ok) assert(files.has(name), name);
  }
  for (const [, name] of html.matchAll(/href="(\/generated\/[^"]+\.css)"/g)) assert(files.has(name), name);
  const cached = await fetchAsset('/static-bundle', { 'accept-encoding': 'gzip' });
  assert.equal(cached.headers.get(BUNDLE_KEY_HEADER), key);
  await cached.body.cancel();
  const reuse = new URL('/static-bundle', base);
  reuse.search = base.search;
  reuse.searchParams.set('have', key);
  assert.equal((await fetch(reuse)).status, 304);
  return { initialJs: initialJs, staticGzip, staticBytes: bytes.length, initialPaths, key };
}
