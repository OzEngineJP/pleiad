// 投稿を送っている間の「送信中」の行（チャンネルの流れ・スレッド）。
// 止まっているクラウドへ投稿すると、ルーターが起こしてから届ける（web/stopped-treatment.mjs で扱いが wake の op）。
// その待ちの間、入力欄は空になり投稿はまだ流れに無い。何も出ないと送れたのか分からないので、
// 送った本文と「送信中」（Chats の送信待ちの吹き出しと同じ部品 UnsentMessage）を入力欄のすぐ上に置く。
// 速く届いた投稿は出さない（SENDING_ROW_DELAY の間に終われば、本物の投稿がそのまま載る）。
// 届いた・失敗したら外す（失敗は入力欄に本文が戻り、「送れませんでした」が入力欄に出る。ChannelComposer.tsx）。
import { flushSync } from 'react-dom';
import { t } from '../../i18n.mjs';
import type { MountRoot } from '../entry';
import { UnsentMessage } from '../history/UnsentMessage';
import { getSelfPerson, PersonFace } from '../parts/PersonFace';

export const SENDING_ROW_DELAY = 400;

export function SendingRow({ text }: { text: string }) {
  const name = getSelfPerson().name || t('channels:feed.you');
  return <div className="post mine" data-author="human" data-sending="true">
    <PersonFace name={name} className="post-av you" />
    <div className="post-main">
      <div className="post-head"><b className="post-name">{name}</b></div>
      <div className="post-body body">{text}</div>
      <div className="outbox-status"><UnsentMessage kind="queued" /></div>
    </div>
  </div>;
}

/**
 * anchor（入力欄）のすぐ上に「送信中」の行を出す。返す関数で外す（まだ出ていなければ、出さない）
 * @returns 外す
 */
export function mountSendingRow(createRoot: MountRoot, { anchor, text, delay = SENDING_ROW_DELAY }:
{ anchor: Element; text: string; delay?: number }): () => void {
  let slot: HTMLElement | null = null;
  let root: ReturnType<MountRoot> | null = null;
  const timer = setTimeout(() => {
    // 入れ物は入力欄の外側の殻（中身・id を持たない同じ種類の要素）。DOM を直に作る呼び出しを増やさない（web 全体の基準）
    slot = anchor.cloneNode(false) as HTMLElement;
    slot.removeAttribute('id');
    slot.className = 'ch-sending col-lane';
    anchor.before(slot);
    root = createRoot(slot);
    flushSync(() => root?.render(<SendingRow text={text} />));
  }, delay);
  return () => {
    clearTimeout(timer);
    root?.unmount();
    slot?.remove();
    root = null;
    slot = null;
  };
}
