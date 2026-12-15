import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const script = require.resolve('../../mobile/ios/App/App/pleiad-remote.js');

// mobile 配下は CommonJS。WebView への注入ごとに同期実行し、他の試験に値を残さない。
export function runIOSHostScript(window, origin, receiver, info) {
  const values = { window, __PLEIAD_ORIGIN__: origin, __PLEIAD_RECEIVER__: receiver, __PLEIAD_INFO__: info };
  const saved = new Map();
  const cached = require.cache[script];
  try {
    for (const [key, value] of Object.entries(values)) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { value, configurable: true });
    }
    delete require.cache[script];
    require(script);
  } finally {
    if (cached) require.cache[script] = cached;
    else delete require.cache[script];
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}
