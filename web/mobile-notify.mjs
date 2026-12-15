import { remoteBridge } from './shell-bridge.mjs';
// スマホのアプリ（モバイル版の殻）の中だけで効く、離れていても届く通知の画面側。
//
// - 通知の許可はインストール時に尋ねない。アプリを開いている間に最初の作業が終わったとき、会話の上に帯
//   「離れていても知らせますか？ [オンにする]」を出す。押すと殻が許可を尋ね、前面サービスを始める（plyRemote.notify.enable）
// - 「あとで」は殻に覚えさせる（もう帯は出さない。スマホのアプリの設定 › 通知からいつでもオンにできる）
// - 通知を押して開いたときの行き先: 殻が会話の id を渡す（開いた直後は URL の ?open=、開いている間は plyremote:open）
//
// 殻（mobile/android の HostActivity）が window.plyRemote.notify = { state(), enable(), dismiss() } を入れる。無い画面（デスクトップ・ブラウザー）では何もしない。
/**
 * @param host        window（試験では偽物）
 * @param present     会話の上の通知の帯を表示する
 * @param openSession (sessionId) => 会話を開く
 */
export function setupMobileNotify({ host = window, present, openSession, managedLifecycle = false }) {
  const api = remoteBridge(host)?.notify;
  let pending = false, shown = false, disposed = false;

  function hide() {
    shown = false;
    present(null);
  }

  function show() {
    if (shown) return;
    shown = true;
    present({
      async onEnable() {
        try { await api.enable(); } catch { /* 殻が案内を出す。帯は閉じる */ }
        hide();
      },
      onLater() { try { api.dismiss(); } catch { /* 済み */ } hide(); },
    });
  }

  function opened(e) {
    const id = e?.detail?.sessionId;
    if (!disposed && typeof id === 'string' && id) void openSession(id);
  }
  if (api && !managedLifecycle) host.addEventListener?.('plyremote:open', opened);

  return {
    /** 生きている完了（リプレイではない）を見たとき。通知がまだオンでなく、帯を閉じていなければ出す */
    async completed(replay = false) {
      if (disposed || !api || replay || shown || pending) return;
      pending = true;
      try {
        const st = await api.state();
        if (!disposed && st && st.enabled !== true && st.dismissed !== true) show();
      } catch { /* 殻が答えないなら出さない */ }
      pending = false;
    },
    /** 開いた直後の URL の ?open=<会話> を 1 回だけ取り出す（取り出したら URL から消す） */
    takeOpenRequest() {
      try {
        const url = new URL(host.location.href);
        const id = url.searchParams.get('open');
        if (!id) return null;
        url.searchParams.delete('open');
        host.history?.replaceState?.(null, '', url.pathname + url.search + url.hash);
        return id;
      } catch { return null; }
    },
    /** 古い会話リンク（?open=<会話>&host=<ホスト> 等）を 1 回だけ取り出し、URL から消す */
    takeOpenTarget() {
      try {
        const url = new URL(host.location.href);
        const id = url.searchParams.get('open');
        const hostId = url.searchParams.get('host') || url.searchParams.get('hostId');
        if (!id) return null;
        url.searchParams.delete('open');
        url.searchParams.delete('host');
        url.searchParams.delete('hostId');
        host.history?.replaceState?.(null, '', url.pathname + url.search + url.hash);
        return hostId ? { sessionId: id, hostId } : id;
      } catch { return null; }
    },
    hide, opened,
    dispose() { disposed = true; if (!managedLifecycle) host.removeEventListener?.('plyremote:open', opened); hide(); },
    get available() { return Boolean(api); },
  };
}
