// Hidden Chromium window: execute the actual packaged client, not a DOM mock.
require('../lib/source-read-guard.cjs');
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { startupDeadlineMs, startupTimeoutMs } = require('../lib/ui-startup-timeout.cjs');
if (!app) throw new Error('Unset ELECTRON_RUN_AS_NODE');

const RENDER_WAIT_MS = 25000;
const RENDER_POLL_MS = 100;
const STARTUP_SETTLE_MS = 1000;
const RENDER_TRACE_INTERVAL_MS = 5000;

app.setPath('userData', path.join(process.env.PLEIAD_SMOKE_PROFILE, 'chromium'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
const errors = [];
const startedAt = Date.now();
const startupDeadline = startupDeadlineMs(process.env, startedAt);
const traceRender = process.env.PLEIAD_SMOKE_RENDER_TRACE === '1';
const marks = [];
let win;
let finished = false;
let stage = 'Electron ready';
let renderDiagnostics = null;
const timer = setTimeout(() => finish(1, 'UI startup timed out'), startupTimeoutMs(process.env, startedAt));
function elapsedMs() {
  return Date.now() - startedAt;
}
function mark(name) {
  marks.push({ name, elapsedMs: elapsedMs() });
}
function finish(code, detail, render = renderDiagnostics) {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  const result = { ok: code === 0, detail, stage, errors };
  if (render && (code !== 0 || traceRender)) result.render = render;
  console.log(JSON.stringify(result));
  if (code && win && process.env.PLEIAD_SMOKE_SHOT) {
    win.capturePage().then(image => fs.writeFileSync(process.env.PLEIAD_SMOKE_SHOT, image.toPNG())).catch(() => {}).finally(() => app.exit(code));
  } else app.exit(code);
}

function probeSource(fixture) {
  return `(() => {
    const visible = e => Boolean(e && e.getBoundingClientRect().width && e.getBoundingClientRect().height);
    const p = document.querySelector('#prompt');
    const box = document.querySelector('#cbox');
    const busy = document.querySelector('#composerBusy');
    const rows = [...document.querySelectorAll('.row[data-session]')];
    const expected = ${JSON.stringify(fixture)};
    return {
      readyState: document.readyState === 'complete' ? 2 : document.readyState === 'interactive' ? 1 : 0,
      rows: rows.length,
      visibleRows: rows.filter(visible).length,
      fixtureMatch: !expected || rows.some(r => r.dataset.session === expected),
      prompt: Boolean(p),
      promptVisible: visible(p),
      promptUsable: Boolean(p && !p.disabled && !p.readOnly),
      promptEditable: Boolean(p && p.isContentEditable),
      promptDisabled: Boolean(p && p.disabled),
      promptReadOnly: Boolean(p && p.readOnly),
      composer: Boolean(box),
      composerVisible: visible(box),
      composerAriaBusy: Boolean(box && box.hasAttribute('aria-busy')),
      composerBusyVisible: visible(busy),
      onboardingOpen: Boolean(document.querySelector('#onboardingDialog')?.open),
      completePresent: Boolean(document.querySelector('#completeSetup')),
      completeEnabled: Boolean(document.querySelector('#completeSetup') && !document.querySelector('#completeSetup').disabled),
      openDialogs: [...document.querySelectorAll('dialog')].filter(dialog => dialog.open).length,
      scripts: document.scripts.length,
      stylesheets: document.styleSheets.length,
      resources: performance.getEntriesByType('resource').length,
      documentHeight: document.documentElement ? document.documentElement.scrollHeight : 0
    };
  })()`;
}

function renderReady(sample) {
  return sample.promptVisible && sample.promptUsable && !sample.composerAriaBusy && sample.rows > 0 && sample.fixtureMatch;
}

function renderMissing(sample) {
  return {
    visiblePrompt: !sample.promptVisible,
    usablePrompt: !sample.promptUsable,
    idleComposer: sample.composerAriaBusy,
    sessionRow: sample.rows < 1,
    fixtureRow: !sample.fixtureMatch
  };
}

app.whenReady().then(async () => {
  mark('ready');
  win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  mark('window');
  const wc = win.webContents;
  await win.loadURL('about:blank');
  mark('blank');
  wc.on('did-fail-load', (_event, code, description) => errors.push(`Load failed ${code}: ${description}`));
  wc.on('render-process-gone', (_event, details) => finish(1, `Renderer exited: ${details.reason}`));
  stage = 'Attach debugger';
  wc.debugger.attach('1.3');
  mark('debugger');
  wc.debugger.on('message', (_event, method, params) => {
    if (method === 'Runtime.exceptionThrown') {
      const d = params.exceptionDetails;
      errors.push(d.exception?.description || d.text);
    }
  });
  stage = 'Enable runtime';
  await wc.debugger.sendCommand('Runtime.enable');
  mark('runtime');
  stage = 'Load packaged UI';
  await win.loadURL(process.env.PLEIAD_SMOKE_URL);
  mark('loaded');
  const reactAssets = await wc.executeJavaScript(`import('/generated/react.mjs').then(async entry =>
    typeof entry.mountConversation === 'function' && document.querySelector('link[href^="/generated/"]')?.sheet != null)`);
  mark('react-assets');
  if (!reactAssets) throw new Error('React entry or CSS did not load');
  stage = 'Wait for session list and composer';
  const fixture = process.env.PLEIAD_SMOKE_SESSION || '';
  const waitStartedAt = Date.now();
  const useSharedDeadline = process.platform === 'darwin' && process.arch === 'x64';
  const fixedUntil = waitStartedAt + RENDER_WAIT_MS;
  const sharedUntil = startupDeadline - STARTUP_SETTLE_MS - RENDER_POLL_MS;
  const until = useSharedDeadline ? sharedUntil : fixedUntil;
  const samples = [];
  let userClickAttempted = false;
  let userClickEnabled = false;
  let userClicked = false;
  let userClickError = false;
  let userClickWaitMs = null;
  let lastSample = null;
  let lastTraceAt = -RENDER_TRACE_INTERVAL_MS;
  let lastTraceKey = '';
  let previousWaitMs = 0;
  renderDiagnostics = {
    sharedDeadline: useSharedDeadline,
    waitLimitMs: until - waitStartedAt,
    marks,
    samples
  };
  const probe = async () => {
    const raw = await wc.executeJavaScript(probeSource(fixture));
    const now = Date.now();
    return {
      elapsedMs: now - startedAt,
      waitMs: now - waitStartedAt,
      remainingMs: until - now,
      ...raw,
      missing: renderMissing(raw)
    };
  };
  const note = (sample, force = false) => {
    const key = JSON.stringify([
      sample.readyState, sample.rows, sample.visibleRows, sample.fixtureMatch,
      sample.promptVisible, sample.promptUsable, sample.promptEditable, sample.promptDisabled,
      sample.composerAriaBusy, sample.composerBusyVisible, sample.onboardingOpen, sample.openDialogs
    ]);
    if (force || key !== lastTraceKey || sample.waitMs - lastTraceAt >= RENDER_TRACE_INTERVAL_MS) {
      samples.push(sample);
      lastTraceAt = sample.waitMs;
      lastTraceKey = key;
    }
  };
  while (Date.now() < until) {
    if (errors.length) throw new Error('Unhandled JavaScript exception');
    const sample = await probe();
    const crossedFallback = previousWaitMs < RENDER_WAIT_MS && sample.waitMs >= RENDER_WAIT_MS;
    note(sample, crossedFallback);
    previousWaitMs = sample.waitMs;
    lastSample = sample;
    if (!fixture && !userClickAttempted && sample.waitMs >= RENDER_WAIT_MS && sample.onboardingOpen) {
      userClickAttempted = true;
      userClickEnabled = sample.completeEnabled;
      userClickWaitMs = sample.waitMs;
      if (sample.completeEnabled) {
        try { userClicked = await wc.executeJavaScript(`document.querySelector('#completeSetup')?.click() === undefined`) === true; }
        catch { userClickError = true; }
      }
    }
    const userProgress = { userClickAttempted, userClickEnabled, userClicked, userClickError, userClickWaitMs };
    if (renderReady(sample)) {
      note(sample, true);
      // Let deferred startup work and rejected promises run before accepting.
      await new Promise(resolve => setTimeout(resolve, STARTUP_SETTLE_MS));
      if (errors.length) throw new Error('Unhandled JavaScript exception');
      renderDiagnostics = { ...renderDiagnostics, ...userProgress, final: sample, finalWaitMs: sample.waitMs, finalRemainingMs: startupDeadline - Date.now() };
      return finish(0, fixture ? 'Persisted session and composer rendered' : 'Fresh session list and composer rendered');
    }
    await new Promise(resolve => setTimeout(resolve, RENDER_POLL_MS));
  }
  if (!errors.length) {
    try {
      const finalSample = await probe();
      note(finalSample, true);
      lastSample = finalSample;
    } catch {}
  }
  renderDiagnostics = {
    ...renderDiagnostics,
    timedOut: true,
    last: lastSample,
    finalWaitMs: lastSample ? lastSample.waitMs : null,
    finalRemainingMs: startupDeadline - Date.now(),
    userClickAttempted, userClickEnabled, userClicked, userClickError, userClickWaitMs
  };
  throw new Error('Session list or usable composer did not render');
}).catch(error => finish(1, error.message, renderDiagnostics));
