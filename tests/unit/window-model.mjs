// 動かせるウィンドウの状態（web/window-model.mjs）の試験。Plus のブラウザーで、PC のホストを窓のように浮かべる部品の土台。
//   - 開く: 上限 4。すでにある id は開き直さず前に出す。重ねてずらす位置は、全部閉じると戻る
//   - 最小化・戻す・最大化・土台を前に出す。脇の行（toggleMin）の動き
//   - 位置と大きさは枠の中に収める（最小の大きさ・帯をつかめる位置）。最大化の間は動かない
//   - 描かなくてよい窓（最小化・最大化に隠れた・狭い画面で後ろ）
//   - 覚える中身: snapshot と load。壊れた行・重複・上限超え・枠の外を直す
import { createWindowModel, WINDOW_LIMIT, WINDOW_MIN, WINDOW_BAR } from '../../web/window-model.mjs';

export const name = 'window-model';
export const title = '動かせるウィンドウの状態（開く・上限 4・最小化・最大化・枠に収める・描かない窓・覚えて戻す）';

const bounds = () => ({ w: 1000, h: 700 });
const make = () => createWindowModel({ bounds });

export default async function (t) {
  // ---- 開く・上限
  {
    const m = make();
    t.ok('既定の上限は 4', WINDOW_LIMIT === 4 && m.limit === 4);
    const a = m.open('a', { label: 'PC A' });
    t.ok('開くと作られ、前に出る', a.ok && a.created && m.front === 'a' && m.size === 1);
    t.ok('表示名を持つ', m.get('a').label === 'PC A');
    m.open('b'); m.open('c'); m.open('d');
    t.ok('4 つまで開ける', m.size === 4 && m.full);
    const e = m.open('e');
    t.ok('5 つ目は断る（限度）', e.ok === false && e.reason === 'limit' && !m.has('e') && m.size === 4);
    const again = m.open('a');
    t.ok('すでにある窓を開き直しても数は増えず、前に出る', again.ok && !again.created && m.front === 'a' && m.stack().at(-1) === 'a' && m.size === 4);
    t.ok('重ねて開くと、位置をずらす', m.get('b').x !== m.get('a').x && m.get('b').y !== m.get('a').y);
    m.close('b');
    t.ok('閉じると空きができ、また開ける', m.open('e').ok && m.size === 4);
  }

  // ---- 重ねてずらす位置は、全部閉じると戻る
  {
    const m = make();
    m.open('a'); const first = { x: m.get('a').x, y: m.get('a').y };
    m.open('b');
    m.close('a'); m.close('b');
    m.open('c');
    t.ok('全部閉じたあとの最初の窓は、最初と同じ位置', m.get('c').x === first.x && m.get('c').y === first.y);
  }

  // ---- 最大化で開く
  {
    const m = make();
    m.open('a', { max: true });
    t.ok('最大化のまま開ける', m.get('a').max === true);
    m.open('a', { max: false });
    t.ok('開き直しで、最大化は解かない', m.get('a').max === true);
  }

  // ---- 最小化・戻す・脇の行
  {
    const m = make();
    m.open('a'); m.open('b');
    t.ok('最小化すると、前に出ている窓なら土台が前に出る', m.minimize('b') && m.get('b').min && m.front === null);
    t.ok('最小化済みを重ねて最小化しても変わらない', m.minimize('b') === false);
    t.ok('最小化している窓は、行を押すと戻って前に出る', m.toggleMin('b') && !m.get('b').min && m.front === 'b');
    t.ok('前に出ている窓は、行を押すと最小化する', m.toggleMin('b') && m.get('b').min && m.front === null);
    t.ok('後ろにある窓は、行を押すと前に出る（最小化しない）', m.toggleMin('a') && !m.get('a').min && m.front === 'a');
    m.open('b');
    t.ok('前の窓を最小化しても、別の窓が勝手に前に出ない', m.minimize('b') && m.front === null && !m.get('a').min);
    t.ok('知らない id は何もしない', !m.focus('z') && !m.minimize('z') && !m.toggleMin('z') && !m.toggleMax('z') && !m.close('z'));
  }

  // ---- 土台を前に出す（窓はそのまま）
  {
    const m = make();
    m.open('a');
    t.ok('土台を前に出す', m.showBase() && m.front === null && m.has('a') && !m.get('a').min);
    t.ok('すでに土台が前なら何もしない', m.showBase() === false);
    t.ok('窓を押すと、また前に出る', m.focus('a') && m.front === 'a');
    t.ok('前に出ている窓へ focus しても通知を重ねない', (() => {
      let n = 0; const off = m.subscribe(() => { n++; });
      m.focus('a'); off();
      return n === 0;
    })());
  }

  // ---- 最大化・動かす・大きさ
  {
    const m = make();
    m.open('a');
    const before = { x: m.get('a').x, y: m.get('a').y, w: m.get('a').w, h: m.get('a').h };
    t.ok('最大化できる・戻せる', m.toggleMax('a') && m.get('a').max && m.toggleMax('a') && !m.get('a').max);
    m.toggleMax('a');
    t.ok('最大化の間は動かせない・大きさも変えられない', !m.move('a', 5, 5) && !m.resize('a', 500, 400)
      && m.get('a').x === before.x && m.get('a').w === before.w);
    m.toggleMax('a');
    t.ok('動かせる', m.move('a', 100, 120) && m.get('a').x === 100 && m.get('a').y === 120);
    t.ok('大きさを変えられる', m.resize('a', 600, 450) && m.get('a').w === 600 && m.get('a').h === 450);
    m.resize('a', 10, 10);
    t.ok('最小の大きさより小さくならない', m.get('a').w === WINDOW_MIN.w && m.get('a').h === WINDOW_MIN.h);
    m.resize('a', 5000, 5000);
    t.ok('枠より大きくならない', m.get('a').w === 1000 && m.get('a').h === 700);
    m.resize('a', 600, 450);
    m.move('a', -5000, -5000);
    t.ok('上へは枠の外へ出ない・左は横を残す', m.get('a').y === 0 && m.get('a').x === 80 - 600);
    m.move('a', 5000, 5000);
    t.ok('下は帯をつかめる所まで・右は横を残す', m.get('a').y === 700 - WINDOW_BAR && m.get('a').x === 1000 - 80);
    t.ok('数でない値は無視する', !m.move('a', NaN, 3) && !m.resize('a', 'x', 3));
  }

  // ---- 枠が変わったら収め直す
  {
    let frame = { w: 1000, h: 700 };
    const m = createWindowModel({ bounds: () => frame });
    m.open('a');
    m.resize('a', 900, 600); m.move('a', 100, 100);
    frame = { w: 600, h: 400 };
    m.fit();
    const win = m.get('a');
    t.ok('枠が狭くなったら大きさを収める', win.w <= 600 && win.h <= 400);
    t.ok('枠が狭くなったら位置を収める', win.x <= 600 - 80 && win.y <= 400 - WINDOW_BAR);
  }

  // ---- 表示名
  {
    const m = make();
    m.open('a', { label: 'a' });
    t.ok('名前が分かったら替えられる', m.rename('a', 'Home PC') && m.get('a').label === 'Home PC');
    t.ok('同じ名前・空の名前では何もしない', !m.rename('a', 'Home PC') && !m.rename('a', ''));
  }

  // ---- 描かなくてよい窓
  {
    const m = make();
    m.open('a'); m.open('b');
    t.ok('前の窓も、後ろの窓も、重なっているだけなら描く（一部が見えている）', !m.hidden('a') && !m.hidden('b'));
    m.toggleMax('b');
    t.ok('最大化した窓の後ろの窓は描かない', m.hidden('a') && !m.hidden('b'));
    m.minimize('b');
    t.ok('最小化した窓は描かない。後ろの窓は見えるので描く', m.hidden('b') && !m.hidden('a'));
    m.focus('b'); m.toggleMax('b');
    t.ok('最大化を戻せば、後ろの窓を描く', !m.hidden('a'));
    t.ok('狭い画面では、一番手前の 1 枚だけを描く', m.hidden('a', true) && !m.hidden('b', true));
    t.ok('知らない窓は false', m.hidden('z') === false);
  }

  // ---- 通知
  {
    const m = make();
    let n = 0;
    const off = m.subscribe(() => { n++; });
    m.open('a'); m.minimize('a'); m.focus('a'); m.toggleMax('a'); m.close('a');
    t.ok('変えるたびに通知する', n === 5);
    off(); m.open('b');
    t.ok('解除すると通知しない', n === 5);
  }

  // ---- 覚える・戻す
  {
    const m = make();
    m.open('a', { label: 'PC A' }); m.open('b', { label: 'PC B' }); m.open('c', { label: 'PC C' });
    m.move('a', 150, 90); m.resize('a', 700, 480);
    m.minimize('b'); m.toggleMax('c');
    m.focus('a');
    const snap = JSON.parse(JSON.stringify(m.snapshot()));
    t.ok('snapshot は JSON にでき、重なり順の奥から手前', snap.v === 1 && snap.windows.map(w => w.id).join() === 'b,c,a' && snap.front === 'a');

    const r = make();
    r.load(snap);
    const a = r.get('a');
    t.ok('位置・大きさ・表示名を戻す', a.x === 150 && a.y === 90 && a.w === 700 && a.h === 480 && a.label === 'PC A');
    t.ok('最小化・最大化を戻す', r.get('b').min === true && r.get('c').max === true && r.get('a').min === false);
    t.ok('前に出ていた窓と重なり順を戻す', r.front === 'a' && r.stack().join() === 'b,c,a');
    t.ok('戻したあとも snapshot が同じ', JSON.stringify(r.snapshot()) === JSON.stringify(snap));
  }

  // ---- 壊れた中身
  {
    const m = make();
    m.load({ windows: [
      { id: 'ok', label: 'OK', x: 10, y: 10, w: 500, h: 400, min: false, max: false },
      { id: 'ok', label: 'dup', x: 10, y: 10, w: 500, h: 400 },
      { id: '', x: 1, y: 1, w: 500, h: 400 },
      { id: 'nan', x: 'a', y: 1, w: 500, h: 400 },
      null, 7,
      { id: 'big', x: 9999, y: 9999, w: 99999, h: 99999 },
      { id: 'tiny', x: 0, y: 0, w: 1, h: 1, min: 'yes', max: 1 },
    ], front: 'nothing' });
    t.ok('壊れた行・重複を捨てる', m.size === 3 && m.has('ok') && m.has('big') && m.has('tiny') && m.get('ok').label === 'OK');
    t.ok('枠の外・小さすぎる値を直す', m.get('big').w === 1000 && m.get('tiny').w === WINDOW_MIN.w);
    t.ok('真偽が true でない値は false に', m.get('tiny').min === false && m.get('tiny').max === false);
    t.ok('前に出る窓が無ければ土台が前', m.front === null);
    m.load(null);
    t.ok('空・壊れた中身は何も開かない', m.size === 0);
    m.load({ windows: 'x' });
    t.ok('配列でなければ何も開かない', m.size === 0);
  }

  // ---- 上限を超えた中身
  {
    const m = make();
    const rows = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({ id, x: 10 * i, y: 10 * i, w: 500, h: 400 }));
    m.load({ windows: rows, front: 'f' });
    t.ok('上限を超えた分は、奥（古い）窓から捨てる', m.size === 4 && !m.has('a') && !m.has('b') && m.has('f') && m.front === 'f');
    t.ok('最小化した窓は前に出さない', (() => {
      const r = make();
      r.load({ windows: [{ id: 'a', x: 0, y: 0, w: 500, h: 400, min: true }], front: 'a' });
      return r.front === null;
    })());
    const n = make();
    n.load({ windows: [{ id: 'a', x: 0, y: 0, w: 500, h: 400 }, { id: 'b', x: 0, y: 0, w: 500, h: 400 }] });
    t.ok('front が書かれていない古い中身は、手前の窓を前に出す', n.front === 'b');
  }
}
