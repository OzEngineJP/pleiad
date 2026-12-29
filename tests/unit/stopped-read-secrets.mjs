// 止まっているクラウドの読み取りでも、秘密の値を伏せることを確かめる（起きているホストの loadSession と同じ伏せ方になることは
// tests/unit/server-pleiad-agent-secrets.mjs）。値は架空。
//   - 本文・ツール結果・一覧の題から伏せる（秘密の値と API キー）。変数は伏せない。切り詰めの切れ目に値の前半を残さない
//   - 値を読めない・台帳が壊れている時は、中身を返さない
//   - 台帳と値は読むだけで、何も書かない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { acquire, conversationTable, createDb, dbPath, sessionTable } from '../../core/db.mjs';
import { DATA_SCHEMA } from '../../core/data-schema.mjs';
import { createSecretStore } from '../../core/secret-store.mjs';
import { createSecrets } from '../../core/secrets.mjs';
import { createStoppedReader } from '../../core/stopped-read/reader.mjs';
import { READ_RESULT_TEXT, READ_TEXT } from '../../core/stopped-read/sanitize.mjs';
import { MAX_RESULT_CHARS } from '../../core/backends/shared.mjs';

export const name = 'stopped-read-secrets';
export const title = '停止中の読み取りでも秘密の値を伏せ、値を読めない時は中身を返さない';

const SECRET = 'fixture-secret-' + 's'.repeat(24);
const PASSWORD = 'fixture-"quoted"\\password-' + 'p'.repeat(12);
const API_KEY = 'fixture-apikey-' + 'k'.repeat(24);
const VARIABLE = 'fixture-variable-value';
const KEY_ID = 'key-0123456789ab';
const who = { uid: 'u', owner: true, workspaceId: null };
const REFUSED = { state: 'unavailable', reason: 'secrets_unreadable' };

const json = (file, value) => fs.writeFile(file, JSON.stringify(value));

