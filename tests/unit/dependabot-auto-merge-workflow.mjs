import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export const name = 'dependabot-auto-merge-workflow';
export const title = 'dependabot の patch・minor だけ自動マージを予約し、Capacitor の major は 1 つの PR にまとめる';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const wf = parse(read('.github/workflows/dependabot-auto-merge.yml'));
const dependabot = parse(read('.github/dependabot.yml'));
const job = wf.jobs?.['auto-merge'] ?? {};
const steps = job.steps ?? [];
const uses = steps.filter((s) => s.uses).map((s) => s.uses);

export default function (t) {
  t.ok('pull_request だけで動く（public な repo の既定の方針で止まる pull_request_target は使わない）', Object.keys(wf.on ?? {}).join(',') === 'pull_request', JSON.stringify(Object.keys(wf.on ?? {})));
  const permissions = wf.permissions ?? {};
  t.ok('権限は自動マージに必要な contents:write と pull-requests:write だけ',
    Object.keys(permissions).sort().join(',') === 'contents,pull-requests' && permissions.contents === 'write' && permissions['pull-requests'] === 'write',
    JSON.stringify(permissions));
  t.ok('main 向けの dependabot の PR だけに絞る',
    job.if?.includes("github.event.pull_request.user.login == 'dependabot[bot]'")
      && job.if?.includes("github.repository == 'OzEngineJP/pleiad'")
      && job.if?.includes("github.event.pull_request.base.ref == 'main'"),
    job.if);
  const loose = uses.filter((u) => !/@[0-9a-f]{40}$/.test(u));
  t.ok('アクションはすべて commit の SHA で固定', loose.length === 0, JSON.stringify(loose));
  t.ok('dependabot 情報の取得だけを外部アクションで行う', uses.length === 1 && uses[0].startsWith('dependabot/fetch-metadata@'), JSON.stringify(uses));
  t.ok('PR のコードは checkout しない', uses.every((u) => !u.startsWith('actions/checkout@')), JSON.stringify(uses));

  const enable = steps.find((s) => s.name === 'Enable auto-merge for patch and minor updates');
  t.ok('自動マージを予約するのは semver-patch・semver-minor だけ',
    enable?.if?.includes("update-type == 'version-update:semver-patch'")
      && enable?.if?.includes("update-type == 'version-update:semver-minor'")
      && !enable?.if?.includes('semver-major'),
    enable?.if);
  t.ok('merge commit で自動マージを予約し、予約済みならもう一度かけない',
    enable?.run?.includes('gh pr merge --auto --merge "$PR_URL"') && enable?.run?.includes('autoMergeRequest'),
    enable?.run);
  t.ok('予約済みかの照会は代入で行い、失敗したら step を落とす（未予約と見なして進まない）',
    /^enabled=\$\(gh pr view /m.test(enable?.run ?? '') && !/if \[.*\$\(gh pr view/.test(enable?.run ?? '') && /\*\) .*exit 1/.test(enable?.run ?? ''),
    enable?.run);
  t.ok('PR の URL とトークンは環境変数で渡す', enable?.env?.PR_URL === '${{ github.event.pull_request.html_url }}' && enable?.env?.GH_TOKEN === '${{ github.token }}', JSON.stringify(enable?.env));

  const mobile = dependabot.updates.find((u) => u['package-ecosystem'] === 'npm' && u.directory === '/mobile');
  const capacitor = mobile?.groups?.['capacitor-major'];
  t.ok('/mobile の @capacitor/*・@capacitor-mlkit/* の major は capacitor-major グループに入る',
    capacitor?.['applies-to'] === 'version-updates'
      && capacitor?.patterns?.join(',') === '@capacitor/*,@capacitor-mlkit/*'
      && capacitor?.['update-types']?.join(',') === 'major',
    JSON.stringify(capacitor));
  const minor = mobile?.groups?.['npm-minor-patch'];
  const security = mobile?.groups?.['npm-security'];
  t.ok('/mobile の patch・minor と security の既存グループは変えない',
    minor?.['applies-to'] === 'version-updates' && minor?.patterns?.join(',') === '*' && minor?.['update-types']?.join(',') === 'minor,patch'
      && security?.['applies-to'] === 'security-updates' && security?.patterns?.join(',') === '*' && security?.['update-types']?.join(',') === 'minor,patch',
    JSON.stringify({ minor, security }));
}
