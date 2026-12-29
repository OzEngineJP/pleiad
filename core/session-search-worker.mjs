import { parentPort, workerData } from 'node:worker_threads';
import { createSessionSearch } from './session-search.mjs';
import { mergeMessages, nativeView } from './conversations.mjs';
import { readConversationText } from './conversation-file.mjs';
import { prepareMessages } from './history.mjs';
import { applyRewindMark } from './rewind.mjs';
import { classifySystemMessages } from './system-messages.mjs';
import { readSearchTranscript } from './backends/search-transcript.mjs';
import { createSecretMasker } from './secret-mask.mjs';
import { setBeforeCut } from '../web/before-cut.mjs';

// 抜粋を切る前に秘密の値を伏せる。値は本体（session-search-host.mjs）が渡す
const masker = createSecretMasker();
setBeforeCut(text => masker.json(text));

let sequence = 0;
const requests = new Map();
function host(method, ...args) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    requests.set(id, { resolve, reject });
    parentPort.postMessage({ type: 'host', id, method, args });
  });
}

async function readRecord(ref) {
  if (!ref) return null;
  try {
    const { messages } = JSON.parse(await readConversationText(ref.file));
    return { ...ref, messages: Array.isArray(messages) ? messages : [] };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { ...ref, messages: [] };
  }
}

async function read(id, full) {
  const source = await host('source', id, full);
  if (!source) return null;
  const { ref, backend, rewind, token, side } = source;
  let raw;
  if (token !== undefined) {
    raw = [];
    let offset = 0;
    for (;;) {
      const { rows, next, done } = await host('page', token, offset);
      raw.push(...rows);
      if (done) break;
      offset = next;
    }
  } else {
    const record = await readRecord(ref);
    raw = record?.messages ?? [];
    if (backend) {
      const nativeId = record?.nativeId ?? id;
      const mark = rewind?.backend === backend && rewind.nativeId === nativeId ? rewind : null;
      const recent = applyRewindMark(await readSearchTranscript(backend, nativeId, { fullResults: Boolean(record) }), mark);
      if (!record) raw = nativeView(recent);
      else if (recent.length) {
        mergeMessages(record, recent, backend);
        raw = record.messages;
      }
    }
    if (record && full) raw = classifySystemMessages(raw);
  }
  const prepared = await prepareMessages(id, raw, side);
  return ref && !full ? classifySystemMessages(prepared) : prepared;
}

const search = createSessionSearch({
  file: workerData.file,
  listSessions: () => host('list'),
  readStored: id => read(id, false),
  readFull: id => read(id, true),
  yieldBeforeWrite: true,
  staleWaitMs: 100,
  onError: (conv, error) => parentPort.postMessage({ type: 'error', conv, error: String(error?.message ?? error) }),
});

const methods = {
  start: search.start,
  search: search.search,
  refresh: search.refresh,
  remove: search.remove,
  outline: search.outline,
  sentMessages: search.sentMessages,
  idle: async () => { await search.start(); await search.idle(); return search.status(); },
};

// Do not open the database for a heartbeat before the startup request arrives.
let started = false;
setInterval(() => {
  if (started) parentPort.postMessage({ type: 'heartbeat', status: search.status() });
}, 1000).unref();

parentPort.on('message', async ({ id, method, args, deadline, hostReply, value, error }) => {
  if (hostReply !== undefined) {
    const pending = requests.get(hostReply);
    requests.delete(hostReply);
    if (error) pending?.reject(new Error(error));
    else pending?.resolve(value);
    return;
  }
  if (method === 'secrets') { masker.set(args[0]); return; }
  if (deadline && Date.now() >= deadline) return;
  try {
    const result = await methods[method](...args);
    if (method === 'start') started = true;
    parentPort.postMessage({ id, value: result });
  } catch (e) {
    parentPort.postMessage({ id, error: String(e?.message ?? e) });
  }
});
