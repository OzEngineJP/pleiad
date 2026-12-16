# 公開前の全統合試験

[デスクトップ](desktop-releases.md)・[Android](android-releases.md)・[TestFlight](ios.md) の配布では、配布対象のコミットで全統合試験と集計が成功したことを確認する。取り込み時の検査や署名済みのビルドだけでは公開しない。

## main の全統合試験

- main に入った後、`Main integration gate`（main への push・`*/15` の cron・`Main integration` の最後の job が結果によらず起こす dispatch で起動する軽い判定）が、main の先端の全統合試験（`Main integration`）を 1 本ずつ起こす。走っている間に入った変更は次の 1 本にまとまる。
- 始める間隔は最短 30 分。変数 `PLEIAD_MAIN_INTEGRATION_INTERVAL_MINUTES` で変える（0 で間隔なし）。待ちは job の中で sleep せず、次の判定に任せる。間隔は、走っている run に重ねて始めないためのもの。前の run が終わっていて、main の先端がその run の版より新しい（GitHub の compare が `ahead`）ときは、間隔を待たずにすぐ始める。比べられないときだけ、間隔を待つ。
- 赤になったら、その run のまとめに、前に緑だった版の後に入った PR（番号・題）を原因の候補として書き、その各 PR（新しい方から 20 件まで）に、落ちた suite の名前と run の URL を 1 回だけコメントする。同じ run・同じ赤の間（前に緑だった版が同じ）は、同じ PR に二度書かない。前に緑だった版が分からないときは書かない。自動の revert はしない。
- 生成物（元から作り直した結果を、置いてあるファイルと比べる検査。デザイントークン・モバイルのアイコン・操作の一覧・指示文の写しなど）は、PR と merge queue の速い検査（`test.yml` の `decision-ledger`）で毎回確かめる。新しい生成物の検査を足したら、その suite を `decision-ledger` の `Check generated files are in sync` の suite 名に足し、suite に `export const traits = ['snapshot']`（本文が `UPDATE_*` や `.generated.*` を指していれば自動）を付ける。
- 緑の版は `verified` job が成功した `Main integration` の実行で決まる。先行版は main の最新の緑の版からだけ出し、公開では試験を流し直さずこの結果を使う。出荷物に変更があれば自動で起動する（止めるのは `PLEIAD_AUTO_BETA=off`）。

## 公開が止まったとき

- 新しいデスクトップ先行版で試験が始まらない場合は、前回の公開から出荷物に変更があるか確認する。自動の先行版が出ないときは、`Main integration` が緑か（赤なら run のまとめの候補を直す）、`PLEIAD_AUTO_BETA` が `off` でないかを見る。
- 試験が失敗したら配布の実行記録を調べる。一時的な障害なら対象を確かめて再実行し、コードの問題なら修正版でやり直す。
- タグの参照先が違う場合は付け替えずに止める。公開中に失敗した場合は、再実行の前に配布先で公開状況を確認する。
