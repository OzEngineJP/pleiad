import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
import { compareVersions } from '../web/versions.mjs';
import releaseChannel from '../desktop/release-channel.cjs';
export { compareVersions };
export async function generateReleaseInfo({ requireNewNotes = false } = {}) {
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const files = (await fs.readdir(path.join(root, 'releases'))).filter(f => f.endsWith('.json'));
  const kind = releaseChannel.releaseKind(pkg.version);
  // α の原稿（統合ブランチから main に入る）は、β・安定版の画面のノートに出さない。α の版は両方を持つ（docs/desktop-releases.md「α 版」）
  const releases = (await Promise.all(files.map(async file => JSON.parse(await fs.readFile(path.join(root, 'releases', file), 'utf8')))))
    .filter(r => kind === 'alpha' || releaseChannel.releaseKind(r.version) !== 'alpha');
  const current = releases.find(r => r.version === pkg.version);
  if (!current || !kind) throw new Error('Version and release notes must match');
  for (const r of releases) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date) || !r.title || !r.sections?.length || !r.sections.every(s => s.title && s.items?.every(i => typeof i === 'string'))) throw new Error('Invalid release notes');
  }
  releases.sort((a, b) => compareVersions(b.version, a.version));
  // 版だけ上げてノートを写したまま出さない。直前の版と見出し・項目が同じなら止める（タグ付けの検証で使う）
  if (requireNewNotes) {
    const previous = releases[releases.indexOf(current) + 1];
    const notesOf = r => JSON.stringify([r.title, r.sections]);
    if (previous && notesOf(previous) === notesOf(current)) throw new Error(`Release notes for ${current.version} are unchanged from ${previous.version}`);
  }
  // 起動で読む release-info.json は、一覧の最初に畳まず見える分だけにする。全部のノートは設定を開いたときに読む release-info-full.json に分ける
  const STARTUP_RELEASE_COUNT = 5;
  await fs.writeFile(path.join(root, 'web/release-info.json'), JSON.stringify({ version: pkg.version, releases: releases.slice(0, STARTUP_RELEASE_COUNT) }, null, 2) + '\n');
  await fs.writeFile(path.join(root, 'web/release-info-full.json'), JSON.stringify({ version: pkg.version, releases }, null, 2) + '\n');
  const body = `# Pleiad ${current.version}\n\n${current.date} · ${current.title}\n\n` + current.sections.map(s => `## ${s.title}\n\n${s.items.map(i => `- ${i}`).join('\n')}`).join('\n\n') + '\n';
  await fs.mkdir(path.join(root, 'temporary'), { recursive: true });
  await fs.writeFile(path.join(root, 'temporary/release-notes.md'), body);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await generateReleaseInfo({ requireNewNotes: process.argv.includes('--require-new-notes') });
