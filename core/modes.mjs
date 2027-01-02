// 承認モードを「2つの軸」で表す。
//
// バックエンドごとのモード名（claude の acceptEdits、codex の yolo …）は
// 互いに比較できないので、総当たりの対応表を書くと**エージェントが増えるたびに表が増える**。
// そこで各バックエンドは自分のモードに軸の値だけを宣言し、強さの比較と委任の規則はここに集める。
// エージェントを足すときに触るのは core/backends/<id>.mjs の MODES だけになる。
//
//   範囲 (scope)     どこまで触れるか。none < readonly < workspace < full
//   自律 (autonomy)  人にどれだけ聞くか。ask < judge < never
//   強制 (enforced)  その範囲を sandbox 等で機械的に強制できるか（できないなら「約束」にすぎない）
//
// すべて純関数。server / store には依存させない（テストから表で叩けるようにするため）。

export const SCOPES = ['none', 'readonly', 'workspace', 'full'];
export const AUTONOMIES = ['ask', 'judge', 'never'];

// 宣言が無い（古い形の）モードの既定。**弱い側に倒す**。
// 知らないものを強いと見なすと、宣言を書き忘れたモードが黙って権限を広げてしまう。
const FALLBACK = { scope: 'workspace', autonomy: 'ask' };

export const scopeRank = (scope) => SCOPES.indexOf(scope);
export const autonomyRank = (autonomy) => AUTONOMIES.indexOf(autonomy);

/** modes() の 1 エントリから軸の位置を取り出す。未宣言・不明な値は既定へ落とす。 */
export function modePosition(entry) {
  return {
    scope: SCOPES.includes(entry?.scope) ? entry.scope : FALLBACK.scope,
    autonomy: AUTONOMIES.includes(entry?.autonomy) ? entry.autonomy : FALLBACK.autonomy,
    enforced: entry?.enforced === true,
  };
}

// 保存されたモード名を今のモードに直す（knownMode。一覧から外したモードは、近いモードの aliases に載せておけばそちらへ寄る。
// Pleiad Agent の auto・acceptEdits → default、readonly → plan）と、何も選んでいない会話が始まるモード（startingMode。
// isDefault の印 → Bypass（範囲が全部で自律が never）→ default → 先頭）。画面と同じ規則なので web/mode-defaults.mjs の 1 つを使う。
// 前の版の規則（Bypass を挟まない）で始まっていた今までの利用者には、移行がそのモードを書き残す（core/prefs-migrations.mjs）。
// 始まりのモードは強いもの（クラウドの Pleiad Agent の bypass）でありうるので、知らない値の受け皿（server の firstMode）とは分ける。
import { knownModeOf, defaultModeOf } from '../web/mode-defaults.mjs';
export { knownModeOf as knownMode, defaultModeOf as startingMode };

/**
 * 強さの比較。範囲を先に見て、同じなら自律で比べる。
 *
 * どちらが強いとも言えない組み合わせ（作業ディレクトリ・毎回聞く と
 * 読むだけ・迷ったら聞く）では、**範囲を保ったまま自律だけ下げる**。
 * 自律を優先すると子が読むだけになり、書き込みを含む依頼がそもそも果たせない。
 * 承認待ちで止まるのは人間が気づいて解ける（子の会話で承認する）が、範囲が足りないのは解けない。
 */
const compare = (a, b) => (scopeRank(a.scope) - scopeRank(b.scope)) || (autonomyRank(a.autonomy) - autonomyRank(b.autonomy));

/**
 * この位置の親から子タスクを始めてよいか。
 * 範囲が none / readonly の親は、自分では触れないものを子に触らせることになるので断る
 * （異なるエンジンの子による権限の拡大を防ぐ）。
 */
export function canDelegate(entry) {
  return scopeRank(modePosition(entry).scope) > scopeRank('readonly');
}

/**
 * 委任先の承認モードを決める。「親の強さまでは継ぐ、それを超えない」。
 *
 * @param parentMode  親のモード id
 * @param parentModes 親のバックエンドの modes()
 * @param childModes  委任先のバックエンドの modes()
 * @returns { mode, escalation, reason } escalation が true なら、委任した瞬間に1回だけ親の会話で聞く
 */
/**
 * 隠れた会話（心拍の安いモデル・夜の記憶の整理）に使う、いちばん狭いモード。範囲が readonly 以下（none を含む）のうち、
 * 範囲 → 自律の順でいちばん弱いもの。無ければ null（その会話は作らない）。
 * Claude は読むだけのモードを持たず plan（none）がいちばん狭い。Codex は readonly。Antigravity は plan（readonly）。
 */
export function narrowestMode(modes) {
  const limit = scopeRank('readonly');
  const within = Object.entries(modes ?? {}).map(([id, entry]) => [id, modePosition(entry)]).filter(([, p]) => scopeRank(p.scope) <= limit);
  return within.sort(([, a], [, b]) => compare(a, b))[0]?.[0] ?? null;
}

/**
 * 会話が別のエージェントへ替わるとき（自動選択の切り替えなど）に、新しい語彙で選ぶモード。前のモードの強さ（範囲・自律）を超えない
 * いちばん強いもの（resolveDelegatedMode と同じ比べ方）。前のモードが語彙に無ければ、弱い既定（作業場所・毎回聞く）の位置で比べるので弱い側に落ちる。
 * 前のモードが無い（何も選んでいない）ときは null（呼び出し側が始まりのモードを使う）。
 */
