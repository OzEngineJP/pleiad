export class WorkspaceError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.code = code;
  }
}

export function requireValue(condition, message, code = 'INVALID') {
  if (!condition) throw new WorkspaceError(code, message);
}

export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const isId = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
export const isText = value => typeof value === 'string' && !value.includes('\0');
export const isIndex = value => Number.isSafeInteger(value) && value >= 0;
export const unique = values => new Set(values).size === values.length;
export const decode = value => JSON.parse(value);
export const encode = value => JSON.stringify(value);
export const fromBase64 = value => {
  requireValue(typeof value === 'string' && value.length % 4 === 0 && !/[^A-Za-z0-9+/=]|=.+[^=]/.test(value), 'Invalid base64');
  let binary;
  try { binary = atob(value); } catch { throw new WorkspaceError('INVALID', 'Invalid base64'); }
  requireValue(btoa(binary) === value, 'Invalid base64');
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  return bytes;
};
export function toBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 24576) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24576))));
  }
  return chunks.join('');
}
