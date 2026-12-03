// Git パネルのプルリクエスト一覧の読み出しと表示用の情報（docs/specs/web.md）。
import { t } from './i18n.mjs';

export const PR_SHOWN = 3;
const ORDER = ['open', 'draft', 'merged', 'closed'];
const CHECKS = ['pass', 'fail', 'pending'];
export const prRepository = request => request.repo ||
  (/^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/\d+/.exec(String(request.url ?? ''))?.[1] ?? '');

/** 状態の順に並べる（同じ状態の中は渡された順。状態がまだ無いものは、読めた順の最後） */
export function sortPrs(prs) {
  const rank = (p) => { const i = ORDER.indexOf(p.state); return i < 0 ? ORDER.length : i; };
  return (prs ?? []).map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map(({ p }) => p);
}

// i18n-dynamic: git.prs.state
export const stateWord = (s) => (ORDER.includes(s) ? t(`git.prs.state.${s}`) : '');
// i18n-dynamic: git.prs.check
export const checkWord = (c) => (CHECKS.includes(c) ? t(`git.prs.check.${c}`) : '');

/** 行のリンクの名前（読み上げ・ツールチップ）。状態・チェック・子の会話で作成を含める */
export function prLabel(p) {
  const sep = t('git.prs.sep');
  const parts = [p.title || prRepository(p), stateWord(p.state), checkWord(p.checks), p.child ? t('git.prs.child') : ''].filter(Boolean);
  return [t('git.prTitle', { number: p.number }), ...parts].join(sep);
}

export function createPrsRow({ ask, onChange }) {
  const element = document.createElement('div');
  element.className = 'gp-prs-slot';
  const empty = revision => ({ prs: [], reason: null, loading: false, revision });
  let model = empty(0);
  let ticket = 0;
  const paint = () => onChange(model);
  /** 読み直すとき、前に読めていた状態は新しいものが届くまで残す（骨組みに戻して点滅させない） */
  const keepKnown = (next) => next.map((p) => { const old = model.prs.find((o) => o.url === p.url); return old ? { ...old, ...p } : p; });
  return {
    element,
    model: () => model,
    /** 会話が替わった・閉じた */
    reset() { ticket++; model = empty(model.revision + 1); paint(); },
    /** seed: タイムラインにある PR（{ number, url }）。番号をすぐ出すために使う */
    async load(id, seed = []) {
      const mine = ++ticket;
      model = { ...model, loading: true, prs: model.prs.length ? model.prs : seed.map((p) => ({ number: p.number, url: p.url })) };
      paint();
      let first = null;
      try { first = await ask('gitPrs', { sessionId: id, states: false }); } catch { /* 番号だけで続ける */ }
      if (mine !== ticket) return;
      if (first?.prs) { model = { ...model, prs: keepKnown(first.prs) }; paint(); }
      let full = null;
      try { full = await ask('gitPrs', { sessionId: id }); } catch { /* 状態は読めなかった */ }
      if (mine !== ticket) return;
      model = { ...model, prs: full?.prs ? keepKnown(full.prs) : model.prs, reason: full?.reason ?? null, loading: false };
      paint();
    },
  };
}
