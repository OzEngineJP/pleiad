# PC 版の公開に必要な全統合試験

`Evaluation release` は新しい先行版・既存タグ・正式版・α のいずれも、配布するコミットを `source` で一度だけ確定する。新しい先行版は main からの手動実行時点の `github.sha` を使う。最後の公開から出荷物に差がなければ、試験もビルドも始めない。

`integration` は `.github/workflows/test.yml` に確定した40桁のコミット識別子を `source_sha` として渡して一度だけ呼ぶ。権限は `contents: read` に限り、秘密は渡さない。全統合試験と集計が成功し、出力の `verified_sha` が配布対象と一致する場合だけ公開に進める。取り込み時の `merge_group`、親のコミット、タグの push、部分試験の結果は代用できない。

ビルドは試験と並行して行う。`publish` は各ビルドと起動確認の結果を待ち、配布物に記録したコミットも照合する。[配布の手順](desktop-releases.md)を参照。
