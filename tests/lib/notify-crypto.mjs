import crypto from 'node:crypto';
import { BLOB_BYTES, KEY_BYTES, NONCE_BYTES, NOTICE_VERSION, PLAIN_BYTES, TAG_BYTES } from '../../core/notify/crypto.mjs';

const AAD_PREFIX = 'pleiad-notify/1\n';
const aad = ({ hostId, deviceId }) => Buffer.from(`${AAD_PREFIX}${hostId}\n${deviceId}`, 'utf8');

export function generateNotifyKey() { return crypto.randomBytes(KEY_BYTES); }

/** 復号（試験と、端末の代わりのクライアント用）。開けない・形が違うものは null。 */
export function openNotice(key, ids, blob) {
  try {
    const raw = Buffer.from(String(blob), 'base64url');
    if (raw.length !== BLOB_BYTES) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, NONCE_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(aad(ids));
    decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
    const plain = Buffer.concat([decipher.update(raw.subarray(NONCE_BYTES, raw.length - TAG_BYTES)), decipher.final()]);
    const len = plain.readUInt16BE(0);
    if (len < 2 || len > PLAIN_BYTES - 2) return null;
    const notice = JSON.parse(plain.subarray(2, 2 + len).toString('utf8'));
    return notice?.v === NOTICE_VERSION ? notice : null;
  } catch { return null; }
}
