import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DatabaseBlock, DatabasePage, type DatabaseClient } from '../../../web/ui/workspace-pages/database';
import { createUiStore } from '../../../web/ui/data/ui-store.mjs';
import { notify } from '../../../web/file-actions.mjs';
import { setupLongPress } from '../../../web/long-press.mjs';

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme') || 'light';
const ids = JSON.parse(params.get('ids') || '{}');
// 試験用: ホストの capabilities の答えを差し替える（Plus につないだページの入口の絞り込みを確かめる）
const capabilities = params.get('capabilities');
// 試験用: アプリと同じ知らせ（下の中央の帯）を出す。付けなければ、読み上げだけの知らせになる
const notice = params.get('toast') === 'true' ? notify : undefined;
// The app calls this at start-up: a touch long press becomes a contextmenu
setupLongPress();
const store = createUiStore();
const client: DatabaseClient = {
  scope: { subscribe: store.subscribe, getSnapshot: () => store.getState().current ?? 0 },
  async request(operation, input, options) {
    if (operation === 'capabilities' && capabilities) return JSON.parse(capabilities);
    const prefix = params.get('plus') === 'true' ? '/fixture-plus/' : '/workspace-data/';
    const response = await fetch(prefix + operation, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: options?.signal,
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.message ?? result.code), { code: result.code });
    return result;
  },
};

function Fixture() {
  const [linked, setLinked] = useState(params.get('linked') === 'true');
  const [full, setFull] = useState<{ databaseId: string; viewId?: string }>();
  return <>
    <nav className="fixture-nav" aria-label="試験用ページ一覧">
      <strong>ページ</strong>
      <a href="#" onClick={event => { event.preventDefault(); setFull(undefined); setLinked(false); }}>案件管理</a>
      <a href="#" onClick={event => { event.preventDefault(); setFull(undefined); setLinked(true); }}>週次レビュー</a>
    </nav>
    <main className="fixture-main">
      <div className="fixture-path">ページ　/　{linked ? '週次レビュー' : '案件管理'}</div>
      {full ? <DatabasePage client={client} {...full} notify={notice} onBack={() => setFull(undefined)} /> : <>
        <div className="fixture-intro">
          <small>制作チーム</small>
          <h1>{linked ? '週次レビュー' : '案件管理'}</h1>
          <p>{linked ? '今週の進捗と次の対応を確認する。' : '公開に向けた案件の進捗と見積もりをまとめる。'}</p>
        </div>
        <DatabaseBlock client={client} pageId={linked ? ids.linkPage : ids.page} blockId={linked ? ids.linkBlock : ids.block}
          display={linked ? 'linked' : 'inline'} onOpenDatabase={setFull} notify={notice} />
      </>}
    </main>
  </>;
}

createRoot(document.getElementById('app')!).render(<Fixture />);
