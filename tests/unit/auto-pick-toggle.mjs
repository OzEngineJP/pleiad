// 「エージェントとモデルを自動で選ぶ」のスイッチ（web/composer/main-controls.mjs の toggleAutoPick）。
//   - 先に見え方を書き換えて描く。予約の保存に失敗したら、書き換える前の値へ戻して描き直す
//   - 失敗を待つ間に別の通知が値を置き換えていたら、その値を残す
//   - 新しい会話の欄（session なし）でも例外にならない
import { toggleAutoPick } from '../../web/composer/main-controls.mjs';

export const name = 'auto-pick-toggle';
export const title = '自動選択のスイッチ（保存に失敗したら元に戻す・新しい通知は残す・下書きでも落ちない）';

export default async function (t) {
  {
    const session = { id: 's1', autoPick: { on: false, manual: { model: 'opus' } } };
    const seen = [];
    await toggleAutoPick({ session, value: true, paint: () => seen.push(session.autoPick?.on), choose: () => Promise.reject(new Error('offline')) });
    t.ok('保存に失敗したらスイッチは元（OFF）に戻り、手動値も残る', session.autoPick.on === false && session.autoPick.manual?.model === 'opus');
    t.ok('先に ON で描き、失敗で OFF で描き直す', seen.join() === 'true,false');
  }
  {
    const session = { id: 's2', autoPick: { on: true } };
    await toggleAutoPick({ session, value: false, paint: () => {}, choose: () => Promise.reject(new Error('offline')) });
    t.ok('ON から切り替えて失敗しても ON に戻る', session.autoPick.on === true);
  }
  {
    const session = { id: 's3' };
    await toggleAutoPick({ session, value: true, paint: () => {}, choose: () => Promise.reject(new Error('offline')) });
    t.ok('もともと値が無い会話は、失敗で値なしに戻る', session.autoPick === undefined);
  }
  {
    const session = { id: 's4', autoPick: { on: false } };
    let reject;
    const done = toggleAutoPick({ session, value: true, paint: () => {}, choose: () => new Promise((_, r) => { reject = r; }) });
    session.autoPick = { on: true, manual: { model: 'sonnet' } };   // 保存を待つ間に、別の通知が新しい値を置いた
    reject(new Error('offline'));
    await done;
    t.ok('待つ間に新しい値が来ていたら、失敗でも戻さない', session.autoPick.on === true && session.autoPick.manual?.model === 'sonnet');
  }
  {
    const session = { id: 's5', autoPick: { on: false } };
    await toggleAutoPick({ session, value: true, paint: () => {}, choose: () => Promise.resolve() });
    t.ok('保存できたら ON のまま', session.autoPick.on === true);
  }
  {
    const choices = [];
    await toggleAutoPick({ session: undefined, value: true, paint: () => {}, choose: (patch) => { choices.push(patch); } });
    t.ok('新しい会話の欄（保存の応答なし）でも例外にならず、下書きへ渡す', choices.length === 1 && choices[0].autoPick === true);
  }
}
