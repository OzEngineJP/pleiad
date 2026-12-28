// 実行中の状況の集計を重ねない仕組み（core/latest-run.mjs）を確かめる。

export const name = 'latest-run';
export const title = '集計を重ねず、最後の 1 回だけを渡す';

export default async function (t) {
  const { latestRun } = await import('../../core/latest-run.mjs');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const setup = () => {
    const s = { state: 0, started: 0, active: 0, most: 0, waiting: [], sent: [], at: 1000 };
    s.run = latestRun({
      staleMs: 60, now: () => s.at,
      collect: async () => {
        const seen = s.state;
        s.started++;
        s.most = Math.max(s.most, ++s.active);
        try { await new Promise((resolve, reject) => s.waiting.push({ resolve, reject })); } finally { s.active--; }
        return seen;
      },
      deliver: (value, { poll }) => s.sent.push([value, poll]),
    });
    s.finish = async () => { s.waiting.shift().resolve(); await tick(); };
    return s;
  };

  const slow = setup();
  slow.run({ poll: true });
  for (let i = 0; i < 20; i++) slow.run({ poll: true });
  await tick();
  t.ok('遅い集計の間に来た定期便は、集計を増やさない', slow.started === 1);
  await slow.finish();
  t.ok('定期便だけなら取り直さずに 1 回渡す', slow.started === 1 && JSON.stringify(slow.sent) === '[[0,true]]');

  const changed = setup();
  changed.run({ poll: true });
  await tick();
  for (let i = 1; i <= 5; i++) { changed.state = i; changed.run(); }
  await tick();
  t.ok('集計の間に何回変わっても、同時に集めるのは 1 回', changed.started === 1 && changed.most === 1);
  await changed.finish();
  t.ok('変わる前に集めたものは渡さない', changed.started === 2 && changed.sent.length === 0);
  await changed.finish();
  t.ok('取り直した最後の状態を、出来事の回として 1 回だけ渡す', changed.most === 1 && JSON.stringify(changed.sent) === '[[5,false]]');

  const stuck = setup();
  stuck.run();
  await tick();
  const never = stuck.waiting.shift();
  stuck.at += 60;
  stuck.state = 1;
  stuck.run({ poll: true });
  await tick();
  t.ok('返ってこない回は、上限を過ぎたら待たずに新しく集める', stuck.started === 2);
  never.resolve();
  await tick();
  t.ok('上限を過ぎた回が後から返っても、その結果は渡さない', stuck.sent.length === 0);
  stuck.run({ poll: true });
  await tick();
  t.ok('古い回が返っても、新しい回と重ねて始めない', stuck.started === 2);
  await stuck.finish();
  t.ok('新しい回の結果を渡す', JSON.stringify(stuck.sent) === '[[1,true]]');

  const failing = setup();
  const failed = failing.run().catch(error => error.message);
  await tick();
  failing.waiting.shift().reject(new Error('unreadable'));
  t.ok('集計が失敗しても、次の回を始められる', await failed === 'unreadable' && (failing.run(), await tick(), failing.started === 2));
  await failing.finish();
  t.ok('失敗の後の回を渡す', JSON.stringify(failing.sent) === '[[0,false]]');
}
