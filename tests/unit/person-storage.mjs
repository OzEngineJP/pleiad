import { browserPerson, personKey, personStorage, watchPerson } from '../../web/person-storage.mjs';

export const name = 'person-storage';
export const title = '画面の中身を持ち主ごとに読み書きし、持ち主が替わるときだけ開き直す';

export default function(t) {
  const disk = new Map();
  const storage = { getItem: k => disk.get(k) ?? null, setItem: (k, v) => disk.set(k, v), removeItem: k => disk.delete(k) };
  const a = personStorage(storage, ''), b = personStorage(storage, 'b');
  const keys = ['pleiad-side-recent', 'pleiad-channel-drafts', 'pleiad-drafts-v1', 'pleiad-current-title',
    'pleiad-nav-history-v1', 'pleiad-view', 'pleiad-blank-drafts-v1'];
  for (const key of keys) {
    disk.set(key, 'old');
    const clean = a.getItem(key) === 'old' && b.getItem(key) === null;
    b.setItem(key, 'new');
    const separate = a.getItem(key) === 'old' && b.getItem(key) === 'new';
    b.removeItem(key);
    t.ok(key + ' は古い記録を残して分ける', clean && separate && a.getItem(key) === 'old' && !b.getItem(key));
  }
  t.ok('別の人の印を鍵に指定しても読めない', personKey('', personKey('b', 'key')) === null);
  disk.set('workspace', JSON.stringify({ uid: 'a' }));
  const enter = uid => browserPerson(uid, () => storage, 'workspace');
  t.ok('Plus の前の版が覚えた人だけが古い記録を引き継ぐ', enter('b') === 'plus:b' && enter('a') === '');
  t.ok('ブラウザーの別の窓にも今の人を伝える', disk.get('pleiad-active-person') === 'a');
  let reloads = 0;
  const update = watchPerson('a', () => reloads++);
  for (const uid of [undefined, 'a', null, 'a']) update(uid);
  t.ok('未確定・同じ人の再ログインでは開き直さない', !reloads);
  update('b'); update('b');
  t.ok('直接別の人に替わると一度だけ開き直す', reloads === 1);
  const initial = watchPerson(undefined, () => reloads++);
  initial(null); initial('b');
  t.ok('起動後の最初の確定では開き直さない', reloads === 1);
}
