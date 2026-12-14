// 「今日」の日付（YYYY-MM-DD）を、このプロセスの OS の時刻帯で作る。期日・夜の整理の日の印・気がかりの期限切れの走りの印のように、
// 人が「今日」と呼ぶ区切りに使う。UTC の日付（toISOString().slice(0, 10)）で作ると、日本では 0:00〜9:00 の間は前の日になる。
// ログの時刻印・ファイル名の時刻・外へ出す時刻（ISO）のように UTC であるべきものには使わない。
const pad = (n) => String(n).padStart(2, '0');

export const localDay = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
