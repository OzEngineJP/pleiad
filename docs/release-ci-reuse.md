# 公開前の全統合試験

[デスクトップ](desktop-releases.md)・[Android](android-releases.md)・[TestFlight](ios.md) の配布では、配布対象のコミットで全統合試験と集計が成功したことを確認する。取り込み時の検査や署名済みのビルドだけでは公開しない。

## main の全統合試験

- main に入る変更はマージキュー（main 向けの merge_group）を通る。test.yml は merge_group でも全統合試験（全 OS・Node の単体試験、ブラウザーの試験の全件 3 台、ui、safe-storage、windows-installers）と集計を流し、test-summary が全部の成功を確かめる。落ちた PR はキューから外れて main に入らず、ほかの PR はそのまま進む。各試験の組の `--retry-failed 1` は今までどおり。
- merge_group の全統合試験が落ちたとき（test-summary の失敗時）は、`merge-group-failure-comment.yml` が `workflow_run` で test.yml の完了を受け、`scripts/comment-merge-group-failure.mjs` が仮ブランチ名（`gh-readonly-queue/main/pr-<番号>-<sha>`）の PR に、落ちた job・suite の名前と run の URL を 1 回だけコメントする（同じ run・同じ attempt では二度書かない）。対象の run の id・attempt・仮ブランチ名は `workflow_run` の payload から渡し、test-summary の失敗と落ちた job は対象 run の attempt の jobs API から決める。前の PR が外れて後ろの PR の run が取り消されたときは test-summary が失敗しないので書かない。同時に 2 本組むので後ろの PR の run が同じ壊れで先に失敗することがあるため、書く前に GraphQL でその PR がもうキューに居ない（`mergeQueueEntry` が null）こととマージされていないことを確かめる。キューに居る間は 5 秒おきに最大 60 秒確かめ直し、居るままなら書かない。書く権限（pull-requests: write）はこの小さな workflow の job だけに持たせ、test.yml には書く権限を求める job を置かない（test.yml は配布の workflow から読む権限だけで呼ばれ、強い権限を求める job があると配布の run が startup_failure で始まらない）。
- main に入った後の全統合試験の再実行はしない。merge_group の run の head_sha は、マージ方法 MERGE で main に入るマージコミットそのものなので、緑の印はその run で決まる。
- merge_group では `decision-ledger` の最初（`npm ci` の前）と重い試験へ進む直前に、`scripts/check-merge-group-head.mjs` が `base_sha..head_sha` の first-parent マージ列にある各 PR の試している head（2 番目の親）と、`git ls-remote origin refs/pull/<番号>/head` で取得した PR の今の head を比べる（権限は `contents: read` のまま）。違えば「キューに入った後に PR へ push があった」として重い試験を走らせずに落とす。commit の形や PR の head を確かめられないときも安全側に落とす。1 回に複数の PR をまとめる設定でもグループ内の全 PR を確かめる。
- 全統合試験 1 本で同時に使う実行機は最大 9 台（test 5 台、browser と ui・windows-installers の枠を順に渡す）。マージキューの同時に組む数（max_entries_to_build）を 2 にすると、全統合試験は最大 2 本まで並び、同時に使う実行機は最大 18 台になる。
- 自動の先行版は `Evaluation release gate`（main への push・先行版終了時の dispatch・予備の 15 分ごとの cron・手動で起動）が、merge queue で緑になった main の最新の版を選んで `Evaluation release` を起こす。最短の間隔は 30 分（変数 `PLEIAD_BETA_INTERVAL_MINUTES`、0 で間隔なし）。同じ版や走っている間はすぐ終え、走っている間に入った新しい緑の版は先行版の終了時（成功時は `rearm`、失敗・取り消しでやり直さずに終わるときは `evaluation-release-retry`）からゲートを起こし直して拾う。前の先行版が終わっていて間隔だけ未経過のときは、上限（35 分）以内の残りを ubuntu-latest 1 台で待って再判定し、待ちの間に入った版もまとめて拾う（concurrency で待ちは重ならない）。出荷物に変更があれば自動で起動する（止めるのは `PLEIAD_AUTO_BETA=off`）。「既に起こした版」は、前の自動の先行版が実際に出した版（dispatch の入力の sha）で比べる。`Evaluation release` の `run-name`（`Evaluation release <入力の sha>`）に載せ、判定（`releasedShaOf`）が display_title から読む。run の `head_sha` は dispatch した時の main の先端で、出した版と違うことがある（ゲートが版を決めてから dispatch するまでに main が進むと、head_sha だけが新しい版になり、その新しい版が取り残される）ので使わない。
- 生成物（元から作り直した結果を、置いてあるファイルと比べる検査。デザイントークン・モバイルのアイコン・操作の一覧・指示文の写しなど）は、PR と merge queue（`test.yml` の `decision-ledger`）で毎回確かめる。新しい生成物の検査を足したら、その suite を `decision-ledger` の `Check generated files are in sync` の suite 名に足し、suite に `export const traits = ['snapshot']`（本文が `UPDATE_*` や `.generated.*` を指していれば自動）を付ける。
- 緑の版は、merge_group の `test.yml` の run が成功し、最新の attempt の job が全統合試験の組と `test-summary` まで成功した実行で決まる（`scripts/verified-main.mjs`）。単体試験の matrix は、現在の形または直前の形のどちらかについて全 shard の job 名がそろって成功したときだけ緑にする（一部だけや未知の形は緑にしない。matrix を変えるときは、切り替わり前の形を残す）。先行版は main の最新の緑の版からだけ出し、公開では試験を流し直さずこの結果を使う。

## 公開が止まったとき

- 新しいデスクトップ先行版で試験が始まらない場合は、前回の公開から出荷物に変更があるか確認する。自動の先行版が出ないときは、main の先端が merge queue の全統合試験を通っているか（`Evaluation release gate` の run のまとめ）、`PLEIAD_AUTO_BETA` が `off` でないか、前の自動の先行版から 30 分経ったかを見る。落ちた PR はチェックの落ちた job を直してキューに入れ直す（PR にも落ちた job と suite を 1 回コメントする）。
- 試験が失敗したら配布の実行記録を調べる。一時的な障害なら対象を確かめて再実行し、コードの問題なら修正版でやり直す。
- タグの参照先が違う場合は付け替えずに止める。公開中に失敗した場合は、再実行の前に配布先で公開状況を確認する。
