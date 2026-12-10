import { visualizeReferences } from './visualize-reference.mjs';
// 時刻は ISO の文字列と epoch ms の数値が混ざって来る（発言は正規化で ms、提示の記録は ISO）。
// Date.parse は数値を引くと NaN になり、sortAt が 0 に潰れて結び付きの無い提示が全部末尾へ流れる
const time = value => Number.isFinite(value) ? value : (Date.parse(value ?? "") || 0);
const normalize = value => {
  const p = String(value ?? "").trim().replace(/\\/g, "/");
  return /^[a-z]:\//i.test(p) ? p.toLowerCase() : p;
};

/**
 * 送信の本文に付ける添付の印（エージェントが読む）。会話の言語（一覧の行の agentLocale。決まっていなければ画面の言語）で選ぶ。
 * 読み戻し（送信済みの発言と添付の突き合わせ・再送の下書き）は、どちらの言語の印も受ける（会話の途中で印の言語は変わらないが、
 * 言語を持つ前の会話の記録は日本語の印）。機械が読み戻す印なので辞書ではなくここで固定する
 */
export const ATTACHMENT_MARKS = { ja: '[添付]', en: '[Attachment]' }; // i18n-ignore: エージェントに渡す添付の印（会話の言語で選ぶ。読み戻しの正規表現と対）
export const attachmentLine = (locale, path) => `${ATTACHMENT_MARKS[locale] ?? ATTACHMENT_MARKS.ja} ${path}`;
export const ATTACHMENT_LINE = /^\[(?:添付|Attachment)\]\s+(.+)$/;
/** 添付のパスを突き合わせる形にする（区切りと Windows のドライブの大小を吸収） */
export const normalizeAttachmentPath = normalize;

/** Match the attachment marker, not incidental mentions of a filename. */
export function attachmentMessageIndex(messages, present) {
  if (present.by !== "human" || !present.path) return -1;
  if (present.messageId) {
    const at = messages.findIndex(m => m.uuid === present.messageId);
    if (at >= 0) return at;
  }
  const target = normalize(present.path);
  const candidates = messages.flatMap((m, i) => m.role === "user" &&
    String(m.text ?? "").split(/\r?\n/).some(line => {
      const match = ATTACHMENT_LINE.exec(line.trim());
      return match && normalize(match[1]) === target;
    }) ? [i] : []);
  if (!candidates.length) return -1;
  const at = time(present.at);
  return at ? candidates.reduce((best, i) => Math.abs(time(messages[i].at) - at) <
    Math.abs(time(messages[best].at) - at) ? i : best) : candidates.at(-1);
}

/**
 * Preserve message order; human attachments belong immediately after their message.
 * 末尾の窓だけを持っているときは、base = messages[0] の通し番号、presentBase = presents[0] の通し番号。
 * mi・pi・anchorMi は常に通し番号（画面の行の印 m:<mi>・p:<pi> が、窓が伸びても変わらないように）。結び付く先が窓の手前にある提示は anchorMi = -1
 */
export function buildItems(messages, presents, base = 0, presentBase = 0) {
  let lastAt = 0;
  const items = messages.map((m, i) => {
    lastAt = Math.max(lastAt, time(m.at));
    return { at:m.at, sortAt:lastAt, kind:"msg", m, mi:base + i };
  });
  const absolute = (local) => local >= 0 ? base + local : -1;
  const attached = new Map();
  const untimed = [];
  const visualAnchors = new Map();
  messages.forEach((m, i) => {
    if (m.role !== 'assistant') return;
    for (const ref of visualizeReferences(m.text)) {
      if (!visualAnchors.has(ref.raw)) visualAnchors.set(ref.raw, []);
      visualAnchors.get(ref.raw).push(base + i);
    }
  });
  presents.forEach((p, i) => {
    const pi = presentBase + i;
    // 返答の下の変更の行（kind: 'git'）は、記録をやめた。古い会話に残った行は黙って出さない（通し番号 pi は詰めない）
    if (p?.kind === 'git') return;
    const anchorMi = p.kind === 'visualization' && p.reference
      ? (visualAnchors.get(p.reference)?.shift() ?? -1) : absolute(attachmentMessageIndex(messages, p));
    const item = { kind:"present", p, pi, anchorMi, at:p.at, sortAt:time(p.at) };
    if (anchorMi >= 0) {
      if (!attached.has(anchorMi)) attached.set(anchorMi, []);
      attached.get(anchorMi).push(item);
    } else if (p.at) items.push(item);
    else untimed.push(item);
  });
  return items.sort((a,b) => a.sortAt-b.sortAt)
    .flatMap(item => item.kind === "msg" ? [item, ...(attached.get(item.mi) ?? [])] : [item])
    .concat(untimed);
}

/** 発言の本文の下に出す提示の種類（worktree・設定の跡・Chrome の行などの「出来事の行」は含めない） */
const BODY_PRESENT_KINDS = new Set(["visualization", "image", "html", "text", "file"]);

/**
 * AI の発言 1 件に付いた提示（引用カードが本文の下に出す）。{ p: 提示, pi: 記録の通し番号 } の並び。
 * visualize は参照の行で結び付いた提示（buildItems と同じ結び付け）。ほかの AI の提示は、その発言から次の発言までの間に出たもの。
 * 人の発言・見つからない発言・出来事の行は空
 */
export function presentsOfMessage(messages, presents, messageId) {
  const at = messages.findIndex(m => m.uuid === messageId);
  if (at < 0 || messages[at].role !== "assistant") return [];
  const items = buildItems(messages, presents);
  const start = items.findIndex(it => it.kind === "msg" && it.mi === at);
  const out = [];
  for (let k = start + 1; k < items.length && items[k].kind !== "msg"; k++) {
    const { p, pi } = items[k];
    if (p.by === "human" || !BODY_PRESENT_KINDS.has(p.kind ?? "text")) continue;
    out.push({ p, pi });
  }
  return out;
}

/**
 * 発言に結び付いた human の present（発言の添字 → present の並び）。画面はこれを発言の本文の位置に取り込む（web/user-message.mjs）。
 * items は buildItems の結果
 */
export function inlineAttachments(items) {
  const byMessage = new Map();
  for (const it of items) {
    if (it.kind !== "present" || it.p.by !== "human" || it.anchorMi < 0) continue;
    byMessage.set(it.anchorMi, [...(byMessage.get(it.anchorMi) ?? []), it.p]);
  }
  return byMessage;
}

/**
 * present の item を、発言の後ろの別カードとして出すか。取り込み済みの発言（inlined = 本文に取り込んで描いた発言の添字）に
 * 結び付いた human の present は出さない（二重にしない）。結び付かなかった human の present・AI の present・可視化は出す
 */
export const showsAsCard = (item, inlined) => item.p.kind !== "git" && !(item.p.by === "human" && item.anchorMi >= 0 && inlined.has(item.anchorMi));
