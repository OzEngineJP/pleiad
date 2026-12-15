import { orderCases, serverKey } from '../lib/e2e-order.mjs';
import * as acceptance from '../e2e/acceptance.mjs';
import * as ux from '../e2e/ux.mjs';
import * as disconnect from '../e2e/disconnect.mjs';

export const name = 'e2e-order';
export const title = '実モデル試験のサーバー再利用と会話の準備順';

export default function (t) {
  const pair = orderCases([acceptance, ux]);
  t.ok('2 件だけ選んでも会話を作ってから履歴を読む', pair[0] === ux && pair[1] === acceptance);
  const cases = [acceptance, { name: 'a', serverEnv: ux.serverEnv }, disconnect, { name: 'b' }, ux];
  const ordered = orderCases(cases);
  t.ok('全件を一度ずつ実行する', ordered.length === cases.length && cases.every(mod => ordered.includes(mod)));
  const keys = ordered.map(serverKey);
  t.ok('設定ごとに起動は 1 回', keys.filter((key, i) => key !== keys[i - 1]).length === new Set(keys).size);
  t.ok('通常の試験の後に受け入れ、最後に切断', ordered.at(-2) === acceptance && ordered.at(-1) === disconnect);
}