/** 控えめなモード: 作業場所に書けて毎回聞くもの（Claude の default・Codex の ask）。無ければ先頭（Antigravity は作業場所に限るモードが無いので先頭の default） */
export function cautiousMode(modes) {
  const entries = Object.entries(modes ?? {});
  const weak = entries.find(([, m]) => { const p = modePosition(m); return p.scope === 'workspace' && p.autonomy === 'ask'; });
  return (weak ?? entries[0])?.[0] ?? 'default';
}

/** 新しい bot の既定のモード: 会話の始まりと同じ Bypass（範囲が全部で、人に聞かない）。無ければ控えめなもの */
export function defaultMode(modes) {
  return defaultModeOf(modes) || cautiousMode(modes);
}

/**
 * bot に保存したモードを今のエージェントのモードへ直す（bot のモードを読む経路はすべてこれを通す）。保存が無い（''）なら既定（Bypass）、
 * 保存があるのに今のモードに無いもの（外したモード・別のエージェントの語彙）は黙って緩めず控えめなものへ寄せる。人が選んだ値は、いつもそのまま残る
 */
export function modeFor(modes, stored) {
  return knownModeOf(modes, stored) ?? (stored ? cautiousMode(modes) : defaultMode(modes));
}

export function carryMode({ fromModes, fromMode, toModes }) {
  if (typeof fromMode !== 'string' || !fromMode) return null;
  const known = knownModeOf(fromModes, fromMode) ?? fromMode;
  return resolveDelegatedMode({ parentMode: known, parentModes: fromModes, childModes: toModes }).mode;
}

/**
 * bot・ルーティンの保存したモードを、別のエージェントの語彙へ写す。carryMode と同じく元の強さを超えない
 * いちばん強いものを選ぶが、書けるモードから読むだけ・計画のみへ落ちるときだけ控えめなモード（cautiousMode）にする。
 * 作業場所に限るモードを持たないエージェントで bot が動かなくなるのを避けるため。元が読むだけ・計画のみなら
 * この寄せ方は使わない（書けるモードへ広げない）。同じ名前が同じ強さなら、並び順の違う同格のモードよりそれを残す。
 *
 * @returns {{ mode: string|null, fromMode: string|null, fromEntry: object|undefined, entry: object|undefined, cautious: boolean }}
 *   mode は写した先の id、entry はその modes() のエントリ。cautious は控えめなモードへ寄せたか
 */
export function carryModeCautious({ fromModes, fromMode, toModes }) {
  if (typeof fromMode !== 'string' || !fromMode) return { mode: null, fromMode: null, fromEntry: undefined, entry: undefined, cautious: false };
  const known = knownModeOf(fromModes, fromMode) ?? fromMode;
  const fromEntry = (fromModes ?? {})[known];
  const carried = carryMode({ fromModes, fromMode: known, toModes });
  let mode = carried;
  const same = typeof mode === 'string' && toModes?.[known] && toModes?.[mode]
    && modePosition(toModes[known]).scope === modePosition(toModes[mode]).scope
    && modePosition(toModes[known]).autonomy === modePosition(toModes[mode]).autonomy;
  if (same) mode = known;
  let cautious = false;
  if (mode && canDelegate(fromEntry) && !canDelegate(toModes?.[mode])) {
    const careful = cautiousMode(toModes);
    cautious = true;
    mode = careful;
  }
  return { mode, fromMode: known, fromEntry, entry: toModes?.[mode], cautious };
}

export function resolveDelegatedMode({ parentMode, parentModes, childModes }) {
  const entries = Object.entries(childModes ?? {}).map(([id, entry]) => [id, modePosition(entry)]);
  if (!entries.length) return { mode: null, escalation: false, reason: 'no-modes' };

  const limit = modePosition((parentModes ?? {})[parentMode]);
  const within = entries.filter(([, p]) => scopeRank(p.scope) <= scopeRank(limit.scope) && autonomyRank(p.autonomy) <= autonomyRank(limit.autonomy));

  // 上限に収まるものが1つも無い。いちばん弱いものを選び、その1回だけ人に聞く
  // （コマンドごとに聞かれるのとは負担が違う）。
  if (!within.length) return { mode: [...entries].sort(([, a], [, b]) => compare(a, b))[0][0], escalation: true, reason: 'over-limit' };

  // 収まるものの中でいちばん強いものを継ぐ。同じ強さなら先に宣言されたほう
  // （＝そのエージェントが既定に近いものとして並べた側）。sort は安定なのでそれで決まる。
  const [mode, position] = [...within].sort(([, a], [, b]) => compare(b, a))[0];

  // 範囲を機械的に強制できないエンジンに「誰にも聞かずに動く」を渡すと、
  // 宣言した範囲を超えても誰も気づけない。親自身が無制限でない限りは聞く。
  if (position.autonomy === 'never' && !position.enforced && scopeRank(limit.scope) < scopeRank('full'))
    return { mode, escalation: true, reason: 'unenforced-never' };

  return { mode, escalation: false, reason: 'within-limit' };
}
