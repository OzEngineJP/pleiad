// 入力欄の「/」の候補を、読めたものから順に受け取る側（web/ui/data/skill-stream.mjs）。
//
// 見張りたいのは 4 つ。
//  1. 続きの呼び出しに scan・after・gen を渡し、返った from・gen を次に引き継ぐ
//  2. SCAN_BUSY は最初の呼び出しだけ引き直す（続きでは引き直さず投げる）
//  3. 古い core が返す配列は、1 回で全部届いたものとして扱う
//  4. 受け取る側が要らなくなったら（current が false）、次の呼び出しも引き直しもしない
import { streamSkills } from '../../web/ui/data/skill-stream.mjs';

export const name = 'skill-stream';
export const title = '「/」の候補の受け取り（scan・after・gen・from の受け渡し、SCAN_BUSY の引き直し、画面が替わったら止まる）';

const names = (chunk) => chunk.skills.map((s) => s.name).join();
const collect = async (iter) => { const out = []; for await (const c of iter) out.push(c); return out; };

export default async function (t) {
  // ---- 受け渡し
  {
    const calls = [];
    const replies = [
      { scan: 's1', gen: 0, from: 0, skills: [{ name: 'a' }, { name: 'b' }], read: 2, total: 4, done: false },
      { scan: 's1', gen: 0, from: 2, skills: [{ name: 'c' }], read: 3, total: 4, done: false },
      { scan: 's1', gen: 1, from: 0, skills: [{ name: 'z' }, { name: 'a' }, { name: 'b' }, { name: 'c' }], read: 4, total: 4, done: false },
      { scan: 's1', gen: 1, from: 4, skills: [{ name: 'd' }], read: 4, total: 4, done: true },
    ];
    const request = async (op, args) => { calls.push({ op, args }); return replies[calls.length - 1]; };
    const chunks = await collect(streamSkills(request, { cwd: 'D:/work', backend: 'claude' }));
    t.ok('最初の呼び出しは progressive・cwd・backend だけ（scan も after も付けない）',
      calls[0].op === 'slashSkills' && calls[0].args.progressive === true && calls[0].args.cwd === 'D:/work' && calls[0].args.backend === 'claude'
      && !('scan' in calls[0].args) && !('after' in calls[0].args) && !('gen' in calls[0].args), JSON.stringify(calls[0]));
    t.ok('続きの呼び出しは scan と、持っている件数（after）と gen を渡す', calls[1].args.scan === 's1' && calls[1].args.after === 2 && calls[1].args.gen === 0, JSON.stringify(calls[1].args));
    t.ok('from を足し直した件数を次の after にする', calls[2].args.after === 3, JSON.stringify(calls[2].args));
    t.ok('from が 0 に戻ったら、全部を持った件数を after にし、新しい gen を渡す', calls[3].args.after === 4 && calls[3].args.gen === 1, JSON.stringify(calls[3].args));
    t.ok('届いたものを順に返す（from・skills・read・total・done）',
      chunks.length === 4 && chunks[0].from === 0 && names(chunks[1]) === 'c' && chunks[1].from === 2 && chunks[2].from === 0 && chunks[3].done === true && chunks[0].read === 2 && chunks[0].total === 4,
      JSON.stringify(chunks.map((c) => [c.from, names(c), c.done])));
    t.ok('done で止まる（もう呼ばない）', calls.length === 4);
  }

  // ---- 古い core: 配列をそのまま返す
  {
    const calls = [];
    const request = async (op, args) => { calls.push(args); return [{ name: 'x' }, { name: 'y' }]; };
    const chunks = await collect(streamSkills(request, { cwd: 'D:/work' }));
    t.ok('古い core の配列は 1 回で全部届いたものとして返す', chunks.length === 1 && chunks[0].from === 0 && names(chunks[0]) === 'x,y' && chunks[0].done === true && chunks[0].read === 2 && chunks[0].total === 2, JSON.stringify(chunks));
    t.ok('配列のときは続きを呼ばない', calls.length === 1);
  }

  // ---- SCAN_BUSY: 最初の呼び出しだけ引き直す
  {
    let n = 0;
    const request = async () => {
      n++;
      if (n <= 2) throw Object.assign(new Error('busy'), { code: 'SCAN_BUSY' });
      return { scan: 's', gen: 0, from: 0, skills: [{ name: 'ok' }], read: 1, total: 1, done: true };
    };
    const chunks = await collect(streamSkills(request, { cwd: 'D:/work', waitMs: 1 }));
    t.ok('最初の呼び出しの SCAN_BUSY は引き直して届ける', n === 3 && names(chunks[0]) === 'ok', `n=${n}`);
  }
  {
    let n = 0, error = null;
    const request = async () => { n++; throw Object.assign(new Error('busy'), { code: 'SCAN_BUSY' }); };
    try { await collect(streamSkills(request, { cwd: 'D:/work', waitMs: 1, retries: 3 })); } catch (e) { error = e; }
    t.ok('引き直しは回数に上限がある（超えたら SCAN_BUSY を投げる）', error?.code === 'SCAN_BUSY' && n === 4, `n=${n}`);
  }
  {
    let n = 0, error = null;
    const request = async (op, args) => {
      n++;
      if (n === 1) return { scan: 's', gen: 0, from: 0, skills: [{ name: 'a' }], read: 1, total: 2, done: false };
      throw Object.assign(new Error('busy'), { code: 'SCAN_BUSY' });
    };
    const got = [];
    try { for await (const c of streamSkills(request, { cwd: 'D:/work', waitMs: 1 })) got.push(c); } catch (e) { error = e; }
    t.ok('続きの SCAN_BUSY は引き直さず投げる（届いた分は返した後）', error?.code === 'SCAN_BUSY' && n === 2 && got.length === 1, `n=${n}`);
  }
  {
    let n = 0, error = null;
    const request = async () => { n++; throw new Error('boom'); };
    try { await collect(streamSkills(request, { cwd: 'D:/work', waitMs: 1 })); } catch (e) { error = e; }
    t.ok('SCAN_BUSY 以外の失敗はそのまま投げる', error?.message === 'boom' && n === 1);
  }

  // ---- 画面が替わったら止まる（要らない探索を始めさせない）
  {
    let alive = true, n = 0;
    const request = async () => {
      n++;
      if (n === 1) return { scan: 's', gen: 0, from: 0, skills: [{ name: 'a' }], read: 1, total: 3, done: false };
      return { scan: 's', gen: 0, from: 1, skills: [{ name: 'b' }], read: 2, total: 3, done: false };
    };
    const got = [];
    for await (const c of streamSkills(request, { cwd: 'D:/work', current: () => alive })) {
      got.push(names(c));
      alive = false;   // 1 つ目を受け取った時点で画面が替わった
    }
    t.ok('current が false になったら、次の呼び出しをしない', n === 1 && got.join('|') === 'a', `n=${n} ${got.join('|')}`);
  }
  {
    // 呼び出しを待っている間に画面が替わった: 返ってきたものは渡さず、続きも呼ばない
    let alive = true, n = 0;
    const request = async () => { n++; alive = false; return { scan: 's', gen: 0, from: 0, skills: [{ name: 'a' }], read: 1, total: 3, done: false }; };
    const got = await collect(streamSkills(request, { cwd: 'D:/work', current: () => alive }));
    t.ok('待っている間に画面が替わったら、返ってきたものは渡さず止まる', n === 1 && got.length === 0, `n=${n} got=${got.length}`);
  }
  {
    // SCAN_BUSY の引き直しの途中で画面が替わった: 引き直さない（新しい側の探索を妨げない）
    let alive = true, n = 0;
    const request = async () => { n++; alive = false; throw Object.assign(new Error('busy'), { code: 'SCAN_BUSY' }); };
    const got = await collect(streamSkills(request, { cwd: 'D:/work', waitMs: 1, current: () => alive }));
    t.ok('引き直しの途中で画面が替わったら、引き直さず黙って止まる', n === 1 && got.length === 0, `n=${n}`);
  }
  {
    // 最初から要らない: 1 回も呼ばない
    let n = 0;
    const got = await collect(streamSkills(async () => { n++; return []; }, { cwd: 'D:/work', current: () => false }));
    t.ok('最初から要らなければ 1 回も呼ばない', n === 0 && got.length === 0);
  }
}
