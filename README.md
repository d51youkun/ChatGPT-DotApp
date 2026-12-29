# カイリュー 1.0.0

ChatGPTのDot「カイリュー」と作業するための、一人用の日本語タスク箱です。タスクを書いておくと、ChatGPTでDotがMCPツールを呼んだ際に依頼を取得し、同じタスクに進捗・質問・結果を投稿します。

- iPad・iPhone・Chromebookで利用できるPWAと、iPad専用のIPAビルドを収録しています。IPAは同じHTTPSのタスク箱に接続します。
- タスク・履歴・既読位置・画像設定・WebログインはCloudflare D1に保存します。KVにはCloudflareのOAuthライブラリが管理するMCPの認可情報のみを保存します。
- 左の一覧でタスクを切り替え、右のスレッドで依頼と結果を読みます。ピン留め・確認待ち・作業中・未着手・完了・アーカイブに分類され、メインは最上部に固定されます。
- メイン以外のタイトルは最初の依頼の先頭行から作成します。分岐時は入力した要約と新しい依頼で独立したタスクを作ります。
- メッセージと状態はサーバーに同期されます。下書きは端末・ブラウザー・タスクごとに保存されます。共有端末では画面の「ログアウト」で下書きも消去されます。
- 送信はボタンまたは **⌘+Enter** です。表示中だけ約5秒間隔で差分の有無を調べます。通信失敗時は最大60秒に間隔を広げます。作業を始めるにはChatGPTでDotにタスク箱を確認するよう指示してください。

## ローカル起動

Node.js 24以上が必要です。

```sh
npm ci
npm run setup
npm run dev
```

