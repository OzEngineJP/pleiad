// スレッドの投稿に付ける、質問・話題の印（bot-memory-todo-pulse の 05）。
// モデルで推測しない。bot が本文へ付ける決まった印だけを読む。どちらも投稿の本文に残るので、
// bot の会話が置き換わっても（superseded）スレッドの投稿から畳み直せる。
//
//   質問  <!-- pleiad-question {"label":"短い題"} -->  （label を省いた単純な文字列でもよい）
//   話題  Markdown の見出し（## 話題名）のある bot の投稿

const QUESTION_MARK = /<!--\s*pleiad-question\s+([\s\S]*?)\s*-->/g;
const HEADING = /^#{2,3}[ \t]+(.+?)[ \t]*#*$/m;

const compactMarkText = (text, max = 120) => {
  const chars = [...String(text ?? '').replace(/\s+/g, ' ').trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
};

/** 質問の印。{label} の JSON か平文。不正なものは無いものとして扱う */
export function questionMark(text) {
  const m = new RegExp(QUESTION_MARK.source).exec(String(text ?? ''));
  if (!m) return null;
  const raw = String(m[1] ?? '').trim();
  if (!raw) return null;
  if (raw.startsWith('{')) {
    try {
      const data = JSON.parse(raw);
      const label = typeof data?.label === 'string' ? compactMarkText(data.label) : '';
      return label ? { label } : null;
    } catch { return null; }
  }
  const label = compactMarkText(raw.replace(/^['"]|['"]$/g, ''), 120);
  return label ? { label } : null;
}

/** 画面や引用に出す本文から質問の印を外す（印はデータで、読む文ではない） */
export function stripQuestionMarks(text) {
  return String(text ?? '').replace(QUESTION_MARK, '');
}

/** bot の投稿の話題名（Markdown の見出し。複数あれば最初） */
export function topicMark(text) {
  const m = HEADING.exec(stripQuestionMarks(text));
  const label = compactMarkText(m?.[1] ?? '', 80);
  return label ? { label } : null;
}

const isBotAuthor = (post) => post?.author?.kind === 'bot';
const isQuestionPost = (post) => post?.threadId && !post.deletedAt && isBotAuthor(post) && questionMark(post.text);

/**
 * 投稿（古い順）から質問の状態を畳む。
 * 返信先の投稿 ID が付いた人の返事で質問を閉じる。
 */
export function foldQuestions(posts) {
  const open = [];
  const all = [];
  for (const post of posts ?? []) {
    if (isQuestionPost(post)) {
      const q = { id: post.id, label: questionMark(post.text).label, at: post.at, botId: post.author.botId };
      all.push(q);
      open.push(q);
      continue;
    }
    if (post?.author?.kind !== 'human' || post.deletedAt) continue;
    if (post.answerTo) {
      const hit = open.find((q) => q.id === post.answerTo);
      if (hit) { hit.answerId = post.id; open.splice(open.indexOf(hit), 1); }
    }
  }
  return { all, open };
}

/** 話題の一覧（古い順。同じ題は新しいものだけ） */
export function foldTopics(posts) {
  const out = [];
  for (const post of posts ?? []) {
    if (!post?.threadId || post.deletedAt || !isBotAuthor(post)) continue;
    const topic = topicMark(post.text);
    if (!topic) continue;
    const at = out.findIndex((x) => x.label === topic.label);
    if (at >= 0) out.splice(at, 1);
    out.push({ id: post.id, label: topic.label, at: post.at });
  }
  return out;
}

/** channels.read が返す形（投稿そのものは載せず、画面は id から辿る） */
export function threadMarksView(posts) {
  const qs = foldQuestions(posts);
  return {
    questions: qs.all,
    openQuestions: qs.open,
    topics: foldTopics(posts),
  };
}
