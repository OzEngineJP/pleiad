// クラウドのホスト（PLEIAD_KIND=cloud）が agents.list で返す一覧を JSON で出す。
// 止まっているクラウドの agents.list の答え（web/stopped-agents.generated.mjs）の元。generate-stopped-ops.mjs が子のプロセスで走らせる
// （PLEIAD_KIND は core/backends/host-policy.mjs が読み込み時に 1 度だけ読むので、同じプロセスで PC の一覧と取り違えないため）。
process.env.PLEIAD_KIND = 'cloud';
const { describeBackends } = await import('../core/backends/index.mjs');
process.stdout.write(JSON.stringify(describeBackends()));