[http://127.0.0.1:3000](http://127.0.0.1:3000) を開きます。初回の合言葉はリポジトリ対象外の `.local/local-login.txt` にあります。ローカルのD1・KVは `.local/state` に保存されます。

```sh
npm test
npx playwright install chromium
npm run test:browser
```

テストは毎回独立したローカルD1を起動します。MCP SDKによる検証では、ループバック専用の一時クライアントを登録し、PKCE・同意・トークン交換を通して7ツールを実行します。ブラウザーテストのスクリーンショットは `.local/screenshots/` に出力します。実機のiPadOSで同じ検証を行う場合は、HTTPSでデプロイしたURLをSafariまたはIPAから開きます。

## Cloudflareへのデプロイ

CloudflareのWorkers Free、D1、OAuth専用KVを使います。独自ドメインは不要です。Cloudflareの自分のアカウントで、Workersのサブドメインを設定できることを確認してください。既存の環境へ更新する場合は、同じD1・KVのIDを使います。

```sh
npm ci
npx cf auth login
npx cf d1 create --name kairyu-dot
npx cf kv namespaces create --title kairyu-dot-oauth
```

表示されたIDとHTTPSのURLを設定してからビルドします。URL末尾のスラッシュは省いてください。

```sh
export KAIRYU_D1_ID='<D1のuuid>'
export KAIRYU_OAUTH_KV_ID='<KVのid>'
export KAIRYU_APP_ORIGIN='https://kairyu-dot-app.<サブドメイン>.workers.dev'
npx cf d1 migrations apply "$KAIRYU_D1_ID" --dir migrations
npm run setup -- --production
npm run build
npx cf build
npx cf deploy --prebuilt --no-provision --secrets-file .local/production.json
```

初回の合言葉は `.local/production-login.txt` で確認し、パスワード管理アプリへ登録します。この初期設定ファイルは非公開です。すでに本番環境で認証を設定済みの場合は、デプロイ時に既存の合言葉の設定を維持してください。ローテーションする場合は、新しい十分に長い乱数の合言葉から `OWNER_KEY_HASH` を生成し、Workerのシークレットを更新します。既存のWebセッションとMCP連携は再認証が必要になります。

| 分類 | 名前 | 用途 |
| --- | --- | --- |
| Workerシークレット | `OWNER_KEY_HASH` | アプリ専用の192ビット乱数の合言葉のSHA-256。設定コマンドが生成 |
| ローカル・CIのみ、使用時 | `CLOUDFLARE_API_TOKEN` | `cf auth login` の代わり。対象アカウントのWorkers・D1・KV管理に絞る |
| デプロイ設定 | `KAIRYU_APP_ORIGIN` / `KAIRYU_D1_ID` / `KAIRYU_OAUTH_KV_ID` | HTTPSオリジンとリソースID |
| GitHub Secrets、実機署名時 | `IOS_CERTIFICATE_P12_BASE64` / `IOS_CERTIFICATE_PASSWORD` / `IOS_PROVISIONING_PROFILE_BASE64` | Apple Development 証明書と対象iPadを登録した開発用プロファイル |
| GitHub Variables、実機署名時 | `IOS_TEAM_ID` / `IOS_BUNDLE_ID` | AppleのチームIDとApp IDに対応するBundle ID |
| GitHub Secret、画像差し替え時 | `IOS_CUSTOM_ICON_PNG_BASE64` | IPA用のカスタム画像。GitHubのシークレット上限を超える場合は非公開リポジトリ内のアセットを置換 |

Workers Freeの上限はCloudflareのダッシュボードで確認できます。タブを閉じるか背景に回すとポーリングは止まります。通常の差分チェックはD1の単一行を読み、状態や履歴が変わったときに画面のデータを取得します。同じD1でバックアップや再デプロイができます。 [Cloudflare Workersの制限](https://developers.cloudflare.com/workers/platform/limits/) · [D1のバックアップ](https://developers.cloudflare.com/d1/reference/time-travel/)

## ブラウザーとiPadアプリ

- Safariの共有メニューで **ホーム画面に追加**、ChromebookではChromeのアプリをインストールする操作から追加します。PWAを使用するにはネット接続が必要です。
- 個人端末では初回に合言葉を入力すると、同じアプリ・ブラウザーでログインを最長180日保持します。Cookieの消去、期限切れ、合言葉の変更後は再認証が必要です。
- 別の端末やIPAを追加するときは、ログイン済み画面の「設定 → 別の端末を追加するコードを発行」でコードを取得し、新しい端末の「使い切りコードでログイン」に入力します。コードは10分・1回限りです。
- 共有Chromebookでは「この端末でログインを保持」を外してください。セッションCookieとサーバー上の最長12時間の期限を使います。使用後は画面からログアウトできます。
- 設定で、スレッドのカイリュー画像とPWAのアプリアイコンを別々にアップロードできます。アカウントのDot既定画像を取得する公式手段は未確認です。画像ファイルを持っている場合は設定から指定できます。画像が未設定の場合は文字の「カ」が表示されます。すでに配置したホーム画面のアイコンは、OSによって追加し直す必要があります。

## iPad IPAをGitHub Actionsでビルド

1. 公開を許可済みの `d51youkun/ChatGPT-DotApp` リポジトリにpushし、**Actions → iPad IPA** を開きます。
2. **Run workflow** で実行します。標準の成果物は `Kairyu-1.0.0-unsigned.ipa` です。macOS上でデバイス向けにコンパイルしてIPAに梱包します。iPadに直接インストールするには署名済みIPAが必要です。
3. 実機用は、利用できるAppleの開発用証明書と対象iPadを含む一致したプロビジョニングプロファイルを準備し、上記のGitHub SecretsとVariablesを登録します。ワークフローで **iPad実機用に開発署名する** にチェックを入れると、署名済みの `Kairyu-1.0.0-signed.ipa` が生成されます。インストールは登録端末で、Apple ConfiguratorなどAppleの開発配布手順に従います。
4. 標準の接続先は `https://kairyu-dot-app.by-youhei.workers.dev` です。別のデプロイを使う場合は、アプリの「接続先の設定」からHTTPSのルートURLを保存します。最初のログインには合言葉または端末追加コードを使用します。

IPAのホーム画面アイコンはiPadOSが署名済みバンドルから表示します。変える場合は、余白込みの正方形画像を `ios/Kairyu/Assets.xcassets/AppIcon.appiconset/AppIcon.png` に置き換えるか、リポジトリのGitHub SecretにPNGを登録して再ビルドします。アプリ内でアップロードしたPWAアイコンはWeb版のホーム画面用です。PWAの利用にはAppleの開発署名や支払い情報は不要です。 [Appleの開発配布](https://developer.apple.com/documentation/xcode/distributing-your-app-to-registered-devices)

## 認証とChatGPTワークスペース

このPWAからChatGPTアカウントへサインインするための公式の外部サイト向けID連携は未確認です。Appleサインインで利用中のChatGPTアカウントやiCloudアドレスとは独立した、アプリ専用の合言葉を使用します。電話番号・支払い情報・Googleログインをアプリの認証に使いません。

MCPはCloudflareのOAuth ProviderでOAuth 2.1の認可コードフローとPKCE（S256）を利用します。本番ではChatGPTの公式CIMDと公開メタデータに掲載された固定コールバックを許可し、ブラウザーでタスク箱の読み書きを許可した利用者にだけ発行します。トークンはこの `/mcp` リソース、`tasks:manage` スコープ、唯一の所有者に結び付きます。MCPにChatGPTの会話やアカウント認証情報を渡す設計ではありません。Webセッションがある同一ブラウザーの同意画面では合言葉を再入力せず承認できます。アクセストークンは1時間、更新によるMCPの継続利用は認可から30日です。

WebではSecure・HttpOnly・SameSiteのCookieを使い、書き込み時は同一オリジンを検証します。D1で合言葉と端末追加コードの試行を制限し、セッション値と端末コードはハッシュで保存します。タスクAPIとMCPは別々の認証を要求します。同時claimはD1の条件付き更新で一件だけ成功し、以降はその回の担当権がある投稿だけを受け付けます。再開後に以前の担当権を再利用することはできません。

書き込み対応のカスタムMCP接続はBusinessのWeb版を想定し、「洋平の開発用」に登録します。登録・公開はBusinessの管理者またはオーナーが行います。個人スペースで同等の書き込みが使えることと、利用中のDotの画面から直接MCPを呼べることは未確認です。Businessを解約して接続が利用できなくなっても、D1とCloudflareアカウントを保持する限りデータとアプリは利用できます。Cloudflare上でD1を削除すると保存データにも影響します。 [カスタムMCPの提供条件](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) · [OAuth仕様](https://developers.openai.com/plugins/build/auth) · [ChatGPTの公式CIMD](https://chatgpt.com/oauth/client.json)

## ChatGPTにカスタムMCPサーバーを登録

1. ChatGPT Webで「洋平の開発用」ワークスペースに切り替え、[プラグイン](https://chatgpt.com/plugins) の **＋ → カスタムMCPサーバーを追加** を開きます。表示によってはワークスペース設定のアプリ画面から追加します。
2. 名前を「カイリュー」、説明を「個人用タスク箱への読み書き」とし、接続URLに `https://kairyu-dot-app.<サブドメイン>.workers.dev/mcp` を入力します。
3. 認証は **OAuth** を選び、クライアント方式の選択肢があれば **CIMD** を選びます。公式メタデータを自動検出する構成です。設定画面で示されるコールバックが `https://chatgpt.com/connector_platform_oauth_redirect` であることを確認し、プラグインを作成します。
4. カイリューで接続を許可し、発見された7ツールを確認します。利用者を自分に絞り、必要な場合はワークスペース内で公開・インストールします。ChatGPTによる書き込みの承認表示に従います。
5. MCPプラグインを利用できる会話で、入力欄の `@` からカイリューを選びます。Dotの画面にプラグイン選択が出ない場合は、Businessの通常会話で同じ指示文を使用して接続を確認できます。

> カイリューのタスク箱を確認して、未着手タスクを1つずつ進め、結果を各タスクに投稿して。分からないことは ask_user で聞いて。各タスクの履歴は get_task で確認し、他タスクの履歴は混ぜないで。書き込む前に claim_task を使って。

| ツール | 動作 |
| --- | --- |
| `list_tasks` | 状態で絞って取得。アーカイブは除外 |
| `get_task` | 指定タスクの履歴だけを取得 |
| `claim_task` | 未着手を作業中にして担当権を取得 |
| `post_update` | 進捗または結果を投稿 |
| `ask_user` | 質問を投稿して確認待ちにする |
| `complete_task` | 結果を投稿して完了にする |
| `create_task` | 元タスクID、要約、依頼文からサブタスクを作成 |

[OpenAIの登録手順](https://developers.openai.com/plugins/deploy/connect-chatgpt) · [MCPの認可仕様](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
