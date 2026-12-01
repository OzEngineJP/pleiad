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

### Plus が配る画面の設定の契約

ブラウザー版では、Plus が配る固定版の目録 `manifest.settings = { contract: 1, components, body }` の `body`（`/_app/releases/<release>/<body>`）が、設定の項目と本文を持つ。`body` は組織・請求の `mountOrganization` / `mountBilling` に加えて次の 2 つを公開する。`web/plus-settings-contract.mjs` が読み込んで検査し（同じオリジンの `/_app/releases/<64 桁の 16 進>/` の下だけ。ID・重複・グループが合わない項目は捨てる）、`web/client-wire/frame.mjs` が枠の開始前に項目を `registerAppSetting` で登録する。

```js
// 左の列に出す項目。session は GET /session の応答（account）、tenant は開いているワークスペース（無ければ null）。
export function settingsEntries({ session, tenant, locale }) // -> [{ id, group: 'plus' | 'operator', label, sub?, tenantId? }]
// 1 項目の本文を root に描く。戻り値は後始末の関数（任意）。
export function mountSettingsEntry(id, root, ctx)
// ctx = { session, tenantId, signal, theme, close(), openExternal(url), signOut(), changed(), profileChanged({ displayName }) }
```

- `id` は `^(plus|operator)-[a-z0-9-]+$`。`group` と頭が合うこと。左の列は「Pleiad Plus」「運営者」「アプリ」の 3 つのまとまりで、運営者のまとまりは項目が無ければ見出しごと出さない。運営者の画面の中身は Pleiad のリポジトリに置かず、Plus の `body` が描く。
- `signal` は項目を離れるとき abort される。`close` は「会話に戻る」。`openExternal` は本当に外へ出る行（Google アカウント管理・退会・請求の戻り先など）に使い、http(s) だけを開く。`signOut` は `POST /session/logout` から戻り先へ移る。`changed` は今は何もしない。
- `profileChanged({ displayName })` は、利用者が自分の表示名を変えて保存できた（`PATCH /session/profile` が成功した）あとに本文が呼ぶ。古い Pleiad には無いので、本文は `ctx.profileChanged?.(…)` で呼ぶ。`displayName` は文字列を trim して 1〜40 文字（サロゲートペアは 1 文字）のものだけ受け取り、それ以外は捨てる（`web/plus-profile.mjs`）。受け取ると `GET /session` を読み直さずに、枠の `plus.displayName` を変え、アイコン列のアカウントの丸（頭文字）と名前（`aria-label`・`title`）がすぐ新しい名前になる。名前が無い（古い Plus の応答に `displayName` が無い・捨てた）ときは今までどおりメール。メニューの見出しはメールのまま。`ctx.session`（`session.account`）の `displayName` も書き換えるので、ページのコメントの自分の作者名（`web/ui/data/plus-workspace.mjs` の `identity`）とワークスペース切り替えの個人の頭文字は、次に読むときから新しい名前になる。ほかの人の行（Plus の `authorName`）と保存済みの行は書き換えない。
- 契約が無い・合わない（`api.settings` / `appApi.settings` が 1 でない、上の 2 つが無い古い固定版、読み込みの失敗）ときは、今までどおり固定の「Pleiad Plus」のページを出し、組織・請求は別の画面へ移る。
- 契約があるとき、`/settings/organization|billing`（`?tenant=<id>`）で起動すると、対応する項目を枠の中で開いて URL を `/` に置き換える。請求は ID（個人は `plus-billing`、組織は `plus-organization-billing`）をワークスペースの種類で選ぶ。
- 契約があるとき、設定の左の列の「ストレージ」は Plus が返す項目 `plus-storage` で、Pleiad は決め打ちの行を足さない。項目は「使用量」の後・「組織」の前に出る（`settingsEntries` が `session.storageEnabled` の真のときだけ返す。tenantId は今開いているワークスペース。ゲストの役割か、所属に無いときは個人のワークスペース）。`/settings/storage`（`?tenant=<id>`。組織・請求と同じ問い合わせ `tenant`・`theme`・`return`・`navigation`、`tenant` 必須）で起動すると `plus-storage` を枠の中で開いて URL を `/` に置き換える（組織・請求と同じ場所・同じ問い合わせの検査）。`plus-storage` が登録されていなければ開かず、いつもの最初の画面になる。ページ・チャットの上の帯の［ストレージを管理］も、`plus-storage` が登録されていれば枠の中で同じ項目を開く（ページ移動なし）。
- 契約が無い起動（デスクトップ・古い固定版）の固定の「Pleiad Plus」のページには、［ストレージ］の行を出してよい。条件は Plus の `GET /session` の account の `storageEnabled: true`（Plus が返さない古い版・真でないときは出さない。デスクトップは `GET /v1/account` の同じ欄）と、ゲスト以外のワークスペースがあること。オーナー・管理者に限らず、ゲスト以外の全員に出す。行は `/settings/storage?tenant=<id>` を開く。
- `/settings/account` は `plus-account`、`/settings/operator/<節>` は `operator-<節>` を開いて URL を `/` に置き換える（`account.pleiad.dev` の `/account`・`/admin` の古い URL の転送先）。`<節>` は `settingsEntries` が返した `operator-<節>` の項目の ID から決まり、Pleiad は節の名前を持たない（URL の形は `[a-z0-9-]+` だけを見る）。組織の指定は要らず、問い合わせは `theme` だけ。それ以外の問い合わせが付く・その ID の項目が登録されていない（運営者でない人・古い固定版・Plus が出していない節）ときは開かず、いつもの最初の画面になる。

