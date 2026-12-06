// 設定 › エージェントの接続先の一覧が、共有の DOM の部品と React の間で受け渡す場所。
// 一覧の中身（アカウント・接続先の面）は会話の入力欄・初回の案内と共有する部品が作るので、React が触らない枠へ置き、焦点を戻す。
// 枠の下の DOM は共有の部品が作ったものなので、ここでは新しい検索の手段を増やさず、木を辿って探す。

/** root の下（root を含まない）で、最初に条件に合う要素 */
function findWithin(root, match) {
  for (const child of root.children) {
    if (match(child)) return child;
    const inner = findWithin(child, match);
    if (inner) return inner;
  }
  return null;
}
const cardOf = (root, agent) => findWithin(root, el => el.matches('.agent-card') && el.dataset.agent === agent);

/** カードごとの接続先の一覧を、React が触らない枠（.agent-conn）へ置き直す。面を一度退避して戻し、焦点も戻す */
export function placeConnectionLists(root, cards, source) {
  const focus = source.parkConnPanels(root);
  for (const c of cards) {
    if (!c.hasConns) continue;
    source.askConnLists(c.b);
    const card = cardOf(root, c.b.id);
    const host = card && findWithin(card, el => el.matches('.agent-conn'));
    if (!host) continue;
    while (host.firstChild) host.firstChild.remove();
    host.append(source.connPanel(c.b, c.st, { accounts: c.accounts, endpoints: c.endpoints }));
  }
  source.restoreConnPanels(root);
  source.restoreConnFocus(focus);
}

/** 押した場所に居た要素が描き直しで消えるカードの、同じ役の要素（selector は dataset と属性の単純な形） */
function roleElement(card, sel) {
  return findWithin(card, el => el.matches(sel));
}

/**
 * 描き直しで押したボタンが入れ替わったカードの焦点を、同じ役の要素へ戻す。
 * keep: 描き直す前に居た場所（{ sel, agent }）。居場所が失われたときだけ動かす（ほかへ移っていたら奪わない）
 */
export function settleFocus(root, { focusTargets, authState, keep }) {
  const active = document.activeElement;
  const lost = !active || active.tagName === 'BODY';
  const target = focusTargets.auth;
  if (target && Boolean(authState.get(target.agent)?.pending) === target.pending) {
    const card = cardOf(root, target.agent);
    const next = card && roleElement(card, '[data-act="login"],[data-act="cancel"]');
    focusTargets.auth = null;
    if (lost) next?.focus();
  } else if (keep && lost) {
    const card = cardOf(root, keep.agent);
    (card && roleElement(card, keep.sel))?.focus({ preventScroll: true });
  }
  // ログアウトの確かめを開いた（［やめる］へ）・閉じた（［ログアウト］へ）・済んだ（［ログインする］へ）
  if (focusTargets.logout) {
    const card = cardOf(root, focusTargets.logout.agent);
    (card && roleElement(card, focusTargets.logout.sel))?.focus({ preventScroll: true });
    focusTargets.logout = null;
  }
}
