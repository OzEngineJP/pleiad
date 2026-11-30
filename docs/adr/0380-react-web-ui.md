# 0380 画面を React に段階的に移す

- 状態: 承認（2026-11-30）

## 状況

Pleiad の画面はブラウザーが直接読む ECMAScript モジュールで、ビルド工程を持たない。`web/client.mjs` は約 12,200 行あり、描画・状態・ホスト通信が混在する。調査時点の画面は 318 モジュールで、`cmd()` の直接呼び出しは 62 ファイル・455 か所だった。チャットと bot の切り替え、状態変更、会話の読み込みで画面が固まる。

2026-11-28 に、画面の部品・画面側のデータ層・ホストの操作 API を三層に分ける設計が承認された。段 2a の `web/session-store.mjs` を起点に、保留した段 2b〜2d の新規作成・送信・状態と作業フォルダーの変更を見直す。2026-11-30 に利用者は React への移行を決め、既存コードで確認できる待ちをもとに進めるよう指示した。 [ADR 0375](0375-session-open-store.md)

## 決定

1. `web/` の画面を React 19 に機能単位で移し、Vite で静的ファイルを生成する。ビルドせず外部の画面ライブラリを足さない方針を置き換える。Markdown の解析・描画・安全化は既存の決定を引き継ぐ。既存の要素に `createRoot` で取り付け、移した描画・イベント登録・状態の写しは同じ段で外す。 [Pleiad 設計書](../design.md) [ADR 0292](0292-markdown-structure-shared.md) [React createRoot](https://react.dev/reference/react-dom/client/createRoot)
2. 承認済みの三層は、表示部品と組み立て役、画面側のデータ層、ホストの操作 API に対応させる。表示部品は `props` と操作のコールバックでつなぎ、組み立て役とカスタムフックが画面側のデータ層を使う。データ層は同期・操作・問い合わせを受け持つ。ブラウザー側の通信モジュールが `cmd()` と受信イベントを一か所に包み、データ層と起動時の配線から使う。
3. ホスト由来のデータは受け取り方で持ち主を分ける。会話一覧・履歴・送信待ち・実行中・設定の確定値は既存の同期処理から Zustand の `zustand/vanilla` の `createStore` へ書く。旧コードも React も同じストアを使い、React は `useStore` のセレクターで必要な値だけ購読する。モデルなどの候補、使用量、Git の確認など、要求に応じて読む値は TanStack Query が同じキーで要求とキャッシュを共有し、通知で影響範囲だけ無効化する。画面の開閉や入力は部品の `useState`・`useReducer` で持ち、変化するデータを Context に載せず、導ける値は保存しない。 [Zustand createStore](https://zustand.docs.pmnd.rs/reference/apis/create-store) [Zustand useStore](https://zustand.docs.pmnd.rs/reference/hooks/use-store) [TanStack Query Keys](https://tanstack.com/query/latest/docs/framework/react/guides/query-keys) [Caching Examples](https://tanstack.com/query/latest/docs/framework/react/guides/caching) [Query Invalidation](https://tanstack.com/query/latest/docs/framework/react/guides/query-invalidation) [React Choosing the State Structure](https://react.dev/learn/choosing-the-state-structure) [React useContext](https://react.dev/reference/react/useContext)
4. 同期データの保存操作は Zustand の共通関数で、対象の仮変更、保存中、確定、拒否時の取り消しを管理する。応答とイベントはホストの比較可能な版で照合し、通常操作は対象の差分だけで反映する。`useOptimistic` は部品内で完結する表示を Actions で仮変更する場合に限る。外部ストアの書き込みと確定順は React の Actions に委ねず、`useTransition` は React 内で後回しにできる描画に使う。 [React useOptimistic](https://react.dev/reference/react/useOptimistic) [React useTransition](https://react.dev/reference/react/useTransition) [React useSyncExternalStore](https://react.dev/reference/react/useSyncExternalStore)
5. ボタン・入力・メニュー・ダイアログ、150 ms を超えた待ちの骨組み、空と失敗の表示を共通化する。会話・履歴や切り替えの多い問い合わせは状態を明示して共通部品で表示する。React の `Suspense` と TanStack Query の `useSuspenseQuery` は組み合わせられる。対象が確定した独立の補助画面に限り、同じ遅延表示を `fallback` に置いて使える。動きは CSS の `transform`・`opacity` とし、行の出入りや並び替えにも初期段は Motion を加えない。 [React Suspense](https://react.dev/reference/react/Suspense) [TanStack Query Suspense](https://tanstack.com/query/latest/docs/framework/react/guides/suspense) [useSuspenseQuery](https://tanstack.com/query/latest/docs/framework/react/reference/functions/useSuspenseQuery) [Pleiad デザインシステム](../design-system.md)
6. サイドバーは TanStack Virtual で表示範囲とその前後の行を描く。ADR 0260 の決定どおり、開いた区画の全行へ通常スクロールで到達できるようにする。React Compiler は初期移行に入れず、購読範囲・参照の安定・描画する行数を先に整える。残る再描画は計測し、必要な境界で `memo` を使い、Compiler は効果を測れる段で評価する。 [ADR 0260](0260-sidebar-show-all-rows.md) [TanStack Virtual Virtualizer](https://tanstack.com/virtual/latest/docs/api/virtualizer) [React Compiler](https://react.dev/learn/react-compiler/introduction) [React memo](https://react.dev/reference/react/memo)
7. 継続的インテグレーション（CI）は、ESLint で共通部品の迂回と通信への直接依存を検査し、既存違反を減らす方向にだけ基準表を更新する。実画面の試験ではチャットと bot の切り替え・状態変更・会話を開く操作を確認する。 [eslint-plugin-react react/forbid-elements](https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/forbid-elements.md) [ESLint no-restricted-imports](https://eslint.org/docs/latest/rules/no-restricted-imports)
   画面の性能比較の自動実行は毎晩とする（2026-11-30 決定）。各段の性能目標は合流時の手元の計測と毎晩の結果で確認し、push・プルリクエスト・ベータの公開判定には機能検査を使う。
8. Vite が JSX をビルド時に変換し、現行の Node.js ホストが配信する `web/` に生成物を組み込む。コンテンツセキュリティポリシー（CSP）を保ち、Electron、スマホのアプリ内ブラウザー（WebView）、Pleiad Plus のブラウザーが既存経路で同じ画面を受け取る。開発時も試験用ホストの同じオリジンから `/ws` につなぐ。翻訳は既存の i18next を使う。 [Vite Building for Production](https://vite.dev/guide/build.html) [Vite Backend Integration](https://vite.dev/guide/backend-integration.html) [ADR 0377](0377-browser-remote-static-bundle.md)

## 理由

React は入力や選択を即時に反映しつつ、後続の重い描画を `useTransition`・`useDeferredValue` で後回しにできる。外部ストアの更新や同期的な整形処理を速くする手段とは別なので、操作ごとに停止箇所を測る。React の生態系から問い合わせ・長い一覧・画面試験の道具を選べる。将来ネイティブ画面が必要になったときも、ブラウザー固有の通信と分けた状態・操作・取得条件を共有できる。 [React useTransition](https://react.dev/reference/react/useTransition) [React useDeferredValue](https://react.dev/reference/react/useDeferredValue) [React useSyncExternalStore](https://react.dev/reference/react/useSyncExternalStore)

画面の新しい React 部品とカスタムフックには TypeScript（`.tsx`・`.ts`）を使う。部品の入力と操作、表示状態の分岐を型で検査できる範囲から始める。既存の同期・通信・共有モジュールと Zustand のストアは `.mjs` と JSDoc を使い、境界の実データは現行の Zod 定義で検査する。Vite の変換に加え、React の範囲だけ `tsc --noEmit` を実行する。318 本の一括変換やホストの TypeScript 化を工程に加える費用を避けられる。 [React Using TypeScript](https://react.dev/learn/typescript)

試験は既存の `tests/run.mjs` の流儀を活かす。ストアと同期は既存の実行器を使い、構文検査は同じ実行器から ESLint を起動する。部品だけ Vite と変換を共有できる Vitest と React Testing Library で検証し、描画時間と端末の操作は既存のブラウザー試験に載せる。 [Vitest Getting Started](https://vitest.dev/guide/) [React Testing Library](https://testing-library.com/docs/react-testing-library/intro/)

### 採らなかった案

| 案 | 理由 |
| --- | --- |
| Vue 3・Pinia | 段階移行と部品化は可能。今回は入力優先の描画制御と、問い合わせ・一覧・試験の道具、将来ネイティブ環境に状態層を共有する選択肢を理由に React を選ぶ。 |
| Next.js・Nuxt.js | アプリケーションサーバーを重ねると常駐の WebSocket ホストと配信・認証が重なり、リモート中継に往復が増える。静的出力でも、既存画面に部品を一つずつ差し込む用途にはフレームワーク全体の配線が増える。 |
| React Native へ移し Electron を廃止する | `desktop/` 直下に 44 本のデスクトップ用モジュールがあり、周辺を含めて 1 万行規模で、コンピューター操作、Chrome の橋渡し、署名付き自動更新、常駐、鍵の保管、通知、MSIX 配布を支える。スマホには Capacitor と Swift・Kotlin の既存 WebView があり、Plus のブラウザーにも Web 画面が要る。ネイティブ画面を別配布すると、ホストの版に合う画面を全端末に配る仕組みに端末ごとのストア審査と版ずれが加わる。 |
| Redux Toolkit | リデューサーと操作の規約を揃えやすい。既存の版・差分の同期を移す範囲では、操作の共通関数と Zustand の外部ストアで足り、同期の配線を二重に設計せずに済む。 |
| Jotai | 小さい状態ごとの購読に向く。今回は複数項目の差分を一度に適用し、旧コードからも同じ更新を読むため、対象をまとめて扱える外部ストアを選ぶ。 |
| MobX | 依存を自動追跡できる。版・操作 ID・行の参照がどこで変わるかを明示し、現行の差分処理と照合しやすい購読モデルを選ぶ。 |
| Tailwind CSS | 共通部品の整備と CSS の書き換えが重なる。`web/tokens.css`、デザインシステム、`tests/lint-design.mjs` を使い、導入は Issue #249 で扱う。 |
| 別の翻訳ライブラリ | 辞書、言語変更、翻訳キーの検査を二重に持つ費用がかかる。 |
| 一度に全面を書き換える | 性能または互換性が崩れた箇所を区別しにくく、機能単位の公開と切り戻しが難しくなる。 |

## 影響

移行は会話を開く操作から始め、履歴待ち中に下書きが書けるようにする。次に、起動時の会話一覧とスレッド索引の合流待ち、Channels へ入る際の bot 設定待ちを外す。結果の試験で最初に移行前の値を記録し、各段を直前の版と比較する。配布工程と CI に画面ビルドを加え、`web/client.mjs` は最終的に起動と接続の配線に縮める。現行のホスト操作 API とデータ形式を使い、差分を確定できない操作は切り替えを保留する。 [移行計画](../migrations/react/migration-plan.md)
