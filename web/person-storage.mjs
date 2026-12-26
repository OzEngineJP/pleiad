// 印の無い記録は最初の PC の人の物。古い鍵のまま読み書きする。
// サーバーの drafts.* は鍵を画面から受け取るので、他人の印を直接指定させない。
const prefix = 'pleiad-person:';
export function personKey(owner, key) {
  if (owner == null || key.startsWith(prefix)) return null;
  return owner ? prefix + encodeURIComponent(owner) + ':' + key : key;
}

// 素のモジュールと画面の束の両方から読む。開いた窓の印は最後まで固定する。
// 古い窓の終了時の書き込みも、その人の欄へ戻す。
export function personStorage(storage = globalThis.localStorage, owner = globalThis.document?.documentElement?.dataset?.person ?? '') {
  const keyOf = key => personKey(owner === 'pending' ? null : owner, key);
  return {
    getItem(key) { const id = keyOf(key); return id === null ? null : storage?.getItem(id) ?? null; },
    setItem(key, value) { const id = keyOf(key); if (id !== null) storage?.setItem(id, value); },
    removeItem(key) { const id = keyOf(key); if (id !== null) storage?.removeItem(id); },
  };
}

export function watchPerson(owner, reload) {
  let leaving = false;
  return next => {
    // 未確定・ログアウト中は前の人を覚えておく。同じ人が戻ればそのまま。
    if (owner == null && next != null) owner = next;
    if (!leaving && next != null && next !== owner) {
      leaving = true;
      reload(next);
    }
    return leaving;
  };
}

// ブラウザー版はホストを選ぶ前に Plus へ入る。前の版が最後に覚えた人だけが
// 印の無い記録を引き継ぐ。ほかのタブにもログインの変更を知らせる。
const activeAccount = 'pleiad-active-person';
export function browserPerson(uid, storageOf, workspaceKey) {
  if (!uid) return null;
  let owner = 'plus:' + uid;
  try {
    const storage = storageOf();
    const key = 'pleiad-first-person';
    if (!storage.getItem(key)) {
      let previous;
      try { previous = JSON.parse(storage.getItem(workspaceKey))?.uid; } catch {}
      storage.setItem(key, previous || uid);
    }
    if (storage.getItem(key) === uid) owner = '';
    storage.setItem(activeAccount, uid);
  } catch {}
  return owner;
}

// タブの題は本文を覆っても残る。裏で題が変わった場合も、覆いが外れてから戻す。
function protectTitle(root) {
  const page = root.ownerDocument;
  let saved;
  const observer = new MutationObserver(() => {
    if (root.matches('.plus-entrance-open, .person-checking')) {
      if (page.title !== 'Pleiad') {
        saved = page.title;
        page.title = 'Pleiad';
      }
    } else if (saved !== undefined) {
      if (page.title === 'Pleiad') page.title = saved;
      saved = undefined;
    }
  });
  observer.observe(root, { attributes: true, attributeFilter: ['class'] });
  observer.observe(page.head, { childList: true, characterData: true, subtree: true });
}

export function startPerson({ root, owner, session, flush, checking }) {
  root.dataset.person = owner ?? 'pending';
  protectTitle(root);
  let timer, dismiss;
  function cover(on) {
    if (root.classList.contains('person-checking') === on) return;
    root.inert = on;
    root.classList.toggle('person-checking', on);
    // 覆うのは即時。短い切り替えで点滅しないよう、確認中の表示だけを遅らせる。
    if (on) timer = setTimeout(() => { dismiss = checking(); }, 200);
    else {
      clearTimeout(timer);
      dismiss?.();
      dismiss = undefined;
    }
  }
  const changed = watchPerson(root.dataset.person, () => {
    try { flush(); } catch {}
    // 前の人の画面は再読み込みの完了を待たず、その場で操作も表示も止める。
    cover(true);
    const url = new URL(location.href);
    url.hash = '';
    for (const key of ['workspace', 'tenant', 'session', 'channel', 'thread']) url.searchParams.delete(key);
    try { history.replaceState(null, '', url); } catch {}
    location.reload();
  });
  if (session) {
    const uid = session.account.uid ?? session.account.accountId;
    const check = next => { if (next && next !== uid) changed('plus:' + next); };
    addEventListener('storage', event => { if (event.key === activeAccount) check(event.newValue); });
    addEventListener('pageshow', event => {
      if (event.persisted) try { check(localStorage.getItem(activeAccount)); } catch {}
    });
  }
  return (next, login) => {
    if (changed(next)) return true;
    // ログイン通知が台帳の更新より先に来る。ログアウト時の未確定は入口に任せる。
    if (login && next === null) cover(true);
    else if (next != null) cover(false);
    return false;
  };
}
