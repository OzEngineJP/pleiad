import { isPlyDelegateToolName, delegateTaskId, delegateResult } from '../../delegate-result.mjs';
import { svgEl, el, icon } from '../../dom.mjs';
import { t } from '../../i18n.mjs';
import { fallbackName, isAutoRouting, routingDetail, pinnedDetail, splitCandidate, parseRoutingFailure, kindText, difficultyText, routingFailureView, routingLine, retryOptions, retryCandidates } from '../../delegation-routing-view.mjs';
import { modelDisplayName } from '../../composer-labels.mjs';
import { backendLogo } from '../../side.mjs';
import { showRoutingCandidates, mountRetryEntry, mountRoutingFailure, showRetriedTasks, createTaskChromePresentation, openRoutingRetry } from '../../generated/react.mjs';
import { plainTextHtml } from '../../render.mjs';
import { mountFold } from '../../fold.mjs';
import { branchIcon } from '../../icons.mjs';

export function createDelegateCards(dependencies) {
  const {
    $, activeBackendId, allTasks, askedTasks, backgroundItems, cachedVocabFor, capsOf, cardCtx, clockOf,
    clockText, closeChildChromeWindow, closingChildWindows, conversationSupport, delegateRoots, elapsedText,
    hostMark, labelOf, loadVocab, markOf, modelText, openChildChromeWindow, openFromCard, openWork, state,
    subagentToolsOf, TASK_LIVE, TASK_STATUS, taskById, taskChromeRows, taskIndex, thread, timeOf,
  } = dependencies;
  const isDelegateTool = isPlyDelegateToolName;

  const GO_PATH = 'M9 5h10v10M19 5L6 18';

  function clockIcon() {
    const svg = svgEl('svg', { class: 'i', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    svg.append(svgEl('circle', { cx: 12, cy: 12, r: 8 }), svgEl('path', { d: 'M12 8v4.5l3 2' }));
    return svg;
  }

  /**
   * 子の会話へ移る矢印のボタン。押せる要素を入れ子にしないため、開閉の行（summary）の中には置かず、行の外に重ねる。
   * 位置は「値の列」のすぐ左。値の列の幅は watchValueWidth が --res-w に入れる（web/tools.css）
   */
  function goButton(label, onclick) {
    const b = el('button', 'btn btn-icon tc-go');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(icon(GO_PATH));
    b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); onclick(b); };
    return b;
  }

  const valueWidths = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
    for (const { target } of entries) {
      const host = target.closest('.tc, .task-notice');
      if (!host?.isConnected) { valueWidths.unobserve(target); continue; }
      // 値の列のすぐ右に時刻ボタン（.tc-time）が居るときは、その分も矢印の位置に含める
      const timeW = host.querySelector('.tc-line .tc-time')?.getBoundingClientRect?.().width ?? 0;
      host.style.setProperty('--res-w', `${target.getBoundingClientRect().width + timeW}px`);
    }
  }) : null;

  /** 行の右端の値の列（.tc-res / .tn-res）の幅を、重ねた矢印の位置のために宿主へ伝える */
  const watchValueWidth = (res) => valueWidths?.observe(res);

  /**
   * 委譲のカードに、子の会話へ移る矢印を足す。押すとバックグラウンドのダイアログでその子を選んだ状態になる。
   * Pleiad タスクは結果（taskId）が届いてから押せるようにする。メインの会話のカードだけに付ける
   */
  function linkDelegateCard(card, input = null, result = null, ctx = null) {
    if (card && ctx) cardCtx.set(card, ctx);   // Channels のスレッドのカード: どの範囲・会話・エージェントの子か（無ければ今開いている会話）
    const name = card?.dataset.tool;
    // 一覧の見出しに使う依頼の一行（結果が後から届くカードは、始まったときに覚えた分を使う）
    const said = input?.description || input?.task || (typeof input?.prompt === 'string' ? input.prompt.split(/\r?\n/).find(Boolean) : '');
    if (said && card) card.dataset.bgTitle = String(said).slice(0, 120);
    // ply_delegate の見出しの主役は依頼の題（無ければ依頼の 1 行目）。バックグラウンドの一覧と同じ語
    if (name && isDelegateTool(name) && input) retitleDelegate(card, input.title || said);
    if (!name) return;
    if (isDelegateTool(name)) {
      const id = delegateTaskId(result);
      if (!id) { decorateFailedDelegate(card, result); return; }
      if (card.dataset.taskId && card.dataset.taskId !== id) {
        // 結果を読み直したら、前のタスクの内訳や操作を残さない。
        for (const node of card.querySelectorAll('.rt-target-logo, .host-mark, .rt-request, .rt-where, .rt-detail, .wt-delegate')) node.remove();
        for (const key of ['routed', 'routeSig', 'hostId', 'dstate']) delete card.dataset[key];
        cardRouting.delete(card);
        const res = card.querySelector('.tc-res');
        if (res) delete res.dataset.sig;
      }
      card.dataset.taskId = id;
      // 振り分けの記録。ply_delegate の結果（JSON）にある。タスクの一覧（running）にあればそちらを使う
      const routing = delegateResult(result)?.routing;
      if (routing) cardRouting.set(card, routing);
    } else if (card.querySelector(':scope > .tc-go') || !subagentToolsOf(ctx?.backend ?? activeBackendId()).has(name) || !card.dataset.id || capsOf(ctx?.backend ?? activeBackendId()).subagents === false) return;
    card.classList.add('tc-delegate');
    if (!card.querySelector(':scope > .tc-go')) card.append(goButton(t('timeline.delegate.openChild'), (b) => openFromCard(card, b)));
    const res = card.querySelector('.tc-res');
    if (res) watchValueWidth(res);
    if (card.dataset.taskId) {
      if (result && card.parentElement) paintDelegateCardsIn(card.parentElement, cardCtx.get(card)?.scope ?? null);
      else decorateDelegateCard(card);
    }
  }

  /** ply_delegate の 1 行目: サーバー名とツール名・入力の要約を、依頼の題に替える */
  function retitleDelegate(card, title) {
    const text = String(title ?? '').trim();
    if (!card.toolSubject || !text || card.dataset.retitled) return;
    card.updateToolHeading(parts => parts.filter(part => part.className !== 'tc-server' && part.className !== 'tc-note')
      .map(part => part.className.split(' ').includes('tc-main')
        ? { tag: 'span', className: 'tc-main tc-text', text, attrs: { title: text } } : part));
    card.dataset.retitled = '1';
  }

  const cardRouting = new WeakMap();

  function missingVocabTargets(list) {
    const seen = new Map();
    for (const item of list) {
      const backend = item?.backend;
      if (!backend) continue;
      const account = item.account ?? '';
      const k = JSON.stringify([backend, account]);
      if (!seen.has(k) && !cachedVocabFor(backend, account, { exact: true })) seen.set(k, [backend, account]);
    }
    return [...seen.values()];
  }

  const routingNames = {
    backend: (id) => fallbackName('backend', id, labelOf(id)),
    model: (backend, model, account = '') => (model ? fallbackName('model', backend, modelDisplayName(cachedVocabFor(backend, account)?.models ?? {}, model)) : ''),
  };

  function routingLogo(backend) { return backendLogo(backend, routingNames.backend(backend)); }

  /** 委譲結果の JSON。履歴の React の描画を待たずに読む */
  function delegateResultJson(card) {
    const text = card.toolResultText ?? '';
    if (!text.trim().startsWith('{')) return null;
    try { return JSON.parse(text); } catch { return null; }
  }

  /** routing の無い古いタスクでも、依頼元が委譲先を書いていれば固定の委譲として見せる */
  function inputRouting(card) {
    const input = card.toolInput;
    if (typeof input?.backend !== 'string' || !input.backend) return null;
    return { mode: 'pinned', kind: input.kind ?? '', target: { backend: input.backend, model: input.model ?? null } };
  }

  /** 固定の委譲の内訳（承認モード・作業場所）。ply_delegate の返り値から、無ければタスクの一覧から */
  function pinnedFacts(card, routing) {
    const result = delegateResultJson(card) ?? {};
    const task = taskById(card.dataset.taskId) ?? {};
    // 依頼元が子の設定を替えたら（ADR 0134）、ply_delegate の返り値は前の委譲先のもの。タスクの記録の今の mode を使う
    const mode = (routing.changed ? task.mode ?? result.mode : result.mode ?? task.mode) ?? '';
    // worktree の子は、パスの代わりに「作業場所」の行（ブランチ付き。paintDelegateWorkspace）が出る
    return { names: routingNames, mode: mode ? cachedVocabFor(routing.target.backend, routing.target.account ?? task.account ?? '')?.modes?.[mode]?.label ?? mode : '', cwd: task.worktree ? '' : result.cwd ?? task.cwd ?? '',
      compaction: task.compaction ?? null };
  }

  function delegateDetail(card, routing) {
    // 子の自動圧縮の閾値と内訳（タスクの記録の compaction。最後に走った子のターンの分。ADR 0166）
    return isAutoRouting(routing)
      ? routingDetail(routing, { showCandidates: showRoutingCandidates, names: routingNames, logo: routingLogo, onRetry: host => mountRetryEntry(host, t('routing.retry.open'), button => toggleRetry(card, button)),
        compaction: taskById(card.dataset.taskId)?.compaction ?? null })
      : pinnedDetail(routing, { ...pinnedFacts(card, routing), onRetry: host => mountRetryEntry(host, t('routing.retry.open'), button => toggleRetry(card, button)) });
  }

  const foldLabels = () => ({ open: t('dialog.work.showFull'), close: t('dialog.work.collapse') });

  /** 開いた内訳の先頭の「依頼」。4 行で畳み、はみ出すときだけシェブロン（自分の長い発言・バックグラウンドの詳細と同じ部品。web/fold.mjs） */
  function delegateRequest(card) {
    const task = card.toolInput?.task;
    if (typeof task !== 'string' || !task.trim()) return null;
    const box = el('div', 'rt-request');
    const text = el('div', 'rt-request-text');
    text.innerHTML = plainTextHtml(task.trim(), { paths: false });   // 字は書いたとおり。URL だけリンクにする
    box.append(el('div', 'rt-request-label', t('dialog.work.request')), text);
    // 閉じたカードでは高さが取れないので、開いて見えるようになってから測る（mountFold の measure）
    mountFold(box, text, { measure: true, labels: foldLabels() });
    return box;
  }

  function decorateDelegateCard(card) {
    const taskId = card.dataset.taskId;
    const routing = taskById(taskId)?.routing ?? cardRouting.get(card) ?? inputRouting(card);
    if (!routing?.target || card.dataset.routed) return;
    card.dataset.routed = '1';
    const auto = isAutoRouting(routing);
    // モデル・承認モードの表示名は語彙から。まだ無ければ取りに行き、届いたら理由の行を書き直す
    const missing = missingVocabTargets([routing.target, ...(routing.skipped ?? []).map(s => splitCandidate(s.candidate))]);
    for (const [b, acct] of missing) loadVocab(b, acct, taskById(taskId)?.cwd ?? '').then(() => { if (card.dataset.taskId === taskId) paintRouteLine(card, routing); }).catch(() => {});
    const head = card.querySelector('.tc-head');
    const label = head.querySelector('.tc-label');
    label.textContent = t('timeline.tool.label.delegate');
    // ロゴは題の前（カード・バックグラウンドの一覧の行・完了通知でそろえる）。名前は title と、行の読み上げ名（paintDelegateStates）が持つ
    const logo = routingLogo(routing.target.backend);
    logo.setAttribute('aria-hidden', 'true');
    logo.classList.add('rt-target-logo');
    label.after(logo);
    // ホストに任せたタスク: 題の前に ⇄ ホスト名（ホストがオフラインなら中抜き）。ホストの内訳の専用の行は作らない（固定の内訳のまま）
    const hostRow = taskById(taskId)?.host;
    if (hostRow) { logo.after(hostMark(hostRow)); card.dataset.hostId = hostRow.hostId; }
    card.dataset.routeSig = routeSig(routing);
    // 委譲先の行（自動の印・種類・難しさ → 行き先・飛ばした候補）は開いた中へ
    const route = el('span', 'rt-route');
    if (auto) {
      const mark = el('span', 'tc-auto', t('routing.auto'));
      mark.title = t('routing.autoTitle');
      route.append(mark);
    }
    const routeLogo = routingLogo(routing.target.backend);
    routeLogo.setAttribute('aria-hidden', 'true');
    routeLogo.classList.add('rt-target-logo');
    route.append(routeLogo, el('span', 'rt-route-text'));
    const where = el('div', 'rt-where');
    where.append(el('div', 'rt-request-label', t('routing.detail.target')), route);
    const request = delegateRequest(card);
    // 委譲の中身（依頼・委譲先・内訳）は主タブの面へ。タブの外に置くと「結果」タブが空の面になる
    (card.querySelector('.tc-pane-main') ?? card.querySelector('.tc-details-body'))?.prepend(...(request ? [request] : []), where, delegateDetail(card, routing));
    paintRouteLine(card, routing);
    paintRetried(card);
    // 開いたとき、子の作業場所（worktree のブランチ）の行を出す。「変更」の行（ADR 0085 の決定 6）は ADR 0354 でやめた
    const shell = card.querySelector('.tc-details');
    if (shell && !shell.dataset.gitHook) {
      shell.dataset.gitHook = '1';
      shell.addEventListener('toggle', () => { if (shell.open) paintDelegateWorkspace(card); });
      if (shell.open) paintDelegateWorkspace(card);
    } else if (shell?.open) paintDelegateWorkspace(card);
  }

  /** 委譲カードの「作業場所」の行（worktree のとき。ブランチと「worktree」。ADR 0089）。開いたときに出す */
  function paintDelegateWorkspace(card) {
    const task = taskById(card.dataset.taskId);
    card.querySelector('.wt-delegate')?.remove();
    if (!task?.worktree) return;
    const row = el('div', 'wt-delegate');
    const value = el('div', 'wt-delegate-value');
    const ic = el('span', 'wt-ic');
    ic.innerHTML = branchIcon;
    value.append(ic, el('span', null, t('worktree.label')), el('code', null, task.worktree.branch));
    value.title = task.worktree.path;
    row.append(el('div', 'wt-delegate-label', t('routing.detail.cwd')), value);
    card.querySelector('.rt-where')?.after(row);
  }

  /**
   * 自動の振り分けで使える委譲先が無かったカード（タスクはできていない）。見出しを成功と同じ「委譲 · 自動 · 種類・難しさ →」にして
   * 行き先の代わりに「使える委譲先がありません」、開かなくても見える位置に理由ごとの行と直す場所への入口、候補ごとの一覧は折りたたむ。
   * エージェント向けのエラー文（内部の理由のコード）は、開いた中の「入力・出力（JSON）」の折りたたみの奥に残す（docs/design-system.md「委譲カード」）
   */
  function decorateFailedDelegate(card, result) {
    if (!result || card.dataset.routed || !(result.isError ?? result.is_error)) return;
    const failure = parseRoutingFailure(typeof result === 'string' ? result : result.text);
    if (!failure) return;
    card.dataset.routed = '1';
    card.classList.add('tc-route-failed');
    const head = card.querySelector('.tc-head');
    const label = head.querySelector('.tc-label');
    label.textContent = t('timeline.tool.label.delegate');
    const auto = el('span', 'tc-auto', t('routing.auto'));
    auto.title = t('routing.autoTitle');
    const line = el('span', 'tc-route');
    const text = el('span', 'tc-route-text', t('routing.line.head', { kind: kindText(failure.kind), difficulty: difficultyText(failure.difficulty), target: t('routing.failure.none') }));
    line.title = text.textContent;
    line.append(auto, text);
    head.append(line);
    // 入力と返り値（エージェント向けのエラー文）は、成功・固定のカードと同じ「入力・出力（JSON）」の折りたたみの奥へ
    const open = (reason) => {
      if (reason === 'unavailable') return { label: t('routing.failure.openAgents'), run: () => { if ($('onboardingDialog').open) $('onboardingDialog').close(); dependencies.onboarding.open('setup'); } };
      if (reason === 'model_unknown' || reason === 'model_rejected') return { label: t('routing.failure.openDelegation'), run: () => { void dependencies.settingsConnection.openSettings('delegation'); } };
      if (['quota_full', 'quota_high', 'pace_high', 'pace_unknown'].includes(reason)) return { label: t('routing.failure.openUsage'), run: () => { void dependencies.settingsConnection.openSettings('usage'); } };
      return null;
    };
    const host = el('div', 'support-host');
    card.append(host);
    const draw = mountRoutingFailure(host);
    const paint = () => draw(routingFailureView(failure, { names: routingNames, open }));
    paint();
    // モデルの表示名は語彙から。まだ無ければ取りに行き、届いたら書き直す（折りたたみを開いていれば開いたまま）
    const missing = missingVocabTargets(failure.skipped.map(s => splitCandidate(s.candidate)));
    for (const [b, acct] of missing) loadVocab(b, acct, state.cwd || '').then(paint).catch(() => {});
  }

  /** 委譲先の印（依頼元が子の設定を替えると変わる。ADR 0134） */
  const routeSig = routing => [routing?.target?.backend, routing?.target?.model, routing?.changed?.at].join('|');

  /** 依頼元が委譲先を替えた。題の前と行き先の行のロゴ、行き先の行を新しい委譲先で書き直す */
  function repaintRouteTarget(card) {
    const routing = taskById(card.dataset.taskId)?.routing;
    if (!routing?.target || card.dataset.routeSig === routeSig(routing)) return;
    card.dataset.routeSig = routeSig(routing);
    for (const old of card.querySelectorAll('.rt-target-logo')) {
      const logo = routingLogo(routing.target.backend);
      logo.setAttribute('aria-hidden', 'true');
      logo.classList.add('rt-target-logo');
      old.replaceWith(logo);
    }
    paintRouteLine(card, routing);
  }

  function paintRouteLine(card, routing) {
    const line = card.querySelector('.rt-route');
    if (!line) return;
    line.lastChild.textContent = routingLine(routing, routingNames);
    line.title = line.lastChild.textContent;
    // 内訳の候補の名前も語彙が届いてから書き直す（開いていないので作り直してよい。やり直しの面を開いていたら触らない）
    const detail = card.querySelector('.rt-detail');
    if (detail && !detail.querySelector('.rt-retry-open[aria-expanded="true"], .rt-retry-open:disabled')) {
      detail.replaceWith(delegateDetail(card, routing));
      paintRetried(card);
    }
  }

  /** 内訳の「やり直し」の行（このタスクを人が別の候補でやり直したもの）。タスクの一覧が変わるたびに書き直す */
  function paintRetried(card) {
    const box = card.querySelector('.rt-retried');
    if (!box) return;
    const retries = allTasks().filter(x => (x.routing?.retry?.of ?? x.retryOf) === card.dataset.taskId);
    // 4 秒ごとの放送で変わっていなければ触らない（「開く」のフォーカスを奪わない）
    const sig = retries.map(x => `${x.taskId}:${x.status}:${x.model}:${x.account ?? ''}`).join();
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    showRetriedTasks(box, retries.map(task => ({
      id: task.taskId, icon: routingLogo(task.backend), state: TASK_STATUS[task.status] ?? task.status ?? '',
      name: routingNames.model(task.backend, task.model, task.account ?? '') || task.model || labelOf(task.backend),
      open: () => openWork('t:' + task.taskId, cardCtx.get(card)?.scope ?? null),
    })), t);
  }

  /** タスクの一覧が変わったら、会話の中の委譲カードを追いつかせる（記録が後から届いたカード・やり直しの行） */
  function paintDelegateCards() {
    for (const [root, scope] of delegateRoots()) paintDelegateCardsIn(root, scope);
  }

  function paintDelegateCardsIn(root, scope) {
    const missing = [];
    for (const card of root.querySelectorAll('.tc[data-task-id]')) {
      if (card.dataset.routed) { repaintRouteTarget(card); paintRetried(card); }
      else decorateDelegateCard(card);
      // 始まって終わるまでが running の配信の間に収まった委譲は、会話の分を読んだ後に増えている。カードの分だけ 1 度読む
      const id = card.dataset.taskId;
      if ((scope || (dependencies.taskRoot && dependencies.taskRoot === state.current)) && !askedTasks.has(id) && !taskById(id)) {
        askedTasks.add(id);
        missing.push(id);
      }
    }
    paintDelegateStates(root, scope);
    if (missing.length) void taskIndex.fetch(missing, { roots: scope ? [...scope.sessions()] : [dependencies.taskRoot] });
  }

  /**
   * 委譲カードの右端（値の列）。動いている間は弧と経過（m:ss）、承認待ちは差し色の字だけ、失敗は「✕ 失敗」、
   * 終わったものは静止した印（✓・横線）。終わった時刻は触れたときだけ。弧・印で足りる状態の字は出さない（ADR 0067）。
   * 印の名前は読み上げ・title が持つ
   */
  function delegateStateOf(item) {
    if (item.waiting) return { key: 'waiting', text: TASK_STATUS.waiting };
    // ホストがオフライン: 時計を止め、衛星と「HH:MM まで」（知らないことを進めない）
    if (item.live && item.hostOffline) return { key: 'offline', mark: markOf(item), when: item.hostUntil ? t('dialog.work.hostUntil', { time: clockOf(item.hostUntil) }) : '' };
    if (item.live) return { key: 'running', mark: markOf(item), start: timeOf(item.startedAt) };
    const when = elapsedText(item);
    if (item.status === 'completed') return { key: 'done', mark: markOf(item), when };
    // 上限で止まった子は、失敗と分けて解除の見込みを出す（過ぎていれば「上限で停止」だけ）
    if (item.status === 'failed' && item.limit) {
      const resetsAt = Number(item.limit.resetsAt);
      return { key: 'failed', mark: null, when, text: Number.isFinite(resetsAt) && resetsAt > Date.now()
        ? t('timeline.result.limitedUntil', { time: clockOf(resetsAt) }) : t('timeline.result.limited') };
    }
    if (item.status === 'failed') return { key: 'failed', mark: null, text: t('timeline.result.failed'), when };
    return item.status ? { key: 'stopped', mark: markOf(item), when } : null;
  }

  const taskChromePresentations = new WeakMap();

  function paintTaskChrome(card, row) {
    let view = taskChromePresentations.get(card);
    if (!row?.windows) {
      if (view) { view.destroy(); view.host.remove(); taskChromePresentations.delete(card); }
      return;
    }
    if (!view) {
      const details = card.querySelector(':scope > .tc-details');
      if (!details) return;
      const host = el('div', 'tc-task-chrome');
      details.after(host);
      view = { host, ...createTaskChromePresentation(host) };
      taskChromePresentations.set(card, view);
    }
    const busy = closingChildWindows.has(row.sessionId);
    if (view.row === row && view.busy === busy) return;
    Object.assign(view, { row, busy });
    view.draw({ row, open: openChildChromeWindow, close: closeChildChromeWindow, busy, t });
  }

  function paintDelegateStates(root = thread, scope = null) {
    const cards = [...root.querySelectorAll('.tc[data-tool]')].filter(c => c.querySelector(':scope > .tc-go'));
    if (!cards.length) return;
    const items = backgroundItems(scope).filter(i => i.group === 'agent');
    for (const card of cards) {
      if (card.dataset.taskId) paintTaskChrome(card, taskChromeRows.get(card.dataset.taskId));
      const res = card.querySelector('.tc-res');
      if (!res || card.classList.contains('tc-error')) continue;
      const item = card.dataset.taskId ? items.find(i => i.taskId === card.dataset.taskId) : items.find(i => i.origin && i.origin === card.dataset.id);
      const next = item ? delegateStateOf(item) : null;
      // worktree が終わった後も台帳に残っている（未取り込み）。閉じた行の右端に出す（ADR 0089）
      const unmerged = Boolean(item?.worktree?.live) && !item.live;
      const sig = next ? `${next.key}|${next.when ?? ''}|${next.mark?.getAttribute('aria-label') ?? ''}|${next.text ?? ''}|${unmerged ? 'u' : ''}` : '';
      // 読み上げ名は、題・委譲先・状態。押すと開く（summary は開閉の状態を持つ）
      const head = card.querySelector('.tc-head');
      const stateName = next ? (next.key === 'waiting' ? TASK_STATUS.waiting : next.mark?.getAttribute('aria-label') ?? next.text ?? '') : '';
      const agent = item ? [labelOf(item.backend), modelText(item)].filter(Boolean).join(' ') : '';
      head.setAttribute('aria-label', t('timeline.delegate.label', { title: card.querySelector('.tc-main')?.textContent ?? '', agent, state: stateName }));
      if (res.dataset.sig === sig) continue;
      // 走っている・承認待ち・失敗のカードは沈めない（web/tools.css）
      if (next?.key === 'waiting') card.dataset.dstate = 'waiting';
      else if (item?.live) card.dataset.dstate = 'running';
      else if (item?.status === 'failed') card.dataset.dstate = 'failed';
      else delete card.dataset.dstate;
      card.paintStatus({
        delegate: { unmerged, when: next?.when },
        waiting: next?.key === 'waiting',
        error: next?.key === 'failed',
        marker: next?.mark,
        runningSince: next?.key === 'running' && next.start ? next.start : undefined,
        elapsed: clockText,
        text: next?.text,
      });
      res.dataset.sig = sig;
    }
  }

  /** 「別の候補でやり直す」の面を開閉する。候補は設定 › 委譲と同じ一覧から、今使えるものだけ */
  const retryMenus = new WeakMap();

  async function toggleRetry(card, button) {
    const close = retryMenus.get(button);
    if (close) { close(); return; }
    button.disabled = true;
    try {
      const data = await conversationSupport.delegationRouting();
      const taskId = card.dataset.taskId;
      const task = taskById(taskId);
      const routing = task?.routing ?? cardRouting.get(card);
      for (const [b, acct] of missingVocabTargets(data.candidates ?? [])) await loadVocab(b, acct, task?.cwd ?? '').catch(() => {});
      if (!button.isConnected || !button.getClientRects().length) return;
      const choices = retryOptions(retryCandidates(data.candidates, routing, (data.settings?.levels ?? []).map(l => l.id)), routingNames, routingLogo);
      retryMenus.set(button, openRoutingRetry(button, { t, choices, running: TASK_LIVE.has(task?.status),
        run: args => conversationSupport.retryTask(taskId, args),
        close: result => {
          retryMenus.delete(button);
          button.setAttribute('aria-expanded', 'false');
          if (result?.task) {
            const scope = cardCtx.get(card)?.scope;
            for (const id of scope ? scope.sessions() : [dependencies.taskRoot]) taskIndex.add(id, [result.task]);
          }
          paintRetried(card);
        } }));
      button.setAttribute('aria-expanded', 'true');
    } catch (e) { return t('routing.retry.failed', { error: e.message }); }
    finally { button.disabled = false; }
  }

  /** 子の会話を開けなかったとき。カードのすぐ下の一行（会話の流れには入れない） */
  function cardNote(card, text) {
    card.querySelector(':scope > .tc-go-note')?.remove();
    card.append(el('p', 'tc-endpoint-note tc-go-note', text));
  }

  return {
    isDelegateTool, clockIcon, goButton, watchValueWidth, linkDelegateCard, routingNames, routingLogo,
    paintDelegateCards, paintDelegateStates, cardNote,
  };
}
