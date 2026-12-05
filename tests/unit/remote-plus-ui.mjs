// 設定 › ホストと端末 › この PC への接続: Plus の状態・操作可否・端末の分け方（状態から文言を決める web/remote-state.mjs）
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRemoteStore } from '../../core/remote/devices.mjs';
import { plusRemoteLine, ownRemoteLine, lockedReason, plusRemoteToggleMode, partitionRemoteDevices, plusRemoteAvailable, plusRemoteShown, plusRelayAdded, ownRelayAdded } from '../../web/remote-state.mjs';

export const name = 'remote-plus-ui';
export const title = '設定 › ホストと端末: Plus の状態・操作可否・端末の分け方';

const PLUS = { available: true, state: 'on', signedIn: true, account: { status: 'plus', email: 'user@example.com' }, reachable: true };
const REMOTE = { enabled: true, plus: { connect: true, link: { state: 'connected' }, host: { state: 'registered' } } };

export default async function (t) {
  const cases = [
    [{ ...PLUS, needsUpdate: true }, REMOTE, 'Pleiad を更新してください', 'hide'],
    [{ ...PLUS, state: 'maintenance' }, REMOTE, 'Pleiad Plus はメンテナンス中です', 'disabled'],
    [{ ...PLUS, signedIn: false }, REMOTE, 'Pleiad Plus にログイン', 'hide'],
    [{ ...PLUS, account: { status: 'free' } }, REMOTE, 'Pleiad Plus にする', 'hide'],
    [{ ...PLUS, account: { status: 'disabled' } }, REMOTE, 'このアカウントでは公式の中継を使えません', 'disabled'],
    // 中継が 4401 account で閉じた。アカウントがまだ plus と読めているなら、スイッチの切り入れでつなぎ直せる
    [PLUS, { ...REMOTE, plus: { ...REMOTE.plus, link: { state: 'error', error: { code: 'account' } } } }, 'このアカウントでは公式の中継を使えません', 'enabled'],
    [{ ...PLUS, account: { status: 'disabled' } }, { ...REMOTE, plus: { ...REMOTE.plus, link: { state: 'error', error: { code: 'account' } } } }, 'このアカウントでは公式の中継を使えません', 'disabled'],
    [PLUS, { ...REMOTE, plus: { ...REMOTE.plus, host: { state: 'taken' } } },'この PC はほかの Pleiad Plus のアカウントでつないでいます。', 'disabled'],
    [PLUS, { ...REMOTE, plus: { ...REMOTE.plus, host: { state: 'limit' } } }, 'このアカウントの上限に達しています', 'enabled'],
    // アカウントから外された PC（つながりは disabled に落ち、誤りを持たない）: 「接続しています…」ではなく、登録し直す行
    [PLUS, { ...REMOTE, plus: { ...REMOTE.plus, link: { state: 'disabled' }, host: { state: 'removed' } } }, 'この PC は Pleiad Plus の登録から外されています。', 'disabled', 'settings'],
    [PLUS, { ...REMOTE, plus: { ...REMOTE.plus, link: { state: 'disabled' }, host: { state: 'removed', error: { code: 'host_removed', permanent: true } } } }, 'この PC は Pleiad Plus の登録から外されています。', 'disabled', 'settings'],
    [PLUS, { ...REMOTE, plus: { ...REMOTE.plus, link: { state: 'error' } } }, 'サーバーへの接続に失敗しました', 'enabled'],
    // Plus が止まっている（api の 503・中継の 4401 plus unavailable）: つながらないのではなく、再開を待っている
    [PLUS, { ...REMOTE, plus: { ...REMOTE.plus, link: { state: 'retrying', error: { code: 'unavailable' } } } }, 'Pleiad Plus が一時的に止まっています（再開を待っています）', 'enabled'],
    [PLUS, { ...REMOTE, plus: { ...REMOTE.plus, link: { state: 'connecting' } } }, '接続しています…', 'enabled', 'connecting'],
    // つながっているときも、切っているときも、見出しの下で一行を言う（承認 2026-10-21）
    [PLUS, REMOTE, 'つながっています · user@example.com', 'enabled', 'ok'],
    [{ ...PLUS, account: { status: 'plus' } }, REMOTE, 'つながっています', 'enabled', 'ok'],
    [PLUS, { ...REMOTE, relayUrl: 'https://relay.example.com', plus: { ...REMOTE.plus, connect: false, link: { state: 'idle' } } }, 'オフ · スマホからは自分の中継サーバーでつながります', 'enabled', 'off'],
    [PLUS, { ...REMOTE, plus: { ...REMOTE.plus, connect: false, link: { state: 'idle' } } }, 'オフ', 'enabled', 'off'],
    // まだ張り始めていない（link が無い）ときは接続中
    [PLUS, { enabled: true, plus: { connect: true } }, '接続しています…', 'enabled', 'connecting'],
  ];
  for (const [plus, remote, expected, toggle, kind] of cases) {
    const line = plusRemoteLine(plus, remote);
    t.ok(`${expected}: 状態行`, line?.text === expected && (!kind || line.kind === kind), JSON.stringify(line));
    t.ok(`${expected}: トグル状態`, plusRemoteToggleMode(plus, remote) === toggle);
  }

  const RELAY = 'https://relay.example.com';
  const own = [
    [{ enabled: true, configured: true, relayUrl: RELAY, connection: { state: 'connected' } }, 'ok', 'つながっています · relay.example.com'],
    [{ enabled: true, configured: true, relayUrl: RELAY, connection: { state: 'connecting' } }, 'connecting', '接続しています…'],
    [{ enabled: true, configured: false, connection: { state: 'idle' } }, 'off', '未設定 · 「編集」で中継の URL と登録用の秘密を入れます'],
  ];
  for (const [remote, kind, text] of own) {
    const line = ownRemoteLine(remote);
    t.ok(`自分の中継サーバー: ${text}`, line?.kind === kind && line.text === text, JSON.stringify(line));
  }
  t.ok('自分の中継サーバーにつながらないときは点つきの状態行ではなく注意の一行（kind: text）',
    ownRemoteLine({ enabled: true, configured: true, relayUrl: RELAY, connection: { state: 'retrying' } })?.kind === 'text');
  // 秘密を読めずに止まっている（locked）間は、登録用の秘密が読めないだけなので「未設定」と言わない。理由はスイッチの下の一行
  const lockedStatus = { enabled: true, configured: false, relayUrl: RELAY, connection: { state: 'error', error: { code: 'locked', message: 'waiting for keychain' } }, links: { own: { state: 'error', error: { code: 'locked', message: 'waiting for keychain' } } } };
  t.ok('秘密を読めずに止まっている間は「未設定」を出さない', ownRemoteLine(lockedStatus) === null);
  t.ok('止まっている理由はサーバーの文をそのまま出す（lockedReason）', lockedReason(lockedStatus) === 'waiting for keychain' && lockedReason({ enabled: true, connection: { state: 'connected', error: null } }) === '');

  // 公式の中継の既定は入。人が切り替えた印（userSet）の無い connect: false は、既定が切だった頃の値なので入として読む
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-remote-plus-default-'));
  try {
    const store = createRemoteStore({ dataDir: dir });
    t.ok('設定が無ければ Pleiad Plus の中継は入', (await store.settings()).plus.connect === true);
    await fs.mkdir(path.join(dir, 'remote'), { recursive: true });
    const file = path.join(dir, 'remote', 'settings.json');
    await fs.writeFile(file, JSON.stringify({ enabled: true, plus: { connect: false } }));
    t.ok('印の無い connect: false（前の既定のまま）は入として読む', (await store.settings()).plus.connect === true);
    await fs.writeFile(file, JSON.stringify({ enabled: true, plus: { connect: false, userSet: true } }));
    t.ok('人が切った（userSet）connect: false は切のまま', (await store.settings()).plus.connect === false);
    await store.saveSettings({ enabled: false });
    t.ok('ほかの設定を保存しても、人が切った印は残る', (await store.settings()).plus.connect === false);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }

  t.ok('Plus が利用できないときも status line に異常値を必要としない', plusRemoteLine({ ...PLUS, signedIn: false }, REMOTE).kind === 'login');
  t.ok('available: false はまとまりと手順の Plus 選択肢を隠す', !plusRemoteAvailable({ available: false }));
  t.ok('available: true は Plus 選択肢を出す', plusRemoteAvailable({ available: true }));
  // Plus が止まって（state off）入口が隠れても、つながりが再開を待っている間は「この PC へ」にまとまりと一行を出す
  const PLUS_OFF = { ...PLUS, available: false, state: 'off' };
  const WAITING = { ...REMOTE, plus: { ...REMOTE.plus, link: { state: 'retrying', error: { code: 'unavailable' } } } };
  t.ok('Plus が止まっている間はまとまりを出す', plusRemoteShown(PLUS_OFF, WAITING) && !plusRemoteShown(PLUS_OFF, REMOTE));
  t.ok('Plus が止まっている間の一行', plusRemoteLine(PLUS_OFF, WAITING)?.text === 'Pleiad Plus が一時的に止まっています（再開を待っています）');

  const devices = partitionRemoteDevices([
    { id: 'made-up-a', via: 'own' }, { id: 'made-up-b', via: 'plus' }, { id: 'made-up-c' },
  ]);
  t.ok('端末は via で二つのまとまりに分かれる', devices.plus.map(d => d.id).join() === 'made-up-b' && devices.own.map(d => d.id).join() === 'made-up-a,made-up-c');

  t.ok('Plus の行は Plus への接続を入れているときだけ出す',
    plusRelayAdded(PLUS, { plus: { connect: true } }) && !plusRelayAdded(PLUS, { plus: { connect: false } }) && !plusRelayAdded({ available: false }, { plus: { connect: true } })
    && plusRelayAdded(PLUS_OFF, WAITING));
  t.ok('自分の中継の行は URL か登録用の秘密があるときだけ出す',
    ownRelayAdded({ relayUrl: RELAY }) && ownRelayAdded({ hasEnrollSecret: true }) && !ownRelayAdded({ relayUrl: null, hasEnrollSecret: false }) && !ownRelayAdded(null));
}
