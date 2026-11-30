import { el, svgEl } from './dom.mjs';

function authKeepSel(sec, a) {
  if (!sec.contains(a) || !a?.closest?.(".agent-card")) return null;
  if (a.matches(".connect")) return ".connect";
  if (a.matches("[data-add]")) return "[data-add]";
  if (a.matches(".conn-kinds .mp-preset")) return `.conn-kinds .mp-preset[data-kind="${CSS.escape(a.dataset.kind ?? "")}"]`;
  // CLI のログインのカードの中の確かめ（ログアウトの［やめる］［ログアウト］）。描き直しても確かめの中に居させる（Esc が確かめに届くように）
  if (a.matches(".mp-confirm [data-confirm]")) return `[data-conn="cli"] .mp-confirm [data-confirm="${CSS.escape(a.dataset.confirm ?? "")}"]`;
  const act = a.closest("[data-act]");
  return act ? `[data-act="${act.dataset.act}"]` : null;
}

// The connection panels are shared with other entry points. Their state and
// commands stay with their controllers, while this view owns the agent cards.
export function createAgentSetupPresentation({
  read, subscribe, agentRows, rowAgent, isRemote, askConnLists, connCounts,
  checkAuthNow, askLogout, toggleAgentConn, connPanel, authLinks, authUrlBox,
  parkConnPanels, restoreConnPanels, restoreConnFocus, closeAgentConns,
  openAgent, focusTargets,
}, t) {
  return function attach({ cards: sec, live }, agent) {
    const authSpoken = new Map();

    function paint() {
      const state = read();
      const targets = state.backends;
      sec.hidden = targets.length === 0;
      const focus = parkConnPanels(sec);
      // 描き直しで消えるカードの要素（［ログイン］［やめる］・［接続先］・［＋ 接続先を追加］・種類のタイル）に居たら、同じカードの同じ役の要素へ戻す
      const keepSel = authKeepSel(sec, document.activeElement);
      const keepAgent = keepSel ? document.activeElement.closest(".agent-card")?.dataset.agent : null;
      sec.replaceChildren();
      const plan = agentRows.plan(targets.map(rowAgent));
      const list = el("div", "agent-list");
      for (const b of targets) {
        const st = state.auth.get(b.id) ?? {};
        const card = el("article", "agent-card");
        card.dataset.agent = b.id;
        const text = st.installed === false ? t("settings.agents.notInstalled") : !st.supported ? (st.error ? t("settings.agents.statusError", { error: st.error }) : t("settings.agents.loginUnsupported"))
          : st.pending ? t("settings.agents.loginPending")
          : st.checkFailed ? t("settings.agents.checkFailed")
          : st.unconfirmed ? t("settings.agents.unconfirmed")
          : st.loggedIn ? t("settings.agents.stateOn")
          : t("settings.agents.loggedOut");
        // 行は初回の案内・会話の中の一覧と同じ部品（web/agent-row.mjs）。ここだけが持つ操作（ログアウト・状態を確認・接続）は行の右の列へ足す
        const rowEl = agentRows.build(rowAgent(b), { near: plan.near });
        const actions = rowEl.querySelector(".ar2-a");
        // 接続先の一覧を持つエージェント（アカウント・互換）。持たない Devin の頭の行は今のまま（ADR 0359。Antigravity は 2 つ目以降のアカウントを持つので Claude・Codex と同じ）
        const accounts = b.capabilities?.accounts && st.installed !== false;
        const endpoints = b.capabilities?.compatEndpoints && st.installed !== false;
        const conns = st.installed !== false && Boolean(accounts || endpoints || b.defaultConnectionLabel);
        if (conns) {
          askConnLists(b);
          // 頭の行の状態は「● 接続先 N」か「⚠ 対応が要る接続先 N」。ログイン・ログアウトは CLI のログインのカードへ移す
          const body = agentRows.bodyOf(rowAgent(b));
          // 登録したアカウントが使えるだけで CLI のログインが無い（accountReady）行も、数で見せる（CLI のカードに「ログインしていません」が出る）
          if (["ok", "nologin", "expired"].includes(body) || (body === "unconfirmed" && st.accountReady && !st.loggedIn && !st.unconfirmed)) {
            const { n, fix } = connCounts(b, st);
            rowEl.querySelector(".ar2-h .arow-s")?.replaceChildren(el("span", fix ? "st fail" : "st", fix ? t("conn.needFix", { n: fix }) : t("conn.count", { n })));
          }
          actions.querySelector(':scope > [data-act="login"]')?.remove();
          if (st.supported && !st.pending && !isRemote() && !actions.querySelector('[data-act="check"]')) {
            const check = el("button", "btn", t("settings.agents.checkStatus"));
            check.type = "button";
            check.dataset.act = "check";
            check.onclick = (e) => { e.stopPropagation(); checkAuthNow(b); };
            actions.append(check);
          }
        } else if (st.supported && st.loggedIn && !st.pending && !isRemote()) {
          const out = el("button", "btn", t("settings.agents.signOut"));
          out.type = "button";
          out.dataset.act = "login";
          out.onclick = (e) => { e.stopPropagation(); askLogout(b); };
          // ログイン済みでも［状態を確認］を残す: 受動の確認では接続やモデルが空のまま残ることがあるため、人の明示操作で確かめ直せる入口にする
          const check = el("button", "btn", t("settings.agents.checkStatus"));
          check.type = "button";
          check.dataset.act = "check";
          check.onclick = (e) => { e.stopPropagation(); checkAuthNow(b); };
          actions.append(out, check);
        }
        if (conns) {
          const connect = el("button", "btn connect");
          connect.type = "button";
          connect.append(el("span", "t", t("conn.toggle")));
          const chev = svgEl("svg", { viewBox: "0 0 12 12", "aria-hidden": "true" });
          chev.append(svgEl("path", { d: "M2 4l4 4 4-4", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round" }));
          connect.append(chev);
          connect.setAttribute("aria-expanded", "false");
          connect.onclick = (e) => { e.stopPropagation(); toggleAgentConn(b); };
          actions.append(connect);
        }
        card.append(rowEl);
        // 使っているアカウントと CLI の在り処（あるものだけ。版は説明の title に出す。ADR 0212）。接続先の一覧を持つエージェントのメールは CLI のログインのカードへ
        const meta = el("div", "agent-meta");
        if (!conns && st.loggedIn && st.account) meta.append(el("span", "acct", st.account));
        if (st.cliPath) {
          if (meta.childNodes.length) meta.append(el("span", "sep", "·"));
          const where = el("span", "path", st.cliPath);
          if (st.cliVersion) where.title = t("settings.agents.cliVersion", { agent: b.label, version: st.cliVersion });
          meta.append(where);
        }
        if (meta.childNodes.length) card.append(meta);
        // 接続先の一覧（開け閉めはカードの右上の［接続先］だけ。面に見出しと［閉じる］は置かない）
        if (conns) {
          const conn = el("div", "agent-conn");
          conn.hidden = true;
          conn.append(connPanel(b, st, { accounts, endpoints }));
          card.append(conn);
        }
        // 直前のログインの時間切れ・失敗（やめたものは出さない）
        const failed = !st.pending && state.authNote.get(b.id);
        if (failed) card.append(el("div", "auth-note", failed));
        // 接続先の一覧を持たないエージェントのログアウトの失敗は、頭の行の［ログアウト］を押したこのカードに出す（持つものは CLI のログインのカード）
        const outFailed = !conns && state.logoutNote.get(b.id);
        if (outFailed) { const note = el("div", "auth-note", outFailed); note.setAttribute("role", "alert"); card.append(note); }
        // 待っている間の、ログインの画面を開く・リンクを写す入口（URL はホストの窓にだけ届く）
        const pend = st.pending && state.authUrl.get(b.id);
        const links = pend && authLinks(pend.url);
        if (links) card.append(links);

        const box = authUrlBox(b.id);
        if (box) card.append(box);
        list.append(card);
        // 状態が変わったカードだけ読み上げる（初めて描くときは読まない）
        const said = [text, failed].filter(Boolean).join(" ");
        if (authSpoken.has(b.id) && authSpoken.get(b.id) !== said) live.textContent = `${b.label}: ${said}`;
        authSpoken.set(b.id, said);
      }
      if (targets.length) sec.append(list);
      restoreConnPanels(sec);
      restoreConnFocus(focus);
      // 押したボタンが消えたカードでは、入れ替わったボタンへ。描き直しで消えたボタンは同じ役のボタンへ戻す
      const lost = !document.activeElement || document.activeElement === document.body;
      if (focusTargets.auth && Boolean(state.auth.get(focusTargets.auth.agent)?.pending) === focusTargets.auth.pending) {
        const target = sec.querySelector(`[data-agent="${focusTargets.auth.agent}"] :is([data-act="login"],[data-act="cancel"])`);
        focusTargets.auth = null;
        if (lost) target?.focus();
      } else if (keepSel && keepAgent && lost) {
        sec.querySelector(`[data-agent="${keepAgent}"] ${keepSel}`)?.focus({ preventScroll: true });
      }
      // ログアウトの確かめを開いた（［やめる］へ）・閉じた（［ログアウト］へ）・済んだ（［ログインする］へ）
      if (focusTargets.logout) {
        sec.querySelector(`[data-agent="${focusTargets.logout.agent}"] ${focusTargets.logout.sel}`)?.focus({ preventScroll: true });
        focusTargets.logout = null;
      }
    }

    const stop = subscribe(paint);
    paint();
    if (agent) openAgent(agent, sec);
    return () => {
      stop();
      closeAgentConns(sec);
      sec.replaceChildren();
    };
  };
}
