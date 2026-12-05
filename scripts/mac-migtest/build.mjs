// mac-migtest の 3 版を署名して作る。GitHub Actions の macOS runner 専用。
// ソースは checkout の中で試験用に書き換える（このワークフローは使い捨ての checkout でだけ動かす）。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { MIGTEST, VARIANTS, assertMacMigtestIsolated, patchMigtestSource, writeVariantPackage, builderConfig, feedYaml, feedZipName, writeJson, repoRoot } from './lib.mjs';

const root = repoRoot;
const work = path.join(root, 'temporary', 'mac-migtest');
const dist = path.join(work, 'dist');
const artifacts = path.join(root, 'mac-migtest-artifacts');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env: process.env, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited with ${result.status}`);
}

function oneFile(dir, suffix) {
  const hits = fs.readdirSync(dir).filter(name => name.endsWith(suffix));
  if (hits.length !== 1) throw new Error(`Expected one ${suffix} in ${dir}, found ${hits.length}: ${hits.join(', ')}`);
  return path.join(dir, hits[0]);
}

function main() {
  if (process.platform !== 'darwin') throw new Error('mac-migtest builds must run on macOS');
  assertMacMigtestIsolated();
  if (!process.env.CSC_LINK || !process.env.CSC_KEY_PASSWORD) throw new Error('Missing macOS signing settings CSC_LINK/CSC_KEY_PASSWORD');
  fs.rmSync(work, { recursive: true, force: true });
  fs.rmSync(artifacts, { recursive: true, force: true });
  fs.mkdirSync(dist, { recursive: true });
  fs.mkdirSync(artifacts, { recursive: true });

  patchMigtestSource(root);
  if (!fs.existsSync(path.join(root, 'web', 'generated', 'index.html'))) run('npm', ['run', 'build:web']);

  const manifest = { productName: MIGTEST.productName, oldId: MIGTEST.oldId, newId: MIGTEST.newId, teamId: MIGTEST.teamId, variants: [] };
  for (const variant of Object.values(VARIANTS)) {
    writeVariantPackage(root, variant);
    const outDir = path.join(dist, variant.key);
    const configFile = path.join(work, `electron-builder-${variant.key}.json`);
    writeJson(configFile, builderConfig(root, variant, outDir));
    run('npx', ['electron-builder', '--config', configFile, '--mac', '--publish', 'never']);
    const zip = oneFile(outDir, '.zip');
    const dmg = oneFile(outDir, '.dmg');
    // zip は feed に置く名前そのままで置く（artifact の置き場がそのまま配れる feed の置き場になる）
    const copiedZip = path.join(artifacts, feedZipName(variant.key));
    const copiedDmg = path.join(artifacts, `${variant.key}-${path.basename(dmg)}`);
    fs.copyFileSync(zip, copiedZip);
    fs.copyFileSync(dmg, copiedDmg);
    manifest.variants.push({ ...variant, zip: path.basename(copiedZip), dmg: path.basename(copiedDmg) });
  }
  // 利用者の Mac で手で試すときの feed（旧 1.0.0 → 旧 1.0.1 の latest-mac.yml と、旧 1.0.1 → 新 2.0.0 の pleiad-mac.yml）
  const zipOf = key => path.join(artifacts, feedZipName(key));
  fs.writeFileSync(path.join(artifacts, 'latest-mac.yml'), feedYaml({ version: VARIANTS.old101.version, zipName: feedZipName('old101'), zipFile: zipOf('old101') }));
  fs.writeFileSync(path.join(artifacts, 'pleiad-mac.yml'), feedYaml({ version: VARIANTS.new200.version, zipName: feedZipName('new200'), zipFile: zipOf('new200'), bundleId: MIGTEST.newId }));
  writeJson(path.join(artifacts, 'manifest.json'), manifest);
  console.log(`mac-migtest artifacts: ${artifacts}`);
}

try { main(); } catch (error) { console.error(error?.stack ?? error); process.exit(1); }
