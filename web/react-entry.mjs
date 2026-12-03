// 素の JavaScript の画面から React の入口（web/ui/entry.tsx）の取り付けを読む窓口。
// 束ねずに読む画面は生成済みの入口（web/generated/react.mjs）を読む。束ねた画面では入口が registerReactEntry で
// 自分の取り付けを渡す（束ねる側からは生成物を解決できず、generated/assets/ の中からの相対の位置もずれる）。
const generatedEntry = './generated/react.mjs';
let bundledEntry = null;

/** The bundled React entry passes its mount functions to the bundled copies of the plain modules. */
export function registerReactEntry(entry) {
  bundledEntry = entry;
}

/** Load the React entry's mount functions. */
export function loadReactEntry() {
  return bundledEntry ? Promise.resolve(bundledEntry) : import(/* @vite-ignore */ generatedEntry);
}
