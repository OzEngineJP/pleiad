import { modelSwitchNode } from '../../model-switch.mjs';
import { modelDisplayName } from '../../composer-labels.mjs';
import { hhmm } from '../../client-format.mjs';

export function createModelSwitchPresentation(dependencies) {
  const {
    chooseModel, paintHeaderUsage, retryWithModel, state,
  } = dependencies;
  /** 入力欄のモデルの一覧から、切り替え先のモデル（id）に当たる鍵を探す（無ければ ''。「次のターンから使う」を出さない） */
  let switched = state.switched;
  Object.defineProperty(state, "switched", { get: () => switched, set: value => { switched = value; }, enumerable: true });

  function modelKeyFor(id) {
    const models = state.models ?? {};
    if (!id) return '';
    if (id in models) return id;
    return Object.keys(models).find((k) => models[k]?.resolvedModel === id) ?? '';
  }

  /** この会話で何回目の切り替えか（履歴に並んだ切り替えの行と、ライブで受けた分を数える） */
  function switchCount(m) {
    if (m.nth) return m.nth;
    let n = 0;
    for (const x of state.messages) { if (x?.kind === 'modelSwitch' && x.phase === 'switched') n++; if (x === m) return n; }
    return state.switchTotal ?? n;
  }

  /** 切り替えの行。履歴（systemHistoryNode）とライブ（conversation-view の modelSwitch）で同じ形 */
  function switchRow(m) {
    const names = state.models ?? {};
    const key = m.phase === 'switched' ? modelKeyFor(m.to) : '';
    let before = null;
    return modelSwitchNode({ ...m, count: m.phase === 'switched' ? switchCount(m) : 0 }, {
      name: (id) => (id ? modelDisplayName(names, id) : ''),
      at: m.at ? hhmm(m.at) : '',
      onUse: key ? (on) => {
        if (on) { before = state.model; chooseModel(key); } else chooseModel(before ?? '');
      } : null,
      onRetry: () => retryWithModel(),
    });
  }

  /** 切り替えの出来事で、札と使用量の行き先を合わせる（ターンが終わるまで持ち、切り替えなしで通って終わると消す） */
  function trackSwitch(ev) {
    if (ev.type === 'modelSwitch') {
      if (ev.phase !== 'switched' || !ev.to) return;
      // ライブの行の「何回目」: 履歴を開いた時点の数（restoreSwitched）に、このターンで受けた分を足す。同じ出来事の描き直しでは数え直さない
      if (ev.nth === undefined) ev.nth = state.switchTotal = (state.switchTotal ?? 0) + 1;
      // 選んだモデルが答えているなら、替わった印も使用量の行き先の切り替えも出さない（行は出す）
      switched = answeredByChosen(ev.to) ? null : { sessionId: ev.sessionId ?? state.current, model: ev.to, from: ev.from, turnLive: true };
      dependencies.controls.paint(); paintHeaderUsage();
    } else if (ev.type === 'turnResult' && !ev.compact && switched) {
      if (switched.turnLive) switched.turnLive = false;
      else if (ev.outcome === 'ok') { switched = null; dependencies.controls.paint(); paintHeaderUsage(); }
    }
  }

  /** 履歴を開いたとき: 最後の人の発言より後ろに切り替えの行があれば、札と使用量をそのモデルにする */
  function restoreSwitched(id, messages) {
    const rows = messages ?? [];
    state.switchTotal = rows.filter((m) => m?.kind === 'modelSwitch' && m.phase === 'switched').length;
    switched = null;
    for (let i = rows.length - 1; i >= 0; i--) {
      const m = rows[i];
      if (m.role === 'user' && !m.kind) break;
      if (m.kind === 'modelSwitch' && m.phase === 'switched' && m.to) { if (!answeredByChosen(m.to)) switched = { sessionId: id, model: m.to, from: m.from, turnLive: false }; break; }
    }
  }

  /** 答えたモデル（id）が、入力欄で選んでいるモデルと同じか（同じなら「替わった」印は要らない） */
  const answeredByChosen = (id) => Boolean(id) && Boolean(state.model) && (id === state.model || modelKeyFor(id) === state.model);

  return {
    switchRow, trackSwitch, restoreSwitched, answeredByChosen,
  };
}
