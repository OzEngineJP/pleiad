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
  t.ok('組み込みトークンは contents と pull-requests の読み取りだけ',
    Object.keys(permissions).sort().join(',') === 'contents,pull-requests' && permissions.contents === 'read' && permissions['pull-requests'] === 'read',
    JSON.stringify(permissions));
  t.ok('main 向けの dependabot の PR だけに絞る',
    job.if?.includes("github.actor == 'dependabot[bot]'")
      && job.if?.includes("github.event.pull_request.user.login == 'dependabot[bot]'")
      && job.if?.includes("github.repository == 'OzEngineJP/pleiad'")
      && job.if?.includes("github.event.pull_request.base.ref == 'main'"),
    job.if);
  const loose = uses.filter((u) => !/@[0-9a-f]{40}$/.test(u));
  t.ok('アクションはすべて commit の SHA で固定', loose.length === 0, JSON.stringify(loose));
  const token = steps.find((s) => s.id === 'merge-token');
  t.ok('更新情報の取得と GitHub App トークンの発行だけに外部アクションを使う',
    uses.length === 2 && uses[0].startsWith('dependabot/fetch-metadata@')
      && token?.uses?.startsWith('actions/create-github-app-token@'), JSON.stringify(uses));
  t.ok('専用の Dependabot secrets でこのリポジトリだけにトークンを発行する',
    token?.with?.['client-id'] === '${{ secrets.DEPENDABOT_MERGE_APP_CLIENT_ID }}'
      && token.with['private-key'] === '${{ secrets.DEPENDABOT_MERGE_APP_PRIVATE_KEY }}'
      && !token.with.owner && !token.with.repositories, JSON.stringify(token?.with));
  t.ok('PR のコードは checkout しない', uses.every((u) => !u.startsWith('actions/checkout@')), JSON.stringify(uses));

  const enable = steps.find((s) => s.name === 'Enable auto-merge for patch and minor updates');
  t.ok('トークンを発行するのは semver-patch・semver-minor だけ',
    token?.if?.includes("update-type == 'version-update:semver-patch'")
      && token?.if?.includes("update-type == 'version-update:semver-minor'")
      && !token?.if?.includes('semver-major'),
    token?.if);
  t.ok('トークンの発行に成功したときだけ予約する', enable?.if === "steps.merge-token.outcome == 'success'", enable?.if);
  t.ok('merge commit で自動マージを予約し、予約済みならもう一度かけない',
    enable?.run?.includes('gh pr merge --auto --merge "$PR_URL"') && enable?.run?.includes('autoMergeRequest'),
    enable?.run);
  t.ok('予約済みかの照会は代入で行い、失敗したら step を落とす（未予約と見なして進まない）',
    /^enabled=\$\(gh pr view /m.test(enable?.run ?? '') && !/if \[.*\$\(gh pr view/.test(enable?.run ?? '') && /\*\) .*exit 1/.test(enable?.run ?? ''),
    enable?.run);
  t.ok('PR の URL と GitHub App のトークンは環境変数で渡す', enable?.env?.PR_URL === '${{ github.event.pull_request.html_url }}' && enable?.env?.GH_TOKEN === '${{ steps.merge-token.outputs.token }}', JSON.stringify(enable?.env));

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
