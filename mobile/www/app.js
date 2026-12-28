// The shell's boot & own-relay pairing screen (mobile/www).
// The start screen picks the first usable host via PleiadRemote.boot() and opens its chat directly;
// QR / pasted pairing and pleiad://pair link confirmations also live here when opened from boot or Settings.
(function () {
  const { t, apply, lang } = window.shellI18n;
  const $ = id => document.getElementById(id);
  const Plugins = window.Capacitor?.Plugins ?? {};
  const Remote = Plugins.PleiadRemote;
  const Scanner = Plugins.BarcodeScanner;
  const Plus = Plugins.PleiadPlus;
  // 出し隠しは全部この口（mobile/www/motion.js）を通す。今出ているかは hidden でなく isShown で読む（隠す動きの間は hidden が外れている）
  const { isShown, setShown, exchange } = window.shellMotion;

  apply(document);
  $('privacy').href = t('hosts.privacyUrl');

  function show(view) {
    const views = ['boot', 'pair', 'notify', 'plusPlan'];
    exchange(views.filter(id => id !== view).map($), $(view));
  }

  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    setShown(el, true);
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { setShown(el, false); }, 3500);
  }

  function errorText(e) {
    const code = e?.code || 'internal';
    if (code === 'payload' && e?.data?.detail === 'installLink') return t('err.payload.installLink');
    if (code === 'payload' && e?.data?.detail === 'unsupportedVersion') return t('err.payload.unsupportedVersion');
    return t(`err.${code}`, { detail: e?.message ?? '' }) || t('err.internal', { detail: e?.message ?? code });
  }

  // ── boot ──

  let booting = false;
  let bootAgain = false;
  let bootAgainWakeCloud = false;
  let lastBootStatus = null;
  let lastBootCode = null;
  let hostClosedIdle = false;
  let reauthNeeded = false;
  let reauthRetried = false;
  let bootWaitingApproval = false;
  let cloudRows = [];
  let cloudsRequest = 0;
  let cloudOpening = false;

  function bootText(key, { code = '', error = '', retry = false, cancel = false, signIn = false, signInKey = 'plus.signin', ownRelay = false } = {}) {
    const status = $('bootStatus');
    status.textContent = key ? t(key) : '';
    setShown(status, !!key);
    $('bootCode').textContent = code;
    setShown($('bootCode'), !!code);
    $('bootError').textContent = error;
    setShown($('bootError'), !!error);
    setShown($('bootCancel'), !!cancel);
    setShown($('bootRetry'), !!retry);
    $('bootSignIn').textContent = t(signInKey);
    setShown($('bootSignIn'), !!signIn);
    setShown($('bootOwnRelay'), !!ownRelay);
    setShown($('bootActions'), signIn || ownRelay);
  }

  function paintBootControls() {
    if (!isShown($('bootActions'))) return;
    const s = pstate;
    const blocked = !Plus?.login || s?.plus === 'maintenance' || s?.plus === 'update';
    $('bootSignIn').disabled = blocked;
  }

  function paintClosedBoot() {
    bootText('boot.closed', {
      retry: true,
      signIn: true,
      signInKey: pstate?.login === 'in' ? 'plus.reauth' : 'plus.signin',
      ownRelay: true,
    });
    paintBootControls();
  }

  function onHostClosed() {
    lastBootStatus = null;
    hostClosedIdle = true;
    reauthNeeded = false;
    reauthRetried = false;
    bootWaitingApproval = false;
    refreshClouds();
    if (isShown($('pair'))) return;
    show('boot');
    paintClosedBoot();
  }

  function plusReady() {
    return pstate?.plus === 'on' && pstate?.login === 'in' && pstate?.status === 'plus';
  }

  function presentBootResult(result) {
    const status = result?.status ?? 'unavailable';
    lastBootStatus = status;
    lastBootCode = result?.code ?? null;
    bootWaitingApproval = false;
    if (status === 'opened') {
      reauthNeeded = false;
      reauthRetried = false;
      bootText('boot.connecting', { retry: true });
    } else if (status === 'cloud-starting') {
      bootText('boot.cloudStarting', { retry: true });
    } else if (status === 'approval') {
      bootWaitingApproval = true;
      bootText('boot.approval', { code: formatCode(result?.code), cancel: true });
    } else if (status === 'signed-out') {
      reauthNeeded = false;
      bootText('boot.signIn', { signIn: true, ownRelay: true });
      paintBootControls();
    } else if (status === 'reauth-required') {
      reauthNeeded = true;
      bootText('boot.reauth', { signIn: true, signInKey: 'plus.reauth', retry: true });
      paintBootControls();
    } else if (status === 'no-host') {
      bootText('boot.noHost', { retry: true, ownRelay: true });
    } else {
      const code = t(`err.${result?.code}`) ? result.code : 'unavailable';
      bootText('', { error: errorText({ code }), retry: true });
    }
  }

  function presentBootError(e) {
    lastBootStatus = 'error';
    lastBootCode = e?.code ?? null;
    bootWaitingApproval = false;
    if (e?.code === 'aborted') {
      bootText('err.aborted', { retry: true, ownRelay: true });
    } else {
      bootText('', { error: errorText(e), retry: true });
    }
  }

  function cloudName(row) {
    return row.kind === 'organization' ? t('cloud.orgName', { name: row.tenantName || '' }) : t('cloud.personal');
  }

  function cloudStateText(row, online) {
    if (online) return t('cloud.running');
    if (row.state === 'stopped') return t('cloud.stopped');
    if (row.state === 'starting' || row.state === 'stopping') return t('cloud.starting');
    return t(`err.${row.reason}`) || t('cloud.unavailable');
  }

  function paintClouds() {
    const list = $('clouds');
    list.replaceChildren();
    const rows = cloudRows;
    for (const row of rows) {
      const item = document.createElement('div');
      item.className = 'host';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'open';
      open.disabled = !plusReady() || booting || cloudOpening;
      const name = document.createElement('span');
      name.className = 'nm';
      name.textContent = cloudName(row);
      const state = document.createElement('span');
      state.className = 'st';
      const dot = document.createElement('span');
      const online = row.state === 'running' && !row.reason && row.canConnect === true;
      dot.className = online ? 'dot on' : 'dot';
      state.append(dot, document.createTextNode(cloudStateText(row, online)));
      open.append(name, state);
      open.onclick = () => openCloud(row);
      item.append(open);
      list.append(item);
    }
    setShown(list, rows.length > 0);
  }

  async function refreshClouds() {
    const mine = ++cloudsRequest;
    if (pstate?.error === 'relogin' && !plusReady()) {
      paintClouds();
      return;
    }
    if (!Remote?.clouds || !plusReady()) {
      cloudRows = [];
      paintClouds();
      return;
    }
    try {
      const result = await Remote.clouds();
      if (mine !== cloudsRequest) return;
      cloudRows = Array.isArray(result?.clouds) ? result.clouds.filter(row => typeof row?.tenantId === 'string' && row.tenantId) : [];
    } catch {
      if (mine !== cloudsRequest) return;
      cloudRows = [];
    }
    paintClouds();
  }

  async function openCloud(row) {
    if (!Remote?.openCloud || booting || cloudOpening) return;
    cloudOpening = true;
    paintClouds();
    hostClosedIdle = false;
    bootWaitingApproval = false;
    bootText('boot.connecting');
    try {
      presentBootResult(await Remote.openCloud({ tenantId: row.tenantId, wakeCloud: true }));
    } catch (e) {
      presentBootError(e);
    } finally {
      cloudOpening = false;
      paintClouds();
      refreshClouds();
    }
  }

  async function boot({ wakeCloud = false } = {}) {
    if (!Remote?.boot) return;
    if (isShown($('pair'))) return;
    if (booting) {
      bootAgain = true;
      bootAgainWakeCloud = bootAgainWakeCloud || wakeCloud;
      return;
    }
    booting = true;
    bootAgain = false;
    bootAgainWakeCloud = false;
    hostClosedIdle = false;
    bootWaitingApproval = false;
    bootText('boot.connecting');
    paintClouds();
    try {
      presentBootResult(await Remote.boot({ wakeCloud }));
    } catch (e) {
      presentBootError(e);
    } finally {
      booting = false;
      paintClouds();
      if (bootAgain && !isShown($('pair')) && lastBootStatus !== 'opened') boot({ wakeCloud: bootAgainWakeCloud });
      else bootAgainWakeCloud = false;
    }
  }

  function formatCode(code) {
    return /^\d{6}$/.test(code ?? '') ? `${code.slice(0, 3)} ${code.slice(3)}` : '';
  }

  $('bootRetry').onclick = () => boot({ wakeCloud: lastBootCode === 'cloud-offline' });
  $('bootCancel').onclick = async () => {
    try { await Remote.cancelPair?.(); } catch {}
    bootWaitingApproval = false;
    bootText('err.aborted', { retry: true });
  };
  $('bootSignIn').onclick = () => {
    reauthRetried = false;
    Plus?.login?.().catch(e => toast(errorText(e)));
  };
  $('bootOwnRelay').onclick = () => startPair();

  // ── pairing (QR / paste / OS pleiad://pair link) ──

  let pairingActive = false;
  let pairHostName = '';
  let pairFromChat = false;

  function pairStep(step) {
    exchange(['start', 'confirm', 'wait'].filter(name => name !== step).map(name => $('pair' + name[0].toUpperCase() + name.slice(1))),
      $('pair' + step[0].toUpperCase() + step.slice(1)));
  }

  function pairError(text) {
    const el = $('pairError');
    if (text) el.textContent = text;
    setShown(el, !!text);
  }

  function startPair({ fromChat = false } = {}) {
    pairFromChat = fromChat;
    pairError('');
    $('code').value = '';
    setShown($('scanNote'), false);
    pairStep('start');
    show('pair');
  }

  async function leavePair() {
    if (pairingActive) {
      try { await Remote.cancelPair?.(); } catch {}
      pairingActive = false;
    }
    if (pairFromChat || lastBootStatus === 'opened') {
      try {
        const res = await Remote.restoreLastHost?.();
        if (res?.opened) return;
      } catch {}
    }
    show('boot');
    if (lastBootStatus !== 'opened' && !hostClosedIdle) boot();
  }

  async function scan() {
    pairError('');
    setShown($('scanNote'), false);
    if (!Scanner) { pairError(t('pair.scanFailed')); return; }
    try {
      const perm = await Scanner.requestPermissions();
      if (perm?.camera && perm.camera !== 'granted' && perm.camera !== 'limited') { pairError(t('pair.cameraDenied')); return; }
      const avail = await Scanner.isGoogleBarcodeScannerModuleAvailable().catch(() => ({ available: true }));
      if (!avail.available) {
        Scanner.installGoogleBarcodeScannerModule().catch(() => {});
        $('scanNote').textContent = t('pair.scanUnavailable');
        setShown($('scanNote'), true);
        return;
      }
      const { barcodes } = await Scanner.scan({ formats: ['QR_CODE'] });
      const text = barcodes?.[0]?.rawValue ?? barcodes?.[0]?.displayValue ?? '';
      if (!text) return;
      await confirmThenPair(text, { ask: false });
    } catch (e) {
      const msg = String(e?.message ?? '');
      if (/cancel/i.test(msg)) return;
      pairError(/module/i.test(msg) ? t('pair.scanUnavailable') : t('pair.scanFailed'));
    }
  }

  async function confirmThenPair(payload, { ask }) {
    pairError('');
    let info;
    try { info = await Remote.parse({ payload }); }
    catch (e) { pairStep('start'); show('pair'); pairError(errorText(e)); return; }
    pairHostName = info.hostName || info.hostId.slice(0, 8);
    if (!ask && !info.known) return pair(payload);
    $('confirmName').textContent = pairHostName;
    $('confirmRelay').textContent = info.relayUrl;
    setShown($('confirmKnown'), !!info.known);
    $('confirmYes').onclick = () => pair(payload);
    pairStep('confirm');
    show('pair');
  }

  async function pair(payload) {
    if (pairingActive || !Remote?.pair) return;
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
      lastBootStatus = 'opened';
      hostClosedIdle = false;
      show('boot');
      bootText('boot.connecting', { retry: true });
      await Remote.open({ hostId: host.hostId, via: host.via || 'own' });
    } catch (e) {
      pairingActive = false;
      pairStep('start');
      if (e?.code !== 'aborted') pairError(errorText(e));
    }
  }

  function onPairCode({ code }) {
    const formatted = formatCode(code);
    if (!formatted) return;
    if (isShown($('pair')) && pairingActive) {
      $('waitLead').textContent = t('pair.approveOn', { host: pairHostName });
      $('waitCode').textContent = formatted;
      $('waitNote').textContent = t('pair.codeNote');
    } else if (isShown($('boot'))) {
      bootWaitingApproval = true;
      bootText('boot.approval', { code: formatted, cancel: true });
    }
  }

  async function takeLink() {
    if (!Remote?.takePairLink) return false;
    try {
      const { payload } = await Remote.takePairLink();
      if (payload) {
        await confirmThenPair(payload, { ask: true });
        return true;
      }
    } catch {}
    return false;
  }

  async function takeOpenPairAsk() {
    if (!Remote?.takeOpenPair) return false;
    try {
      const { open } = await Remote.takeOpenPair();
      if (open) {
        startPair({ fromChat: true });
        return true;
      }
    } catch {}
    return false;
  }

  $('pairBack').onclick = leavePair;
  $('confirmNo').onclick = leavePair;
  $('pairCancel').onclick = async () => {
    if (pairingActive) { try { await Remote.cancelPair?.(); } catch {} }
  };
  $('scan').onclick = scan;
  $('usePaste').onclick = () => {
    const value = $('code').value.trim();
    if (value) confirmThenPair(value, { ask: false });
  };

  // ── notifications while away ──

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
    setShown($('notifyDenied'), !granted && (s.enabled === true || deniedOnce));
    const foot = document.querySelector('#notify .foot');
    if (foot) foot.textContent = t(nstate?.plusOnly ? 'notify.plusOnly' : 'notify.foot');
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
        if (nstate?.saveFailed) toast(t('notify.saveFailed'));
      }
    } catch {
      await loadNotify();
      toast(t('notify.saveFailed'));
    }
    paintNotify();
  }

  document.querySelectorAll('#notify .srow').forEach(row => {
    row.onclick = e => { if (e.target.closest('.link')) return; toggleNotify(row.dataset.row); };
  });
  $('notifyOpen').onclick = () => { show('notify'); loadNotify(); };
  $('notifyBack').onclick = () => show('boot');
  $('notifySystem').onclick = () => Remote.notifyOpenSystemSettings?.();

  // ── Pleiad Plus ──

  let pstate = null;
  let bootedOnce = false;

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
    const prevLogin = pstate?.login;
    if (pstate?.uid !== next.uid || next.login !== 'in') {
      billingFeedback = null;
      billingWaiting = false;
      billingRequest = null;
      acctSheet(false);
      avatarSheetsClose();
      if (isShown($('plusPlan'))) show('boot');
    }
    if (pstate?.uid !== next.uid) {
      faceCache.clear();
      if (next.uid || next.error !== 'relogin') cloudRows = [];
    }
    pstate = next;
    loadFace();
    refreshClouds();
    if (next.billing?.state === 'pending' || contractStates.includes(next.billing?.state)) billingWaiting = false;
    paintPlus();
    paintBootControls();
    if (isShown($('acctSheet'))) acctSheet(true);
    paintPlan();
    if (!bootedOnce) {
      bootedOnce = true;
      boot();
    } else if (lastBootStatus !== 'opened' && !isShown($('pair'))) {
      if (reauthNeeded && !reauthRetried && prevLogin === 'pending' && next.login === 'in') {
        reauthRetried = true;
        boot();
      } else if (!reauthNeeded && lastBootStatus === 'signed-out' && next.login === 'in') {
        boot();
      } else if (hostClosedIdle && prevLogin !== 'in' && next.login === 'in') {
        boot();
      } else if (hostClosedIdle) {
        paintClosedBoot();
      }
    }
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
    if (!isShown($('plusPlan'))) return;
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
    setShown($('plusLimits'), limits.length > 0);
    setShown($('plusLimitsLabel'), limits.length > 0);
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
    if (!s || s.plus === 'off') { setShown(box, false); setShown(circle, false); return; }
    const loggedIn = s.login === 'in';
    setShown(circle, loggedIn);
    if (loggedIn) {
      paintFace(circle, s, faceSrc());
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
    setShown(box, true);
    if (s.plus === 'unknown') { msg('plus.offline', 'weak'); return; }
    if (s.plus === 'maintenance') { msg('plus.maintenance', 'weak'); return; }
    if (s.plus === 'update') { msg('plus.update', 'weak'); return; }
    if (s.error === 'failed' || s.error === 'relogin') {
      msg(s.error === 'failed' ? 'plus.failed' : 'plus.relogin', 'error');
      btn('plus.retry', 'btn', signIn);
      return;
    }
    if (s.error === 'unreachable') msg('plus.unreachable', 'error');
    if (s.login === 'pending') msg('plus.signingIn', 'weak');
    else if (s.login === 'in' && ((s.status === 'free' && s.billing?.state !== 'pending') || s.status === 'disabled')) {
      msg('plus.noRelay', 'weak');
      btn('plus.manage', 'btn', () => { Plus?.openAccount().catch(() => {}); });
    }
    setShown(box, box.children.length > 0);
  }

  function acctSheet(open) {
    const s = pstate;
    if (open) {
      if (s?.login !== 'in') return;
      setShown($('acctPlus'), !!hasPlan(s));
      paintFace($('acctAvatar'), s, faceSrc());
      setShown($('acctImage'), avatarOn(s));
      setShown($('acctImageDelete'), avatarOn(s) && s.avatarVersion !== null);
      $('acctEmail').textContent = s.email || '';
      const prov = s.provider === 'google.com' ? t('plus.google') : s.provider === 'apple.com' ? t('plus.apple') : '';
      $('acctProvider').textContent = prov;
      setShown($('acctProvider'), !!prov);
    }
    setShown($('acctSheet'), open);
  }

  // ── Pleiad Plus のプロフィール画像 ──
  // 流れと文言はデスクトップ（web/ui/frame/AvatarFlow.tsx・web/plus-avatar.mjs の mobileAvatarActions）と同じ。
  // 顔は 1 字の丸の上に画像を重ねる。画像は Plus.avatarImage（data: の URL）を uid:版 ごとに覚え、新しい版を読む間は前の画像のまま。
  // 画像の口を持たない Plus（状態に avatarVersion が無い）は 1 字のままで、操作も出さない。

  const Avatar = window.shellAvatar;
  /** uid:版 → data: の URL（読めなかった版は undefined） */
  const faceCache = new Map();
  let face = { uid: null, src: undefined };
  let faceLoading = null;

  function avatarOn(s) {
    return !!(Plus?.avatarSet && Avatar && s?.login === 'in' && s.uid && s.avatarVersion !== undefined);
  }

  function faceSrc() {
    const s = pstate;
    return avatarOn(s) && s.avatarVersion !== null && face.uid === s.uid ? face.src : undefined;
  }

  /** el を 1 字の丸にし、src があれば上に画像を重ねる（読めない画像は外して 1 字に戻す）。同じ中身なら描き直さない */
  function paintFace(el, s, src) {
    const letter = (s?.email || '?').charAt(0).toUpperCase();
    const key = `${letter}|${src || ''}`;
    if (el.dataset.face === key) return;
    el.dataset.face = key;
    el.replaceChildren(letter);
    if (!src) return;
    const img = document.createElement('img');
    img.alt = '';
    img.onerror = () => { img.remove(); };
    img.src = src;
    el.append(img);
  }

  function paintFaces() {
    const s = pstate;
    if (s?.login !== 'in') return;
    paintFace($('plusAccount'), s, faceSrc());
    if (isShown($('acctSheet'))) acctSheet(true);
  }

  function loadFace() {
    const s = pstate;
    if (!avatarOn(s) || typeof s.avatarVersion !== 'number') {
      face = { uid: s?.uid ?? null, src: undefined };
      return;
    }
    const uid = s.uid;
    const version = s.avatarVersion;
    const key = `${uid}:${version}`;
    if (face.uid !== uid) face = { uid, src: undefined };
    if (faceCache.has(key)) { face = { uid, src: faceCache.get(key) }; return; }
    if (faceLoading === key) return;
    faceLoading = key;
    Promise.resolve().then(() => Plus.avatarImage({ uid, version })).catch(() => null).then(result => {
      if (faceLoading === key) faceLoading = null;
      const src = typeof result?.src === 'string' && /^data:image\/(webp|jpeg|png);base64,/.test(result.src) ? result.src : undefined;
      faceCache.set(key, src);
      if (pstate?.uid !== uid || pstate.avatarVersion !== version) return;
      face = { uid, src };
      paintFaces();
    });
  }

  /** 変えたあと: 殻の状態の知らせを待たずに表示を変える */
  function avatarChanged(uid, version) {
    if (pstate?.uid !== uid) return;
    pstate = { ...pstate, avatarVersion: version };
    loadFace();
    paintFaces();
  }

  /** 殻の返事 { avatarVersion } か { status }（Plus の HTTP の状態。届かないときは 0）。失敗は { code } を投げる */
  async function avatarCall(uid, run) {
    let result;
    try { result = await run(); } catch { throw { code: 'failed' }; }
    if (!result || typeof result !== 'object' || typeof result.status === 'number' || !('avatarVersion' in result)) {
      throw { code: Avatar.failure(result?.status) };
    }
    const v = result.avatarVersion;
    avatarChanged(uid, Number.isSafeInteger(v) && v > 0 ? v : null);
  }

  // i18n-dynamic: avatar.errors.
  const avatarError = e => t(`avatar.errors.${e?.code || 'failed'}`) || t('avatar.errors.failed');

  function setError(el, text) {
    el.textContent = text;
    setShown(el, !!text);
  }

  // 選び方（ファイル・Google の写真）
  let googleBusy = false;

  function avatarPick(open) {
    if (open) {
      if (!avatarOn(pstate)) return;
      setShown($('avatarPickGoogle'), pstate.googlePhoto === true);
      $('avatarPickGoogle').disabled = googleBusy;
      acctSheet(false);
    }
    setShown($('avatarPick'), open);
  }

  function useGoogle() {
    const uid = pstate?.uid;
    avatarPick(false);
    acctSheet(true);
    if (!uid || googleBusy) return;
    googleBusy = true;
    avatarCall(uid, () => Plus.avatarGoogle({ uid }))
      .catch(e => { if (pstate?.uid === uid) toast(avatarError(e)); })
      .finally(() => { googleBusy = false; });
  }

  // 位置合わせ。選んだ画像を丸の中に収め、ずらす（ドラッグ・矢印）・大きさ（つまみ）を決めて保存すると 256×256 に縮めて送る
  const FRAME = 320;
  const KEY_STEP = 0.02;
  let crop = null;

  function drawCrop() {
    const context = $('avatarCanvas').getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, FRAME, FRAME);
    if (!crop?.image) return;
    const { dx, dy, width, height } = Avatar.previewRect(crop.image, crop.view, FRAME);
    context.imageSmoothingQuality = 'high';
    context.drawImage(crop.image, dx, dy, width, height);
    // 丸の外は暗くして、書き出される所を見せる
    context.save();
    context.fillStyle = 'rgb(0 0 0 / 0.45)';
    context.beginPath();
    context.rect(0, 0, FRAME, FRAME);
    context.arc(FRAME / 2, FRAME / 2, FRAME * (0.5 - Avatar.MASK_INSET), 0, Math.PI * 2);
    context.fill('evenodd');
    context.restore();
  }

  function paintCropControls() {
    const ready = !!crop?.image;
    const saving = !!crop?.saving;
    $('avatarZoom').disabled = !ready || saving;
    $('avatarCropSave').disabled = !ready || saving;
    $('avatarCropCancel').disabled = saving;
  }

  function cropMove(x, y, zoom = crop.view.zoom) {
    if (!crop?.image) return;
    crop.view = { zoom: Avatar.clampZoom(zoom), ...Avatar.clampPan({ x, y }, crop.image, zoom) };
    $('avatarZoom').value = String(crop.view.zoom);
    drawCrop();
  }

  function cropOpen(file) {
    const s = pstate;
    if (!avatarOn(s)) return;
    const mine = { uid: s.uid, image: null, view: { zoom: Avatar.ZOOM.initial, x: 0, y: 0 }, drag: null, saving: false };
    crop = mine;
    const zoom = $('avatarZoom');
    zoom.min = String(Avatar.ZOOM.min);
    zoom.max = String(Avatar.ZOOM.max);
    zoom.step = String(Avatar.ZOOM.step);
    zoom.value = String(Avatar.ZOOM.initial);
    $('avatarCanvas').setAttribute('aria-label', t('avatar.cropHint', { name: s.email || '' }));
    setError($('avatarCropError'), '');
    paintCropControls();
    drawCrop();
    acctSheet(false);
    setShown($('avatarCrop'), true);
    createImageBitmap(file).then(made => {
      if (crop !== mine) { made.close?.(); return; }
      mine.image = made;
      paintCropControls();
      drawCrop();
    }, () => { if (crop === mine) setError($('avatarCropError'), avatarError({ code: 'image' })); });
  }

  function cropClose({ back = true, force = false } = {}) {
    if (!crop || (crop.saving && !force)) return;
    crop.image?.close?.();
    crop = null;
    setShown($('avatarCrop'), false);
    if (back) acctSheet(true);
  }

  async function cropSave() {
    const c = crop;
    if (!c?.image || c.saving) return;
    c.saving = true;
    setError($('avatarCropError'), '');
    paintCropControls();
    try {
      const image = await Avatar.base64(await Avatar.encode(c.image, c.view));
      await avatarCall(c.uid, () => Plus.avatarSet({ uid: c.uid, image }));
      c.saving = false;
      if (crop === c) cropClose();
    } catch (e) {
      c.saving = false;
      if (crop !== c) return;
      setError($('avatarCropError'), avatarError(e));
      paintCropControls();
    }
  }

  // 削除の確かめ。画像 → 名前の 1 字、を絵で見せる
  let deleting = null;

  function deleteOpen() {
    const s = pstate;
    if (!avatarOn(s) || s.avatarVersion === null) return;
    deleting = { uid: s.uid, busy: false };
    paintFace($('avatarDeleteFrom'), s, faceSrc());
    paintFace($('avatarDeleteTo'), s);
    setError($('avatarDeleteError'), '');
    $('avatarDeleteOk').disabled = false;
    $('avatarDeleteCancel').disabled = false;
    acctSheet(false);
    setShown($('avatarDelete'), true);
  }

  function deleteClose({ back = true, force = false } = {}) {
    if (!deleting || (deleting.busy && !force)) return;
    deleting = null;
    setShown($('avatarDelete'), false);
    if (back) acctSheet(true);
  }

  async function deleteRun() {
    const d = deleting;
    if (!d || d.busy) return;
    d.busy = true;
    $('avatarDeleteOk').disabled = true;
    $('avatarDeleteCancel').disabled = true;
    setError($('avatarDeleteError'), '');
    try {
      await avatarCall(d.uid, () => Plus.avatarDelete({ uid: d.uid }));
      d.busy = false;
      if (deleting === d) deleteClose();
    } catch (e) {
      d.busy = false;
      if (deleting !== d) return;
      setError($('avatarDeleteError'), avatarError(e));
      $('avatarDeleteOk').disabled = false;
      $('avatarDeleteCancel').disabled = false;
    }
  }

  /** アカウントが変わった・ログアウトした: 開いている画像のシートを全部閉じる（送っている途中の結果は avatarChanged が uid で捨てる） */
  function avatarSheetsClose() {
    if (isShown($('avatarPick'))) avatarPick(false);
    cropClose({ back: false, force: true });
    deleteClose({ back: false, force: true });
  }

  function avatarBack() {
    if (isShown($('avatarCrop'))) cropClose();
    else if (isShown($('avatarDelete'))) deleteClose();
    else if (isShown($('avatarPick'))) { avatarPick(false); acctSheet(true); }
    else return false;
    return true;
  }

  $('acctImageChange').onclick = () => avatarPick(true);
  $('acctImageDelete').onclick = deleteOpen;
  $('avatarPickBack').onclick = () => avatarBack();
  $('avatarPickCancel').onclick = () => avatarBack();
  $('avatarPickFile').onclick = () => { avatarPick(false); $('avatarFile').click(); };
  $('avatarPickGoogle').onclick = useGoogle;
  // 選ぶ窓を閉じただけ（選ばなかった）ならアカウントのシートへ戻る
  $('avatarFile').addEventListener('cancel', () => acctSheet(true));
  $('avatarFile').onchange = event => {
    const picked = event.currentTarget.files?.[0];
    event.currentTarget.value = ''; // 同じファイルをもう一度選べるように
    if (picked) cropOpen(picked);
    else acctSheet(true);
  };
  $('avatarCropBack').onclick = () => cropClose();
  $('avatarCropCancel').onclick = () => cropClose();
  $('avatarCropSave').onclick = () => { cropSave(); };
  $('avatarZoom').oninput = event => { if (crop) cropMove(crop.view.x, crop.view.y, Number(event.currentTarget.value)); };
  const canvas = $('avatarCanvas');
  canvas.addEventListener('pointerdown', event => {
    if (!crop?.image) return;
    canvas.setPointerCapture?.(event.pointerId);
    crop.drag = { id: event.pointerId, x: event.clientX, y: event.clientY, view: crop.view };
  });
  canvas.addEventListener('pointermove', event => {
    const start = crop?.drag;
    if (!start || start.id !== event.pointerId) return;
    const size = canvas.getBoundingClientRect().width || FRAME;
    cropMove(start.view.x + (event.clientX - start.x) / size, start.view.y + (event.clientY - start.y) / size, start.view.zoom);
  });
  const dragEnd = event => { if (crop?.drag?.id === event.pointerId) crop.drag = null; };
  canvas.addEventListener('pointerup', dragEnd);
  canvas.addEventListener('pointercancel', dragEnd);
  canvas.addEventListener('keydown', event => {
    const step = { ArrowLeft: [-KEY_STEP, 0], ArrowRight: [KEY_STEP, 0], ArrowUp: [0, -KEY_STEP], ArrowDown: [0, KEY_STEP] }[event.key];
    if (!step || !crop?.image) return;
    event.preventDefault();
    cropMove(crop.view.x + step[0], crop.view.y + step[1]);
  });
  $('avatarDeleteBack').onclick = () => deleteClose();
  $('avatarDeleteCancel').onclick = () => deleteClose();
  $('avatarDeleteOk').onclick = () => { deleteRun(); };

  // ── wiring ──

  $('plusAccount').onclick = () => acctSheet(true);
  $('acctBack').onclick = () => acctSheet(false);
  $('acctPlus').onclick = () => { acctSheet(false); show('plusPlan'); paintPlan(); };
  $('plusPlanBack').onclick = () => { show('boot'); acctSheet(true); };
  $('acctManage').onclick = () => { acctSheet(false); Plus?.openAccount().catch(() => {}); };
  $('acctLogout').onclick = () => { acctSheet(false); Plus?.logout().catch(() => {}); };

  Plugins.App?.addListener?.('backButton', () => {
    if (avatarBack()) return;
    if (isShown($('acctSheet'))) acctSheet(false);
    else if (isShown($('plusPlan'))) $('plusPlanBack').click();
    else if (isShown($('notify'))) show('boot');
    else if (isShown($('pair'))) leavePair();
    else Plugins.App.minimizeApp?.();
  });

  if (Remote) {
    Remote.addListener('pairCode', onPairCode);
    Remote.addListener('pairLink', () => { takeLink(); });
    Remote.addListener('openPair', () => { takeOpenPairAsk(); });
    Remote.addListener('hostClosed', onHostClosed);
    Remote.info().then(i => { setShown($('plain'), i.encrypted === false); }).catch(() => {});
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      if (isShown($('notify'))) loadNotify();
      takeLink().then(linked => {
        if (linked) return;
        return takeOpenPairAsk();
      }).then(handled => {
        if (!handled && isShown($('boot')) && lastBootStatus !== 'opened' && !hostClosedIdle && !booting && !bootWaitingApproval) boot();
      }).catch(() => {});
    });
  }

  async function init() {
    show('boot');
    const linked = await takeLink();
    if (linked) return;
    const openPair = await takeOpenPairAsk();
    if (openPair) return;
    if (Plus) {
      let sawEvent = false;
      Plus.addListener('state', s => { sawEvent = true; setPlusState(s); });
      Plus.state().then(s => { if (!sawEvent) setPlusState(s); }).catch(() => { if (!bootedOnce) { bootedOnce = true; boot(); } });
    } else {
      bootedOnce = true;
      boot();
    }
  }
  init();
})();
