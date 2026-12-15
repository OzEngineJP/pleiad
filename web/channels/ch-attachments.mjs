// チャンネル・スレッドの入力欄の添付（docs/specs/host.md）。中身は Chats の入力欄と同じ部品（web/composer/attachments.mjs）で、
// ここはチャンネルの入力欄の持ち方だけを決める: クリップのボタンと隠した file input を自分で作る・置き場の分け先はチャンネルの id
// （<データ置き場>/uploads/<チャンネル id>/）・持ち主は下書きの key・出どころは「この端末」だけ。
// 出どころを選ばせる口（ホストのファイル・フォルダー）は持たない: Chats の作業ディレクトリに結び付いているため。
import { hostOrOwnOrNull } from '../host-ref.mjs';

/**
 * @param {{ requestAttachment: Function, whenOnline?: Function, openImage?: Function, filePreview?: object, viewHostId?: () => string|null }} host
 * viewHostId は見ている面のホスト（web/channels/index.mjs）。札の画像をそのホストから読む（web/host-media.mjs）
 */
export function channelAttachmentHost({ requestAttachment, whenOnline, openImage, filePreview, viewHostId }) {
  return { cmd: requestAttachment, whenOnline, openImage, filePreview,
    ...(typeof viewHostId === 'function' ? { mediaHost: () => hostOrOwnOrNull(viewHostId()) } : {}) };
}
