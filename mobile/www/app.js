// The shell's host list and pairing (docs/remote.md §8.2). Talks only to the native PleiadRemote plugin
// (mobile/android/.../PleiadRemotePlugin.kt) and the ML Kit barcode plugin. Plugins come from Capacitor's global proxy
// (no bundler): window.Capacitor.Plugins.X.
(function () {
  const { t, apply, ago, lang } = window.shellI18n;
  const $ = id => document.getElementById(id);
  const Plugins = window.Capacitor?.Plugins ?? {};
  const Remote = Plugins.PleiadRemote;
  const Scanner = Plugins.BarcodeScanner;
  const Plus = Plugins.PleiadPlus;
  const hosts = new Map();      // hostId -> record (+ state)
  let pairingActive = false;
  let pairHostName = '';
  const notes = new Map();      // hostId -> note on the row until the next try (a Plus host declined this device)

  apply(document);
  $('privacy').href = t('hosts.privacyUrl');

  function show(view) {
    $('list').hidden = view !== 'list';
    $('pair').hidden = view !== 'pair';
    $('notify').hidden = view !== 'notify';
    $('plusPlan').hidden = view !== 'plusPlan';
  }

  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { el.hidden = true; }, 3500);
  }

  function errorText(e) {
    const code = e?.code || 'internal';
    // 読めないコードの訳（e.data.detail は PairingCodec.parse の sub）。アプリの入れ方の QR はデスクトップでペアリングの QR と並ぶので言い分ける
    if (code === 'payload' && e?.data?.detail === 'installLink') return t('err.payload.installLink');
    if (code === 'payload' && e?.data?.detail === 'unsupportedVersion') return t('err.payload.unsupportedVersion');
    return t(`err.${code}`, { detail: e?.message ?? '' }) || t('err.internal', { detail: e?.message ?? code });
  }

  // ── host list ──

  function label(h) { return h.label || h.hostName || h.hostId.slice(0, 8); }

  // A host paired both ways is one row (`both`); `via` is the route a tap opens it with. Its state names that route.
  function stateLine(h) {
    const s = routeState(h);
    if (!h.both || !s.st) return s;
    return { st: `${s.st} · ${t(h.via === 'plus' ? 'hosts.route.plus' : 'hosts.route.own')}`, when: s.on ? '' : s.when, on: s.on };
  }

  function routeState(h) {
    if (h.via === 'plus') {
      const st = h.state === 'signed-out' ? t('plus.notSignedIn')
        : h.state === 'blocked' ? t('plus.noRelay')
        : h.state === 'limit' ? t('plus.limit')
        : h.state === 'update' ? t('plus.update')
        : h.state === 'removed' ? t('plus.removed')
        : h.state === 'paused' ? (pstate?.plus === 'maintenance' ? t('plus.maintenance') : t('plus.temporarilyUnavailable'))
        : h.state === 'reapprove' ? t('plus.reapprove')
        : h.state === 'revoked' ? t('plus.revoked')
        : h.state === 'readmit' || h.state === 'connecting' ? t('plus.connecting')
        : h.state === 'offline' ? t('plus.unreachable') : t(h.online ? 'plus.online' : 'plus.offlineHost');
      const when = h.lastConnectedAt ? t('hosts.lastUsed', { when: ago(h.lastConnectedAt) }) : t('hosts.neverUsed');
      return { st, when, on: !!h.online };
    }
    const st = h.state && h.state !== 'closed' && h.state !== 'stopped' ? t(`state.${h.state}`) : '';
    const when = h.lastConnectedAt ? t('hosts.lastUsed', { when: ago(h.lastConnectedAt) }) : t('hosts.neverUsed');
    return { st, when, on: h.state === 'connected' };
  }

  const DOTS = '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/></svg>';

  function render() {
    const box = $('hosts');
    box.replaceChildren();
    const list = [...hosts.values()].sort((a, b) => {
      if (a.lastConnectedAt || b.lastConnectedAt) return (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0);
      const ap = a.via === 'plus', bp = b.via === 'plus';
      if (ap !== bp) return ap ? 1 : -1;
      return ap ? 0 : (b.pairedAt ?? 0) - (a.pairedAt ?? 0);
    });
    $('empty').hidden = list.length > 0;
    box.hidden = list.length === 0;
    for (const h of list) {
      const row = document.createElement('div');
      row.className = 'host';
      row.setAttribute('role', 'listitem');
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'open';
      const nm = document.createElement('div');
      nm.className = 'nm';
      nm.textContent = label(h);
      const { st, when, on } = stateLine(h);
      const line = document.createElement('div');
      line.className = 'st';
      const dot = document.createElement('span');
      dot.className = `dot${on ? ' on' : ''}`;
      dot.hidden = !st;
      const note = notes.get(h.hostId);
      line.append(dot, document.createTextNode(note ?? [st, when].filter(Boolean).join(' · ')));
      if (note || h.state === 'revoked' || h.state === 'reapprove' || h.state === 'removed') line.classList.add('warn');
      open.append(nm, line);
      open.onclick = () => openHost(h);
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'ib more';
      more.innerHTML = DOTS;
      more.setAttribute('aria-label', t('hosts.more', { host: label(h) }));
      more.onclick = e => { e.stopPropagation(); hostMenu(h, more); };
      row.append(open, more);
      box.append(row);
    }
  }

  // list() reads run side by side (iOS reads on a concurrent queue): one that started before sign-in finished (no Plus hosts)
  // can return after a newer one, so a read older than the list on screen is dropped
  let listSeq = 0, shownSeq = 0;
  async function refresh() {
    if (!Remote) return;
    const seq = ++listSeq;
    try {
      const { hosts: list, plusError } = await Remote.list();
      if (seq < shownSeq) return;
      shownSeq = seq;
      hosts.clear();
      for (const h of list) hosts.set(h.hostId, h);
      const banner = $('hostBanner');
      banner.textContent = plusError === 'no-relay' ? t('plus.noRelay') : plusError ? t('plus.unreachable') : '';
      banner.hidden = !banner.textContent;
      $('empty').textContent = pstate?.login === 'in' && pstate?.status === 'plus' && list.length === 0 ? t('hosts.plusEmpty') : t('hosts.empty');
      render();
    } catch (e) { toast(errorText(e)); }
  }

  // A Plus host this device is not allowed on yet (or must be allowed on again, or that revoked it) is asked on its screen first.
  const ASK_PLUS = new Set(['unpaired', 'reapprove', 'revoked']);

  async function openHost(h) {
    if (h.via === 'plus' && ASK_PLUS.has(h.state)) { await askPlus(h); return; }
    if (h.state === 'revoked') { startPair(); return; }
    try { await Remote.open({ hostId: h.hostId, via: h.via }); } catch (e) {
      if (h.via === 'plus' && (e?.code === 'plus-unpaired' || e?.code === 'plus-reapprove')) { await askPlus(h); return; }
      toast(errorText(e));
    }
  }

  /** The QR pairing's wait screen for a Plus host: the host shows the same code in its approval window. */
  async function askPlus(h) {
    if (pairingActive) return;
    pairingActive = true;
    pairHostName = label(h);
    notes.delete(h.hostId);
    pairError('');
    $('waitLead').textContent = t('pair.connecting');
    $('waitCode').textContent = '';
    $('waitNote').textContent = '';
    pairStep('wait');
    show('pair');
    try {
      await Remote.admit({ hostId: h.hostId });
      pairingActive = false;
      show('list');
      await refresh();
      await Remote.open({ hostId: h.hostId, via: 'plus' });
    } catch (e) {
      pairingActive = false;
      show('list');
      // a declined key is kept out for an hour on the host; a Plus request is made again from this list, not with a new code
      if (e?.code === 'denied') notes.set(h.hostId, t('err.plus-denied'));
      else if (e?.code === 'expired' || e?.code === 'timeout') notes.set(h.hostId, t('err.plus-expired'));
      else if (e?.code === 'unknown-host') notes.set(h.hostId, t('err.plus-removed'));
      else if (e?.code !== 'aborted') toast(errorText(e));
      render(); // show the reason now: the list read below can take a while
      await refresh();
    }
  }

  function closeMenus() { document.querySelectorAll('.menu').forEach(m => m.remove()); }

  function hostMenu(h, anchor) {
    closeMenus();
    const menu = document.createElement('div');
    menu.className = 'menu';
    menu.setAttribute('role', 'menu');
    const item = (text, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.textContent = text;
      b.onclick = () => { closeMenus(); fn(); };
      menu.append(b);
    };
    item(t('hosts.rename'), async () => {
      const v = window.prompt(t('hosts.renamePrompt'), label(h));
      if (v == null) return;
      try { await Remote.rename({ hostId: h.hostId, label: v, via: h.both ? 'both' : h.via }); await refresh(); } catch (e) { toast(errorText(e)); }
    });
    if (h.via === 'own' || h.both) item(t('hosts.remove'), async () => {
      if (!window.confirm(t('hosts.removeConfirm', { host: label(h) }))) return;
      try { await Remote.remove({ hostId: h.hostId, via: 'own' }); await refresh(); } catch (e) { toast(errorText(e)); }
    });
    const r = anchor.getBoundingClientRect();
    menu.style.top = `${r.bottom + window.scrollY + 4}px`;
    menu.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
    document.body.append(menu);
    menu.querySelector('button')?.focus();
  }
  document.addEventListener('click', e => { if (!e.target.closest?.('.menu')) closeMenus(); });

  // ── pairing ──

  function pairStep(step) {
    $('pairStart').hidden = step !== 'start';
    $('pairConfirm').hidden = step !== 'confirm';
    $('pairWait').hidden = step !== 'wait';
  }

  function pairError(text) {
    const el = $('pairError');
    el.textContent = text || '';
    el.hidden = !text;
  }

  function startPair() {
    pairError('');
    $('code').value = '';
    $('scanNote').hidden = true;
    pairStep('start');
    show('pair');
  }

  async function scan() {
    pairError('');
    $('scanNote').hidden = true;
    if (!Scanner) { pairError(t('pair.scanFailed')); return; }
    try {
      const perm = await Scanner.requestPermissions();
      if (perm?.camera && perm.camera !== 'granted' && perm.camera !== 'limited') { pairError(t('pair.cameraDenied')); return; }
      const avail = await Scanner.isGoogleBarcodeScannerModuleAvailable().catch(() => ({ available: true }));
      if (!avail.available) {
        Scanner.installGoogleBarcodeScannerModule().catch(() => {});
        $('scanNote').textContent = t('pair.scanUnavailable');
        $('scanNote').hidden = false;
        return;
      }
      const { barcodes } = await Scanner.scan({ formats: ['QR_CODE'] });
      const text = barcodes?.[0]?.rawValue ?? barcodes?.[0]?.displayValue ?? '';
      if (!text) return;   // closed the scanner
      await confirmThenPair(text, { ask: false });
    } catch (e) {
      const msg = String(e?.message ?? '');
      if (/cancel/i.test(msg)) return;
      pairError(/module/i.test(msg) ? t('pair.scanUnavailable') : t('pair.scanFailed'));
    }
  }

  /** Check the payload; ask first when it came from outside the app (a link), then pair. */
  async function confirmThenPair(payload, { ask }) {
    pairError('');
    let info;
    try { info = await Remote.parse({ payload }); } catch (e) { pairStep('start'); show('pair'); pairError(errorText(e)); return; }
    pairHostName = info.hostName || info.hostId.slice(0, 8);
    if (!ask && !info.known) return pair(payload);
    $('confirmName').textContent = pairHostName;
    $('confirmRelay').textContent = info.relayUrl;
    $('confirmKnown').hidden = !info.known;
    $('confirmYes').onclick = () => pair(payload);
    pairStep('confirm');
    show('pair');
  }

  async function pair(payload) {
    if (pairingActive) return;
    pairingActive = true;
    pairError('');
    $('waitLead').textContent = t('pair.connecting');
    $('waitCode').textContent = '';
    $('waitNote').textContent = '';
    pairStep('wait');
    show('pair');
    try {
      const { host } = await Remote.pair({ payload });
      pairingActive = false;
      toast(t('pair.done', { host: host.label || host.hostName || pairHostName }));
      await refresh();
      show('list');
    } catch (e) {
      pairingActive = false;
      pairStep('start');
      if (e?.code !== 'aborted') pairError(errorText(e));
    }
  }

  function onPairCode({ code }) {
    if (!pairingActive || !/^\d{6}$/.test(code ?? '')) return;
    $('waitLead').textContent = t('pair.approveOn', { host: pairHostName });
    $('waitCode').textContent = `${code.slice(0, 3)} ${code.slice(3)}`;
    $('waitNote').textContent = t('pair.codeNote');
  }

  async function cancelPair() {
    if (pairingActive) { try { await Remote.cancelPair(); } catch {} }
  }

  async function takeLink() {
    try {
      const { payload } = await Remote.takePairLink();
      if (payload) await confirmThenPair(payload, { ask: true });
    } catch {}
  }

  // ── notifications while away (ADR 0086) ──
  // Settings are per device and live natively (the notification service reads them); the host is told by the service.
  // Turning on asks for the notification permission then (never at install) and starts the service.

  let nstate = null;
  let deniedOnce = false;

  function paintNotify() {
    const s = nstate?.settings ?? {};
    const granted = nstate?.permission === 'granted';
    const master = s.enabled === true && granted;
    for (const b of document.querySelectorAll('#notify .sw')) {
      const k = b.dataset.opt;
      b.setAttribute('aria-checked', String(k === 'enabled' ? master : s[k] === true));
    }
    for (const g of document.querySelectorAll('#notify .dep')) g.classList.toggle('off', !master);
    $('notifyDenied').hidden = granted || !(s.enabled === true || deniedOnce);
  }

  async function loadNotify() {
    if (!Remote?.notifyState) return;
    try { nstate = await Remote.notifyState(); paintNotify(); } catch {}
  }

  async function toggleNotify(key) {
    if (!Remote?.notifyState || !nstate) return;
    const on = key === 'enabled' ? nstate.enabled === true : nstate.settings?.[key] === true;
    try {
      if (key === 'enabled' && !on) {
        const r = await Remote.notifyEnable();
        deniedOnce = r.ok !== true;
        nstate = r.state ?? nstate;
      } else {
        nstate = await Remote.notifyUpdate({ [key]: !on });
      }
    } catch {}
    paintNotify();
  }

  document.querySelectorAll('#notify .srow').forEach(row => {
    row.onclick = e => { if (e.target.closest('.link')) return; toggleNotify(row.dataset.row); };
  });
  $('notifyOpen').onclick = () => { show('notify'); loadNotify(); };
  $('notifyBack').onclick = () => show('list');
  $('notifySystem').onclick = () => Remote.notifyOpenSystemSettings?.();

  // ── Pleiad Plus (docs/plus.md "Android") ──
  // The native PleiadPlus plugin owns the session; the page paints state() / the `state` event.

  let pstate = null;

  const platform = window.Capacitor?.getPlatform?.() === 'ios' ? 'ios' : 'android';
  const contractStates = ['active', 'canceling', 'past_due'];
  const dateKeys = { active: 'renewsAt', canceling: 'endsAt', past_due: 'graceEndsAt' };
  let billingFeedback = null;
  let billingWaiting = false;
  let billingRequest = null;

  function hasPlan(s) {
    return s.plus === 'on' && s.status !== 'disabled' && (s.billing || s.plan?.id === 'internal');
  }

  function setPlusState(next) {
    if (pstate?.uid !== next.uid || next.login !== 'in') {
      billingFeedback = null;
      billingWaiting = false;
      billingRequest = null;
      acctSheet(false);
      if (!$('plusPlan').hidden) show('list');
    }
    pstate = next;
    if (next.billing?.state === 'pending' || contractStates.includes(next.billing?.state)) billingWaiting = false;
    paintPlus();
    if (!$('acctSheet').hidden) acctSheet(true);
    paintPlan();
    refresh();
  }

  function descriptionList(list, rows) {
    list.replaceChildren();
    for (const [label, value] of rows) {
      const term = document.createElement('dt');
      term.textContent = t('billing.' + label);
      const description = document.createElement('dd');
      description.textContent = value;
      list.append(term, description);
    }
  }

  function paintPlan() {
    if ($('plusPlan').hidden) return;
    const s = pstate;
    if (s?.login !== 'in' || !hasPlan(s)) { show('list'); return; }
    const card = $('plusPlanCard');
    card.replaceChildren();
    const billing = s.billing;
    const invited = billing?.state === 'invited' || s.plan?.id === 'internal';
    const state = invited ? 'invited' : billing?.state;
    const store = t('billing.' + platform);
    const num = new Intl.NumberFormat(lang);
    const text = (tag, value, className = '') => {
      const el = document.createElement(tag);
      el.className = className;
      el.textContent = value;
      card.append(el);
      return el;
    };
    const button = (label, action, primary = false) => {
      const el = text('button', label, primary ? 'btn fill' : 'btn');
      el.type = 'button';
      el.disabled = !!billingRequest;
      el.onclick = action;
    };
    if (invited) text('strong', t('billing.invitedPlan'));
    text('p', s.email || '', 'weak');
    const price = s.price;
    if (invited || (price?.currency === 'JPY' && price.interval === 'month' && price.taxIncluded && Number.isFinite(price.amount))) {
      const p = text('p', '');
      const strong = document.createElement('strong');
      strong.textContent = invited ? t('billing.free') : t('billing.monthlyStore', { amount: num.format(price.amount) });
      p.append(strong);
    }
    if (['none', 'pending', ...contractStates, 'invited'].includes(state)) {
      text('p', t('billing.' + state), state === 'past_due' ? 'error' : 'weak').setAttribute('role', 'status');
    }
    const report = billingFeedback;
    if (!invited && report) {
      text('p', t('billing.' + report), ['other', 'failed'].includes(report) ? 'error' : 'weak').setAttribute('role', 'status');
    }
    if (!invited && (state === 'pending' || billingWaiting)) {
      text('p', t('billing.confirmHint'), 'weak');
      button(t('billing.confirm'), () => runBilling('refresh'));
    }
    if (!invited && !billingWaiting && ['none', 'pending'].includes(state) && s.storeConfigured) {
      if (report === 'other') {
        text('p', t('billing.otherHint'), 'weak');
        if (s.billingSupport) button(t('billing.support'), () => openBilling());
      } else if (!billingRequest && billing.canPurchase?.store === true) {
        text('p', t('billing.renewal', { store }), 'weak');
        button(t('billing.buyStore', { store }), () => runBilling('purchase'), true);
      }
      button(t(billingRequest?.action === 'restore' ? 'billing.restoring' : 'billing.restore'), () => runBilling('restore'));
    }
    if (!invited && Array.isArray(billing?.contracts)) {
      billing.contracts.forEach((contract, index) => {
        if (!['pending', ...contractStates].includes(contract?.state) || !['web', 'ios', 'android'].includes(contract.source)) return;
        const source = t('billing.' + contract.source);
        const rows = [['source', source]];
        if (billing.contracts.length > 1) rows.push(['state', t('billing.' + contract.state)]);
        const key = dateKeys[contract.state];
        const date = new Date(contract[key] ?? NaN);
        if (Number.isFinite(date.getTime())) {
          const withTime = key === 'graceEndsAt';
          const value = new Intl.DateTimeFormat(lang, {
            timeZone: 'Asia/Tokyo', year: 'numeric', month: 'long', day: 'numeric',
            ...(withTime ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}),
          }).format(date);
          rows.push([key, withTime ? t('billing.jst', { date: value }) : value]);
        }
        descriptionList(text('dl', '', 'plan-details'), rows);
        if (contract.manage) {
          const label = contract.source === 'web' ? t('billing.manageWeb') :
            t(contract.state === 'past_due' ? 'billing.paymentStore' : 'billing.manageStore', { store: source });
          button(label, () => openBilling(index), true);
        }
      });
    }
    const limits = [];
    for (const key of ['hosts', 'devicesPerHost', 'creditsPerMonth', 'syncBytes']) {
      const value = s.limits?.[key];
      if (!Number.isFinite(value)) continue;
      const count = num.format(value);
      const formatted = {
        hosts: () => t('billing.hostsValue', { count }),
        devicesPerHost: () => t('billing.devicesValue', { count }),
        syncBytes: () => num.format(value / 1048576) + ' MiB',
      };
      limits.push([key, formatted[key]?.() ?? count]);
    }
    descriptionList($('plusLimits'), limits);
    $('plusLimits').hidden = $('plusLimitsLabel').hidden = !limits.length;
  }

  async function runBilling(action) {
    if (!pstate?.uid || billingRequest) return;
    const req = { uid: pstate.uid, action };
    billingFeedback = null;
    billingRequest = req;
    paintPlan();
    try {
      const { result } = await Plus.billingAction(req);
      if (billingRequest !== req) return;
      if (result === 'waiting') billingWaiting = !['pending', ...contractStates].includes(pstate.billing?.state);
      if (['restored', 'noPurchase', 'other', 'failed'].includes(result)) billingFeedback = result;
    } catch {
      if (billingRequest === req) billingFeedback = 'failed';
    } finally {
      if (billingRequest === req) { billingRequest = null; paintPlan(); }
    }
  }

  function openBilling(index) {
    const uid = pstate?.uid;
    if (!uid) return;
    Plus.openBilling(index === undefined ? { uid } : { uid, index })
      .catch(() => { if (pstate?.uid === uid) toast(t('billing.failed')); });
  }

  function paintPlus() {
    const box = $('plus');
    const circle = $('plusAccount');
    box.replaceChildren();
    const s = pstate;
    if (!s || s.plus === 'off') { box.hidden = true; circle.hidden = true; return; }
    const loggedIn = s.login === 'in';
    circle.hidden = !loggedIn;
    if (loggedIn) {
      circle.textContent = (s.email || '?').charAt(0).toUpperCase();
      circle.setAttribute('aria-label', s.email || t('plus.account'));
    }
    const msg = (key, cls) => {
      const p = document.createElement('p');
      p.className = cls;
      p.textContent = t(key);
      box.append(p);
    };
    const btn = (key, cls, fn, disabled) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.disabled = !!disabled;
      const span = document.createElement('span');
      span.textContent = t(key);
      b.append(span);
      b.onclick = fn;
      box.append(b);
    };
    const signIn = () => { Plus?.login().catch(e => toast(errorText(e))); };
    box.hidden = false;
    if (s.plus === 'unknown') {
      msg('plus.offline', 'weak');
      btn('plus.signin', 'add', signIn, true);
      return;
    }
    if (s.plus === 'maintenance') { msg('plus.maintenance', 'weak'); return; }
    if (s.plus === 'update') { msg('plus.update', 'weak'); return; }
    if (s.error === 'failed' || s.error === 'relogin') {
      msg(s.error === 'failed' ? 'plus.failed' : 'plus.relogin', 'error');
      btn('plus.retry', 'btn', signIn);
      return;
    }
    if (s.error === 'unreachable') msg('plus.unreachable', 'error');
    if (s.login === 'out') btn('plus.signin', 'add', signIn);
    else if (s.login === 'pending') msg('plus.signingIn', 'weak');
    else if ((s.status === 'free' && s.billing?.state !== 'pending') || s.status === 'disabled') {
      msg('plus.noRelay', 'weak');
      btn('plus.manage', 'btn', () => { Plus?.openAccount().catch(() => {}); });
    }
    box.hidden = box.children.length === 0;
  }

  function acctSheet(open) {
    const s = pstate;
    if (open) {
      if (s?.login !== 'in') return;
      $('acctPlus').hidden = !hasPlan(s);
      $('acctAvatar').textContent = (s.email || '?').charAt(0).toUpperCase();
      $('acctEmail').textContent = s.email || '';
      const prov = s.provider === 'google.com' ? t('plus.google') : s.provider === 'apple.com' ? t('plus.apple') : '';
      $('acctProvider').textContent = prov;
      $('acctProvider').hidden = !prov;
    }
    $('acctSheet').hidden = !open;
  }

  // ── wiring ──

  $('plusAccount').onclick = () => acctSheet(true);
  $('acctBack').onclick = () => acctSheet(false);
  $('acctPlus').onclick = () => { acctSheet(false); show('plusPlan'); paintPlan(); };
  $('plusPlanBack').onclick = () => { show('list'); acctSheet(true); };
  $('acctManage').onclick = () => { acctSheet(false); Plus?.openAccount().catch(() => {}); };
  $('acctLogout').onclick = () => { acctSheet(false); Plus?.logout().catch(() => {}); };

  $('add').onclick = startPair;
  $('scan').onclick = scan;
  $('usePaste').onclick = () => { const v = $('code').value.trim(); if (v) confirmThenPair(v, { ask: false }); };
  $('confirmNo').onclick = () => { pairStep('start'); show('list'); };
  $('pairCancel').onclick = cancelPair;
  $('pairBack').onclick = async () => { await cancelPair(); show('list'); };

  // Android back: close the pairing screen first, then let the app go to the background
  Plugins.App?.addListener?.('backButton', () => {
    if (!$('acctSheet').hidden) acctSheet(false);
    else if (!$('pair').hidden) { cancelPair(); show('list'); }
    else if (!$('plusPlan').hidden) $('plusPlanBack').click();
    else if (!$('notify').hidden) show('list');
    else Plugins.App.minimizeApp?.();
  });

  if (Remote) {
    Remote.addListener('status', s => {
      const h = hosts.get(s.hostId);
      // 'stopped' = the host window was left: reload so a stored revoked state (revokedAt) shows again
      if (!h || s.state === 'stopped') return refresh();
      h.state = s.state;
      if (s.state === 'connected') h.lastConnectedAt = Date.now();
      render();
    });
    Remote.addListener('pairCode', onPairCode);
    Remote.addListener('pairLink', takeLink);
    Remote.info().then(i => { $('plain').hidden = i.encrypted !== false; }).catch(() => {});
    // Coming back (from the system's notification settings, say): re-read what the system says
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh(); if (!$('notify').hidden) loadNotify(); } });
    let pullY = null;
    $('list').addEventListener('touchstart', e => { pullY = window.scrollY === 0 ? e.touches[0]?.clientY ?? null : null; }, { passive: true });
    $('list').addEventListener('touchend', e => {
      const endY = e.changedTouches[0]?.clientY;
      if (pullY != null && endY != null && endY - pullY > 72) refresh();
      pullY = null;
    }, { passive: true });
    refresh().then(takeLink);
  }
  if (Plus) {
    let sawEvent = false;
    Plus.addListener('state', s => { sawEvent = true; setPlusState(s); });
    Plus.state().then(s => { if (!sawEvent) setPlusState(s); }).catch(() => {});
  }
  show('list');
})();
