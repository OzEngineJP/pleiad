// 自分のサーバーの Docker 版（relay/Dockerfile）に入るファイル。relay/server.mjs から import で届くファイルが
// 許可の一覧（relay/Dockerfile.dockerignore）とイメージの COPY の両方にあり、一覧に要らない物が無いことを見る。
import fs from 'node:fs';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';

export const name = 'relay-docker';
export const title = '自分のサーバーの Docker 版: 読み込むファイルと、イメージに入れるファイルが合う';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
/** import では届かないが要る物: npm ci の入力と、共有部品の形式の指定・ライセンス */
const NOT_IMPORTED = ['relay/package.json', 'relay/package-lock.json', 'core/workspace-data-core/package.json', 'core/workspace-data-core/LICENSE'];
const lines = name => fs.readFileSync(path.join(ROOT, name), 'utf8').split(/\r?\n/);

export default async function (t) {
  const { metafile } = await build({ absWorkingDir: ROOT, entryPoints: ['relay/server.mjs'], bundle: true, write: false, metafile: true,
    platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent' });
  const reached = Object.keys(metafile.inputs);
  const { dependencies } = JSON.parse(fs.readFileSync(path.join(ROOT, 'relay', 'package.json'), 'utf8'));
  const unknown = Object.values(metafile.inputs).flatMap(input => input.imports).filter(found => found.external)
    .map(found => found.path).filter(spec => !isBuiltin(spec) && !dependencies[spec.split('/', spec.startsWith('@') ? 2 : 1).join('/')]);
  t.ok('使うパッケージは relay/package.json にある', !unknown.length, unknown.join());

  const [first, ...allowed] = lines('relay/Dockerfile.dockerignore').filter(line => line && !line.startsWith('#'));
  const patterns = allowed.map(line => line.slice(1));
  const matches = (pattern, file) => path.posix.matchesGlob(file, pattern);
  const missing = [...reached, ...NOT_IMPORTED].filter(file => !patterns.some(pattern => matches(pattern, file)));
  t.ok('読み込むファイルは、全部が許可の一覧にある', first === '**' && allowed.every(line => line.startsWith('!')) && !missing.length, missing.join());

  const extra = patterns.flatMap((pattern) => {
    const files = fs.globSync(pattern, { cwd: ROOT }).map(file => file.split(path.sep).join('/'));
    return files.length ? files.filter(file => !reached.includes(file) && !NOT_IMPORTED.includes(file)) : [pattern];
  });
  t.ok('許可の一覧に、要らない物と、もう無い物が無い', !extra.length, extra.join());

  // 2 段目の COPY が持ち出さない所のファイルは、一覧にあってもイメージに入らない
  const copied = lines('relay/Dockerfile').filter(line => line.startsWith('COPY --from=source')).flatMap(line => line.split(/\s+/).slice(2, -1))
    .map(source => source.replace('/src/', ''));
  const left = reached.filter(file => !copied.some(source => (source.endsWith('/') ? file.startsWith(source) : file === source)));
  t.ok('読み込むファイルは、全部がイメージに入る', !left.length, left.join());
}
