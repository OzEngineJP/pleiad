// SQLite の接続 1 つのトランザクション。データの置き場を開く側（db.mjs）を持たない所（自分のサーバーのページ）も使うので、ここだけを分ける。

const inTransaction = new WeakSet();

/** 1 つのトランザクション。fn が投げたら戻す。外側にトランザクションがあれば、その一部として動く（移行がまとめて書くため） */
export function transaction(db, fn) {
  if (inTransaction.has(db)) return fn();
  db.exec('BEGIN IMMEDIATE');
  inTransaction.add(db);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* 開始前の失敗 */ }
    throw e;
  } finally { inTransaction.delete(db); }
}
