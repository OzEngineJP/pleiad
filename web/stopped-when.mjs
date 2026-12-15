// 組織のクラウドのホストが止まっている間、画面から呼ぶ操作（op）をどう扱うかの言葉と読み方。
// 持ち主は各 op の定義（core/ops の defineOp の whenStopped）で、この言葉は defineOp の起動時の検査（core/ops/registry.mjs）と、
// web/ の振り分け（web/stopped-treatment.mjs）が同じものを使う。
//
// 扱い（treatment）は次の 5 つのうち 1 つ。
//   read         止まっていても、止まったクラウドの stopped-read から読む（読み方は web/stopped-cloud-read.mjs の stoppedOps）
//   wake         起こしてから届ける（人が押した書き込み・人が開いた画面の読み取り）
//   unavailable  使えない。起動すると使える（人が開く画面・止める／取り消す操作。止まっていれば止める相手がいない）
//   background   使えない。起動すると反映される（画面が裏で回す読み取り・更新。起こすと、開いているだけで止まったクラウドが起きてしまう）
//   cloudWake    使えない。bot のページの、停止中の案内を出す
//
// whenStopped の書き方（defineOp の必須の欄。画面から呼べる op だけが持つ）
//   'wake'                                          どの呼び方でも同じ扱い
//   { human, background, backgroundWhen }           同じ op を、裏で回す形と人が押す形で呼び分けるもの。backgroundWhen に当たる呼び方だけ background の扱い
//     backgroundWhen: { option: 'background' }      transport の options（op の入力には出ない）に background: true がある
//     backgroundWhen: { absent: 'uid' }             引数 uid が無い（uid なし = 開いたときの候補の一覧）
//     backgroundWhen: { is: ['repair', true] }      引数 repair が true（届かなかったホストへの旧名の修復）
// 扱いを決める道は、この 1 つの欄だけ。op の名前の表を web/ に持たない。

export const STOPPED_TREATMENTS = ['read', 'wake', 'unavailable', 'background', 'cloudWake'];

// 止まっている間は使えない扱いが、画面に出す文言の鍵（web/locales の ui.json）
export const STOPPED_MESSAGE_KEYS = {
  unavailable: 'stopped.unavailable',
  background: 'stopped.background',
  cloudWake: 'composer.place.cloudWake',
};
// 文言の鍵は組み立てずに、上の表に書いたものだけを使う（lint-i18n が使用済みとみなす）
// i18n-dynamic: stopped.

const isTreatment = (value) => STOPPED_TREATMENTS.includes(value);

function whenOf(value) {
  const rule = value?.backgroundWhen;
  if (rule && typeof rule === 'object') {
    const keys = Object.keys(rule);
    if (keys.length === 1 && keys[0] === 'option' && rule.option === 'background') return { kind: 'option' };
    if (keys.length === 1 && keys[0] === 'absent' && typeof rule.absent === 'string' && rule.absent) return { kind: 'absent', arg: rule.absent };
    if (keys.length === 1 && keys[0] === 'is' && Array.isArray(rule.is) && rule.is.length === 2 && typeof rule.is[0] === 'string') {
      return { kind: 'is', arg: rule.is[0], equals: rule.is[1] };
    }
  }
  return null;
}

/**
 * whenStopped の欄の検査。問題があればその説明を、無ければ null を返す。
 * argNames は op の入力の引数名（absent・is が指す引数がそこにあることを確かめる。省けば確かめない）
 */
export function whenStoppedProblem(value, argNames) {
  if (isTreatment(value)) return null;
  if (!value || typeof value !== 'object') return `must be one of ${STOPPED_TREATMENTS.join(' / ')} or { human, background, backgroundWhen }`;
  if (!isTreatment(value.human) || !isTreatment(value.background)) return 'human and background must each be one of ' + STOPPED_TREATMENTS.join(' / ');
  if (value.human === value.background) return 'human and background must differ (otherwise write the one treatment)';
  const when = whenOf(value);
  if (!when) return 'backgroundWhen must be { option: "background" } | { absent: <arg> } | { is: [<arg>, <value>] }';
  if (when.arg && argNames && !argNames.includes(when.arg)) return `backgroundWhen names ${when.arg}, which is not an input of the op`;
  return null;
}

/** 呼び方（引数 args と transport の options）に当たる扱いを 1 つ決める。value は whenStopped の欄 */
export function treatmentOf(value, args, options) {
  if (typeof value === 'string') return value;
  const when = whenOf(value);
  const background = when.kind === 'option' ? options?.background === true
    : when.kind === 'absent' ? !args?.[when.arg]
      : args?.[when.arg] === when.equals;
  return background ? value.background : value.human;
}

/** 欄の中に出てくる扱いの全部（試験・点検用） */
export function treatmentsIn(value) {
  return typeof value === 'string' ? [value] : [value.human, value.background];
}
