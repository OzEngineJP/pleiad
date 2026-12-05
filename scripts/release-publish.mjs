import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { assertReleaseAllowed } from './release-policy.mjs';
import { verifyPublished } from './release-feed.mjs';
import releaseChannel from '../desktop/release-channel.cjs';
const [mode, directory] = process.argv.slice(2);
const tag = process.env.RELEASE_TAG, repo = process.env.GH_REPO;
// タグは v<版>（安定版・β）か alpha-v<版>（α）。β・α は prerelease で出し、Latest にしない（docs/desktop-releases.md「α 版」）
const version = releaseChannel.versionOfTag(tag);
if (!version || !/^[\w.-]+\/[\w.-]+$/.test(repo || '') || !process.env.GH_TOKEN) throw new Error('Release tag, repository and token required');
const prerelease = releaseChannel.releaseKind(version) !== 'stable';
await assertReleaseAllowed(tag);
const gh = args => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const files = (await fs.readdir(directory)).filter(n => /\.(exe|dmg|zip|blockmap|yml|txt)$/.test(n) || ['RELEASE-PLATFORMS.json', 'Pleiad-Evaluation.cer', 'evaluation-certificate.ps1', 'SIGNING-INFO.json', 'BUILD-INFO.json'].includes(n)).map(n => path.join(directory, n));
if (mode === 'draft') {
  let exists = false;
  try { gh(['release', 'view', tag, '--repo', repo]); exists = true; } catch (e) { if (!String(e.stderr).includes('release not found')) throw e; }
  if (exists) throw new Error('Release already exists; never overwrite published versions');
  gh(['release', 'create', tag, ...files, '--repo', repo, '--verify-tag', '--draft', '--title', `Pleiad ${version}`, '--notes-file', 'temporary/release-notes.md', ...(prerelease ? ['--prerelease'] : [])]);
} else if (mode === 'publish' || mode === 'rollout') {
  const release = JSON.parse(gh(['release', 'view', tag, '--repo', repo, '--json', 'isDraft,isPrerelease']));
  if (mode === 'publish' && !release.isDraft) throw new Error('Already published');
  if (mode === 'rollout' && release.isDraft) throw new Error('Publish the draft first');
  // Only channel metadata changes after publication. Binary assets are immutable.
  gh(['release', 'upload', tag, ...files.filter(n => /\.(yml|txt)$/.test(n) || path.basename(n) === 'RELEASE-PLATFORMS.json'), '--repo', repo, '--clobber']);
  if (mode === 'publish') gh(['release', 'edit', tag, '--repo', repo, '--draft=false', `--latest=${release.isPrerelease ? 'false' : 'true'}`]);
  console.log(JSON.stringify(verifyPublished({ gh, repo, tag })));
} else throw new Error('Unknown release operation');
