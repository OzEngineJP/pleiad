# Google Play の申請の資料

Android 版を Google Play に出すときに Play Console へ入れるものの下書き。流れと Play Console での手順は [android-releases.md](../android-releases.md)「Google Play」、決定は [ADR 0142](../adr/0142-android-play-distribution.md)。

| ファイル | 中身 |
|---|---|
| [listing.md](listing.md) | ストアの掲載文（アプリ名・短い説明・詳しい説明。日本語と英語）・画像・そのほかの欄 |
| [foreground-service.md](foreground-service.md) | Android の前面サービスと通知の動作 |
| [content-rating.md](content-rating.md) | コンテンツのレーティング・ターゲット層・そのほかの申告の回答案 |
| [icon-512.png](icon-512.png) | アプリのアイコン 512×512（`mobile/scripts/generate-icons.mjs` の書き出し。手で替えない） |

プライバシーポリシーは [Pleiad のサイト](https://pleiad.dev/privacy/) にある。
