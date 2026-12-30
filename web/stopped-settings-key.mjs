// 止まったクラウドの設定の読み出し（stopped-read の kind: 'settings'）の答えを引く鍵。
// ホストの読み手（core/stopped-read/settings.mjs）・起きている時に最後の値を覚える側（core/server.mjs）・
// 画面（web/stopped-cloud-read.mjs）が同じ作り方を使う。

/**
 * 起きている時にしか組めない値を持つ op。ホストは画面が読んだ最後の答えを覚え（core/settings-last.mjs）、
 * 止まっている間はそれを時刻（lastReadAt）を付けて返す。context.scopes と apiKeys.list は、覚えた分をファイルからの答えに重ねる
 */
export const REMEMBERED_OPS = Object.freeze(['delegation.usage', 'delegation.routing', 'voice.status', 'agents.models', 'agents.modes',
  'agents.efforts', 'agents.authStatus', 'notify.status', 'context.scopes', 'apiKeys.list']);

// 答えが引数のこの欄だけで決まる op（cwd・refresh・probe のような読み方の指定は鍵に入れない）
const KEYED_ARGS = {
  'delegation.usage': ['backend'], 'delegation.routing': [], 'voice.status': [], 'notify.status': [], 'context.scopes': [], 'apiKeys.list': [],
  'agents.models': ['backend', 'account'], 'agents.modes': ['backend'], 'agents.authStatus': ['backend'],
  'agents.efforts': ['backend', 'model', 'account', 'endpoint'],
};

/** op と引数から鍵を作る。無い・空・false の引数と、place の 'default'（共通の範囲）は、付けないのと同じ */
export function stoppedSettingKey(op, args = {}) {
  const names = KEYED_ARGS[op] ?? Object.keys(args ?? {});
  const picked = {};
  for (const name of [...names].sort()) {
    const value = args?.[name];
    if (value === undefined || value === null || value === '' || value === false) continue;
    if (name === 'place' && value === 'default') continue;
    picked[name] = value;
  }
  return `${op} ${JSON.stringify(picked)}`;
}
