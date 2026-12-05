// runner の中だけで feed（latest-mac.yml・pleiad-mac.yml）と zip を配る小さな HTTP サーバー。
// 127.0.0.1 にだけ listen する。更新の検査は HTTP 自体ではなく zip の sha512 と署名が担う。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { MIGTEST } from './lib.mjs';

const dir = path.resolve(process.argv[2] ?? '');
if (!dir || !fs.statSync(dir, { throws: false })?.isDirectory()) {
  console.error('usage: node scripts/mac-migtest/serve-feed.mjs <directory>');
  process.exit(2);
}

const types = new Map([['.yml', 'text/yaml'], ['.zip', 'application/zip'], ['.json', 'application/json'], ['.dmg', 'application/octet-stream'], ['.blockmap', 'application/octet-stream']]);
const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = path.resolve(dir, rel);
    if (!file.startsWith(`${dir}${path.sep}`) && file !== dir) {
      res.writeHead(403); res.end('forbidden'); return;
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); res.end('not found'); return;
    }
    res.writeHead(200, { 'content-type': types.get(path.extname(file)) ?? 'application/octet-stream', 'content-length': fs.statSync(file).size, 'cache-control': 'no-store' });
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(file).pipe(res);
  } catch (error) {
    res.writeHead(500); res.end('error');
  }
});
server.listen(MIGTEST.feedPort, MIGTEST.feedHost, () => console.log(`feed listening http://${MIGTEST.feedHost}:${MIGTEST.feedPort}/`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