### ログインの入口（Plus のブラウザー版）

`<meta name="pleiad-plus-startup">` がある起動（`app.plusBrowser`）だけ、通常の画面を組む前に `web/plus-entrance.mjs`（画面は `web/ui/frame/PlusEntrance.tsx`、文言は `plusEntrance.*`）が走る。デスクトップとほかの起動は変わらない。`GET /session` と固定版の目録を `loadSession({ quiet: true })` で読み、ログイン済みならそのまま通常の画面を始める。401 のときの行き先は次の 3 つで、旧画面（Plus の `services/api/web/shell/app.mjs`）と同じ順。

1. URL の `#` に `code` / `state` がある（ログインから戻った）→ `#` を消して `POST /session/exchange { code, state }`。応答の `X-Pleiad-Return`（同じオリジンの相対パス）があれば `location.replace`。無いときは、いま居る URL が入口の URL（`/`・`/settings/…`）ならその場で続け、そうでなければ（`/auth/browser/callback`）`/` へ置き換える。引き換えが 401 でも、黙ってのログインは繰り返さない（`#` が付いて来た印）。
2. それ以外 → 黙ってのログイン `POST /session/login { passive: true, returnTo }` を 1 回だけ試し、返った `redirect` へ `location.replace`。アカウント側のログインが残っていれば画面を出さずに戻る。204（ログアウトの印）や失敗なら 3 へ。1 分のうちは 2 度目を試さない（sessionStorage `pleiad.plus.passive`。`#login=required` の `#` も同じく試さない印）。
3. それ以外 → 「Pleiad Plus にログイン」とボタンの画面。ボタンは `POST /session/login { tenantId?, returnTo, switchAccount }` から返った `redirect` へ `location.assign`。

失敗の表示は旧画面の文言のまま: 招待制（403 `not_plus` / `account_disabled`。ボタン無し）・組織の席が無い（メッセージ `seat_limit`）・そのほかの失敗・期限切れ（読み直し `pleiad.plus.relogin` の直後）。設定のリンク（`/settings/organization|billing|storage?tenant=`）は `GET /session/navigation?path=` で権限を確かめ、`account_mismatch`（別アカウント。ボタンは `switchAccount: true`）・`sso_required`（組織の認証。ボタンは `tenantId` 付き）・それ以外の権限なしを、「アプリに戻る」付きで出す。招待のリンク（`/?tenant=<uuid>`。設定の URL と `page` 付きでは使わない）は、ログアウト中か、まだ入っていない組織なら、`tenantId` 付きのログインの画面を出す。

`returnTo` は Plus の `appReturn` と同じ規則で、`/`（`tenant`・`workspace`・`page`・`view` だけ）か `/settings/organization|billing|storage`（`tenant` 必須、`theme`・`return`・`navigation` だけ）か `/settings/account`・`/settings/operator/<節>`（`theme` だけ）。設定の URL・`workspace`・`page` を持つ入口はその URL、それ以外は `/`。`/legacy` は使わない。アカウント・運営者の URL は、組織・請求と違って権限を Plus に問い合わせる相手がいないので `GET /session/navigation` を呼ばず、招待のリンク（`?tenant=`）にも使わない。

ログインの期限が切れた固定版（`web/transport.mjs` の 401 → 1 分に 1 回の読み直し）も、読み直しで同じ入口に戻り、黙って入り直す。読み直したあとも 401（passive が失敗した）なら、`pleiad.plus.passive` の印で繰り返さず、「期限切れ」の画面で止まる。

**Plus 側の前提**（Plus の `rollout.json` の `retireLegacy` が true のとき）: ログインしていない人にも、固定版の入口の HTML（`<meta name="pleiad-plus-startup">` 付き）を `/`・`/settings/*`・`/auth/browser/callback`・`?tenant=` のリンクで返す。`/legacy` は 303 で `/`。`/session` の 401、`/session/login`、`/session/exchange` の形は変えない。`retireLegacy` が false の間は、Plus は今までどおり旧画面を配り、この入口は動かない。

## URL と履歴

画面枠は `#pleiad/<area>/<path…>` を使い、区切りごとに URL エンコードする。既存のパスとクエリは保持する。対象の例は `#pleiad/pages/doc-123`、`#pleiad/chats/session-id`、`#pleiad/channels/channel/channel-id/thread-id`、`#pleiad/account/organization/members`。初回表示は現在の履歴項目を使う。操作による移動を追加し、ブラウザーの戻る・進むから対応する区画を復元する。

既存の会話と bot への移動は `web/frame-bridge.mjs` が `web/view-address.mjs` を介して接続する。React 移行で選択処理が共有ストアに移った段階で、組み立て側の `getNativeView` を新しい選択処理に接続する。