async function files(dir) {
  const out = {};
  for (const rel of await fs.readdir(dir, { recursive: true })) {
    const file = path.join(dir, rel);
    const stat = await fs.stat(file, { bigint: true });
    if (stat.isFile() && !/\.db(-wal|-shm)?$/.test(rel)) out[rel] = `${stat.mtimeNs} ${await fs.readFile(file, 'base64')}`;
  }
  return JSON.stringify(out);
}

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'stopped-read-secrets-'));
  const dataDir = path.join(scratch, 'data'), scratchDir = path.join(scratch, 'reader');
  let reader;
  try {
    await fs.mkdir(path.join(dataDir, 'conversations'), { recursive: true });
    await fs.mkdir(scratchDir);
    await json(path.join(dataDir, 'data-schema.json'), { schema: DATA_SCHEMA });

    // 台帳と値は本物の口で作る
    const secrets = createSecrets({ dataDir, values: createSecretStore({ file: path.join(dataDir, 'secret-values.json') }) });
    const secret = await secrets.create({ kind: 'secret', label: 'TOKEN', value: SECRET });
    await secrets.create({ kind: 'login', label: 'site', username: 'someone', password: PASSWORD, sites: ['example.com'] });
    await secrets.create({ kind: 'var', label: 'MODE', value: VARIABLE, env: { name: 'MODE', scope: 'all' } });
    await json(path.join(dataDir, 'api-keys.json'), { version: 1, migration: { done: true }, uses: {},
      keys: [{ id: KEY_ID, provider: 'openrouter', label: 'key' }] });
    await createSecretStore({ file: path.join(dataDir, 'api-key-secrets.json') }).set(`key:${KEY_ID}`, { key: API_KEY });

    // 切れ目をまたぐ値: 切る所（本文・ツール結果の文字列・{ text } の結果）の 10 文字手前から始める
    const straddling = (max, value) => 'x'.repeat(max - 10) + value + ' tail';
    await json(path.join(dataDir, 'conversations', 'talk.json'), { messages: [
      { role: 'user', uuid: 'm1', text: `secret=${SECRET} password=${PASSWORD} key=${API_KEY} mode=${VARIABLE}`, backend: 'pleiad-agent' },
      { role: 'assistant', uuid: 'm2', text: 'ran', backend: 'pleiad-agent', toolCalls: [
        { id: 'c1', name: 'bash', input: { command: `curl -H ${API_KEY}`, password: PASSWORD }, result: straddling(READ_RESULT_TEXT, SECRET) },
        { id: 'c2', name: 'bash', input: {}, result: { text: straddling(MAX_RESULT_CHARS, API_KEY) } },
      ] },
      { role: 'assistant', uuid: 'm3', text: straddling(READ_TEXT, SECRET), backend: 'pleiad-agent' },
    ] });
    createDb(dbPath(dataDir)).close();
    const { db, release } = acquire(dataDir);
    sessionTable(db).writeAll('talk', { title: `use ${SECRET}`, backend: 'pleiad-agent' });
    conversationTable(db).save([['talk', JSON.stringify({ backend: 'pleiad-agent', nativeId: null, base: 0, segments: [], info: { workspaceId: null } })]]);
    release();

    reader = createStoppedReader({ dataDir, scratchDir });
    const chat = () => reader.handle({ ...who, kind: 'chat', sessionId: 'talk' });
    const before = await files(dataDir);

    const answer = await chat();
    const whole = JSON.stringify(answer);
    const [first, second, third] = answer.messages ?? [];
    t.ok('本文の秘密の値・パスワード・API キーを伏せ、変数は伏せない',
      first?.text === `secret=*** password=*** key=*** mode=${VARIABLE}`, first?.text ?? whole.slice(0, 500));
    t.ok('ツールの入力と結果でも伏せる', second?.toolCalls?.[0]?.input.command === 'curl -H ***' && second.toolCalls[0].input.password === '***',
      JSON.stringify(second?.toolCalls?.[0]?.input));
    t.ok('切り詰めの切れ目にまたがる値も、前半を残さない',
      !whole.includes('fixture-secret') && !whole.includes('fixture-apikey')
      && second?.toolCalls?.[0]?.result.endsWith('*** tail') && second.toolCalls[1].result.text.endsWith('*** tail') && third?.text.endsWith('*** tail'),
      [second?.toolCalls?.[0]?.result.slice(-30), second?.toolCalls?.[1]?.result.text.slice(-30), third?.text.slice(-30)].join(' | '));

    const listed = await reader.handle({ ...who, command: 'listSessions' });
    const lists = await reader.handle({ ...who, kind: 'lists' });
    t.ok('一覧の題でも伏せる', listed.result?.sessions[0]?.title === 'use ***' && lists.sessions?.[0]?.title === 'use ***',
      JSON.stringify([listed, lists]).slice(0, 500));
    const loaded = await reader.handle({ ...who, command: 'loadSession', args: { sessionId: 'talk' } });
    t.ok('loadSession の形でも同じ伏せ方', loaded.result?.messages[0]?.text === first?.text);
    t.ok('読むだけで、台帳も値も書かない', await files(dataDir) === before);

    // 読めない時。1 つ壊して読み、元に戻す
    async function broken(label, file, change) {
      const target = path.join(dataDir, file);
      const original = await fs.readFile(target, 'utf8');
      await fs.writeFile(target, change(original));
      const results = [await chat(), await reader.handle({ ...who, kind: 'lists' }), await reader.handle({ ...who, command: 'listSessions' })];
      await fs.writeFile(target, original);
      t.ok(`${label}時は、中身を返さない`, results.every(r => JSON.stringify(r) === JSON.stringify(REFUSED)), JSON.stringify(results).slice(0, 500));
    }
    const edit = fn => text => { const data = JSON.parse(text); fn(data); return JSON.stringify(data); };
    const valueKey = `item:${secret.id}`;
    await broken('台帳が壊れている', 'secrets.json', () => '{broken');
    await broken('値の置き場が壊れている', 'secret-values.json', () => '{broken');
    await broken('値の形が違う', 'secret-values.json', edit(data => { data.entries[valueKey] = { enc: 'plain', data: '{"value":1}' }; }));
    await broken('値がこの起動では復号できない', 'secret-values.json', edit(data => { data.entries[valueKey] = { enc: 'safeStorage', data: 'x' }; }));
    await broken('API キーの台帳が壊れている', 'api-keys.json', () => '{broken');
    await broken('API キーの値の置き場が壊れている', 'api-key-secrets.json', () => '{broken');

    // 値が保存されていない項目は、起きている時と同じく飛ばす（伏せる値が無い）。件数だけを標準エラーに残す
    async function missing(label, file, change, expected) {
      const target = path.join(dataDir, file);
      const original = await fs.readFile(target, 'utf8');
      await fs.writeFile(target, change(original));
      const logged = [], consoleError = console.error;
      console.error = (...args) => logged.push(args.join(' '));
      let results;
      try { results = [await chat(), await reader.handle({ ...who, kind: 'lists' }), await reader.handle({ ...who, command: 'listSessions' })]; }
      finally { console.error = consoleError; }
      await fs.writeFile(target, original);
      const [read, list, listedRows] = results;
      t.ok(`${label}が 1 つあっても、一覧と会話が読め、ほかの値は伏せる`,
        read.state === 'ready' && read.messages?.[0]?.text === expected
        && list.state === 'ready' && list.sessions?.length === 1 && listedRows.result?.sessions.length === 1,
        JSON.stringify(results).slice(0, 500));
      t.ok(`${label}は、名前も id も出さずに件数だけ残す`,
        logged.length === results.length && logged.every(line => line === 'stopped-read: skipped 1 secret item(s) with no stored value'),
        logged.join(' | '));
    }
    await missing('値の無い項目', 'secret-values.json', edit(data => { delete data.entries[valueKey]; }),
      `secret=${SECRET} password=*** key=*** mode=${VARIABLE}`);
    await missing('値の無い API キー', 'api-key-secrets.json', edit(data => { data.entries = {}; }),
      `secret=*** password=*** key=${API_KEY} mode=${VARIABLE}`);
    t.ok('直せば、また伏せて返す', (await chat()).messages?.[0]?.text === first?.text);
  } finally {
    await reader?.close();
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}
