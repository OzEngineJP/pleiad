# 共通の画面枠に機能を組み込む

デスクトップとブラウザーの枠は `web/ui/frame/AppFrame.tsx` の `AppFrame` が描画する。組み立て側は React で書いた一覧または本文を登録する。通信と状態管理には [React 移行計画](migrations/react/migration-plan.md) の共有ストアと通信層を使う。

## アイコン列・一覧・本文

画面を組み立てるモジュールから `registerAppArea` を呼ぶ。`id` は小文字の英字で始め、小文字の英数字とハイフンを使う。`chats`、`channels`、`pages` は既定の項目を差し替える。`List` と `Body` は個別に指定できる。会話と bot の一覧を移行する場合は、対応する `id` に `List` を渡す。

```tsx
import { registerAppArea } from './ui/entry';

const unregister = registerAppArea({
  id: 'pages',
  label: t('app.frame.pages'),
  icon: <PagesIcon />,
  List: PageTree,
  Body: PageView,
});
```

登録は画面枠がマウントされた後、初回のルート復元より前に行う。`web/client.mjs` の `setupFrame` 直後が登録位置の例になる。JavaScript の組み立て側は `web/generated/react.mjs` を経由する。登録解除には返された関数を使う。

一覧と本文は `FrameSectionProps` の `path`、`active`、`navigate(path)`、`closeList()` を受け取る。行から対象を選ぶときは `navigate([id])` を呼び、続けて `closeList()` を呼ぶと狭い画面で本文へ戻る。枠は一覧区画に高さを渡し、一覧側がスクロール領域を描画する。非表示の区画はアンマウントされるため、保持する検索条件やスクロール位置は担当のストアに置く。

## 設定

`registerAppSetting({ id, label, group, Body, requiresPlus })` で設定本文を登録する。`group` は `profile`、`account`、`consumption`、`organization`、`connections`、`application`、`operator` のいずれか。`organization` と `billing` の本文を登録すると、既定の Plus へのリンクが担当の本文に切り替わる。独自の Plus 専用項目は `requiresPlus: true` を指定する。

## URL と履歴

画面枠は `#pleiad/<area>/<path…>` を使い、区切りごとに URL エンコードする。既存のパスとクエリは保持する。対象の例は `#pleiad/pages/doc-123`、`#pleiad/chats/session-id`、`#pleiad/channels/channel/channel-id/thread-id`、`#pleiad/account/organization/members`。初回表示は現在の履歴項目を使う。操作による移動を追加し、ブラウザーの戻る・進むから対応する区画を復元する。

既存の会話と bot への移動は `web/frame-bridge.mjs` が `web/view-address.mjs` を介して接続する。React 移行で選択処理が共有ストアに移った段階で、組み立て側の `getNativeView` を新しい選択処理に接続する。
