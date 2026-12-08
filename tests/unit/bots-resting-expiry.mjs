// 休みが明けたことは、誰が先に気付いても onChange で知らされる（Issue #529）。
// 休みで待っている知らせ（ジョブの終わり・完了通知・送信待ち）は、onChange（休みの変化）を合図に配り直す。
// until・entries が時刻の過ぎた休みを黙って捨てると、後から鳴るタイマーは何も知らせず、休みは明けているのに何も届かない。
// 時計を差し替えて、「タイマーより先に読まれた」「タイマーが時計より早く鳴った」を決まった順に作る。
import { createResting } from '../../core/bots/resting.mjs';

export const name = 'bots-resting-expiry';
export const title = '休みが明けたときの知らせ: 先に読まれても、タイマーが早く鳴っても、onChange が 1 回届く（Issue #529）';

const bot = { id: 'b_1' };
const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

export default async function (t) {
  // 1. タイマーが鳴る前に until が読まれた（休みは時計の上で明けている）
  {
    let now = 1_000_000;
    const changes = [];
    const r = createResting({ now: () => now, onChange: (id) => changes.push(id) });
    r.setUntil(bot, now + 50);
    changes.length = 0;
    now += 60;
    t.ok('先に until を読むと、休みは明けている', r.until(bot) === null);
    await settle();
    t.ok('先に読まれても、休みが明けたことが onChange で 1 回知らされる', changes.length === 1 && changes[0] === 'b_1', JSON.stringify(changes));
    r.stop();
  }

  // 2. entries（起動のときの見直し）が先に捨てた
  {
    let now = 2_000_000;
    const changes = [];
    const r = createResting({ now: () => now, onChange: (id) => changes.push(id) });
    r.setUntil(bot, now + 50);
    changes.length = 0;
    now += 60;
    t.ok('先に entries を読むと、明けた休みは含まれない', r.entries().length === 0);
    await settle();
    t.ok('entries が先に捨てても、onChange が 1 回知らされる', changes.length === 1, JSON.stringify(changes));
    r.stop();
  }

  // 3. タイマーが時計より早く鳴った（時計はまだ解除の時刻の手前）
  {
    let now = 3_000_000;
    const changes = [];
    const r = createResting({ now: () => now, onChange: (id) => changes.push(id) });
    r.setUntil(bot, now + 100);
    changes.length = 0;
    await settle(130);   // タイマーは鳴ったが、時計（now）はまだ動いていない
    t.ok('時計がまだなら、タイマーが鳴っても休みは解けない', r.until(bot) === 3_000_100 && changes.length === 0, JSON.stringify(changes));
    now += 100;          // 時計が解除の時刻に届く。掛け直されたタイマーが拾う
    await settle(250);
    t.ok('早く鳴ったタイマーは掛け直され、時計が届いたら onChange が 1 回知らされる', changes.length === 1 && r.until(bot) === null, JSON.stringify(changes));
    r.stop();
  }

  // 4. 何も読まれなければ、タイマーが知らせる（従来どおり）。onChange は 1 回だけ
  {
    let now = 4_000_000;
    const changes = [];
    const r = createResting({ now: () => now, onChange: (id) => changes.push(id) });
    r.setUntil(bot, now + 30);
    changes.length = 0;
    now += 40;
    await settle(150);
    t.ok('タイマーが先なら、そのまま onChange が 1 回知らされる', changes.length === 1, JSON.stringify(changes));
    r.stop();
  }
}
