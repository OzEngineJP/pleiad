// 設定の評価だけを Windows として行う。ビルダーは起動しない。
Object.defineProperty(process, 'platform', { value: 'win32' });
const { forceCodeSigning, win, publish } = require('../../../electron-builder.release.cjs');
console.log(JSON.stringify({ forceCodeSigning, win, publish }));
