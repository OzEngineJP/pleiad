// アプリの殻が画面へ渡す一覧の行の橋（pleiadRemote.rows）を、注入した JS を動かして確かめる（Android・iOS で同じ形）。
// 殻が受ける通知は { type: 'rows.*', … }、画面へ返すのは ask の返事と { type: 'rows-event', id, event, status? }。

/**
 * @param {object} t 試験の口
 * @param {string} label Android | iOS
 * @param {object} api window.pleiadRemote
 * @param {object[]} sent 画面が殻へ送った通知
 * @param {(id: number, result: unknown) => void} reply ask への殻の返事
 * @param {(message: object) => void} push 殻からの知らせ
 */
export async function checkShellRows(t, label, api, sent, reply, push) {
  const rows = api.rows;
  const last = () => sent.at(-1);
  t.ok(`${label}: rows は stores・post・events を持つ凍結した口で、資格を受け取る引数は無い`,
    Object.isFrozen(rows) && Object.keys(rows).join() === 'stores,post,events');

  const stores = rows.stores('server:example');
  const asked = last();
  const storesOfWindow = [{ key: 'k1', items: true, via: 'own', selected: true }];
  reply(asked.id, { stores: storesOfWindow });
  t.ok(`${label}: stores は鍵・正本の対応・Plus かどうかを返す`, asked.type === 'rows.stores' && asked.target === 'server:example' && JSON.stringify(await stores) === JSON.stringify(storesOfWindow));

  const posted = rows.post('k1', '/v1/rows/list', '{"cursor":null}');
  const call = last();
  reply(call.id, { status: 200, body: '{}' });
  t.ok(`${label}: post は鍵・path・本文を渡し、状態と本文を受ける`, call.type === 'rows.post' && call.store === 'k1' && call.path === '/v1/rows/list'
    && call.body === '{"cursor":null}' && (await posted).status === 200);

  const write = rows.post('k1', '/v1/items/write', '{"items":[]}');
  const sentWrite = last();
  reply(sentWrite.id, { status: 413, body: '{"error":"TOO_LARGE"}' });
  t.ok(label + ': 正本の書き込みも同じ口で送り、断りの状態が届く', sentWrite.type === 'rows.post'
    && sentWrite.path === '/v1/items/write' && sentWrite.body === '{"items":[]}' && (await write).status === 413);

  const got = [];
  const first = rows.events('k1', '/v1/rows/events', message => got.push(message.event));
  const opened = last();
  const other = rows.events('k1', '/v1/rows/events', () => got.push('other'));
  t.ok(`${label}: events は線ごとに別の id で開く`, opened.type === 'rows.events' && opened.store === 'k1' && opened.path === '/v1/rows/events' && last().id !== opened.id);
  push({ type: 'rows-event', id: opened.id, event: 'open', status: 200 });
  push({ type: 'rows-event', id: opened.id, event: 'alive' });
  push({ type: 'rows-event', id: opened.id, event: 'data' });
  push({ type: 'rows-event', id: opened.id, event: 'end' });
  push({ type: 'rows-event', id: opened.id, event: 'data' });
  t.ok(`${label}: 知らせは開いた線だけに届き、終わった後は届かない`, got.join() === 'open,alive,data,end', got.join());

  const before = sent.length;
  other.close();
  other.close();
  push({ type: 'rows-event', id: sent.at(-1).id, event: 'data' });
  t.ok(`${label}: close は 1 回だけ殻へ知らせ、その後の知らせは捨てる`, sent.length === before + 1 && last().type === 'rows.events.close' && !got.includes('other'));
  first.close();
}
