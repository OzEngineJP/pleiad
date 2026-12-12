// 話者の分け方と同様、録音する端末で共通。ノートの本文に接続先を保存しない。
const KEY = 'pleiad.notetaker.summary';
export let composer;
export function connectSummaryPicker(ports) { composer = ports; }

export function summaryChoice(storage = globalThis.localStorage) {
  try {
    const value = JSON.parse(storage?.getItem(KEY) ?? 'null');
    return typeof value?.backend === 'string' ? value : null;
  } catch { return null; }
}

export function saveSummaryChoice(value, storage = globalThis.localStorage) {
  if (value) storage.setItem(KEY, JSON.stringify(value));
  else storage.removeItem(KEY);
}
