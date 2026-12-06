// The shell's boot screen (U-5-3): no host list, QR pairing, pasted registration codes or pair links.
// It asks the native shell for the first usable host (a PC first, otherwise the workspace cloud host) and stays
// only as the sign-in / wait / error surface while that host's chat opens in the host WebView.
(function () {
  const { t, apply, ago, lang } = window.shellI18n;
  const $ = id => document.getElementById(id);
  const Plugins = window.Capacitor?.Plugins ?? {};
  const Remote = Plugins.PleiadRemote;
  const Plus = Plugins.PleiadPlus;

  apply(document);
  $('privacy').href = t('hosts.privacyUrl');

  function show(view) {
    $('boot').hidden = view !== 'boot';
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
    return t(`err.${code}`, { detail: e?.message ?? '' }) || t('err.internal', { detail: e?.message ?? code });
  }

  // ── boot ──

  let booting = false;
  let bootAgain = false;

  function bootText(key, { error = false, retry = false, code = '' } = {}) {
    $('bootStatus').textContent = key ? t(key) : '';
    $('bootStatus').hidden = !key;
    $('bootError').textContent = error || '';
    $('bootError').hidden = !error;
    $('bootRetry').hidden = !retry;
    $('bootCode').textContent = code;
    $('bootCode').hidden = !code;
  }

  async function boot() {
    if (!Remote?.boot) return;
    if (booting) { bootAgain = true; return; }
    booting = true;
    bootAgain = false;
    bootText('boot.connecting');
    try {
      const result = await Remote.boot();
      const status = result?.status ?? 'unavailable';
      if (status === 'opened') bootText('boot.connecting', { retry: true });   // behind the chat window; shown again if the user leaves it
      else if (status === 'cloud-starting') bootText('boot.cloudStarting', { retry: true });
      else if (status === 'approval') bootText('boot.approval', { code: formatCode(result?.code) });
      else if (status === 'signed-out') bootText('boot.signIn');
      else if (status === 'no-host') bootText('boot.noHost', { retry: true });
      else bootText('', { error: errorText({ code: t(`err.${result?.code}`) ? result.code : 'unavailable' }), retry: true });
    } catch (e) {
      if (e?.code === 'plus-signed-out') bootText('boot.signIn');
      else bootText('', { error: errorText(e), retry: true });
    } finally {
      booting = false;
      if (bootAgain) boot();
    }
  }

  function formatCode(code) {
    return /^\d{6}$/.test(code ?? '') ? `${code.slice(0, 3)} ${code.slice(3)}` : '';
  }

  $('bootRetry').onclick = boot;

  // ── notifications while away ──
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
  $('notifyBack').onclick = () => show('boot');
  $('notifySystem').onclick = () => Remote.notifyOpenSystemSettings?.();


  // ── Pleiad Plus ──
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
      if (!$('plusPlan').hidden) show('boot');
    }
    pstate = next;
    if (next.billing?.state === 'pending' || contractStates.includes(next.billing?.state)) billingWaiting = false;
    paintPlus();
    if (!$('acctSheet').hidden) acctSheet(true);
    paintPlan();
    boot();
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
    if (s?.login !== 'in' || !hasPlan(s)) { show('boot'); return; }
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
  $('plusPlanBack').onclick = () => { show('boot'); acctSheet(true); };
  $('acctManage').onclick = () => { acctSheet(false); Plus?.openAccount().catch(() => {}); };
  $('acctLogout').onclick = () => { acctSheet(false); Plus?.logout().catch(() => {}); };

  // Android back: close sheets and settings first, then let the app go to the background
  Plugins.App?.addListener?.('backButton', () => {
    if (!$('acctSheet').hidden) acctSheet(false);
    else if (!$('plusPlan').hidden) $('plusPlanBack').click();
    else if (!$('notify').hidden) show('boot');
    else Plugins.App.minimizeApp?.();
  });

  if (Remote) {
    Remote.addListener('pairCode', ({ code }) => {
      const formatted = formatCode(code);
      if (formatted) bootText('boot.approval', { code: formatted });
    });
    Remote.info().then(i => { $('plain').hidden = i.encrypted !== false; }).catch(() => {});
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) { boot(); if (!$('notify').hidden) loadNotify(); }
    });
  }
  if (Plus) {
    let sawEvent = false;
    Plus.addListener('state', s => { sawEvent = true; setPlusState(s); });
    Plus.state().then(s => { if (!sawEvent) setPlusState(s); }).catch(() => {});
  } else boot();
  show('boot');
})();
