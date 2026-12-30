<div align="center">

# GateKeep（ゲートキープ）

**セルフホストAI・ワークフローOSS（Dify / n8n / Open WebUI / Ollama）にコード変更ゼロで後付けできる、シングルバイナリGo製セキュリティ＆コスト防衛リバースプロキシ**

[**English README**](./README.md) · [**日本語 (Japanese)**](./README.ja.md) · [**アーキテクチャ仕様**](./docs/architecture.md) · [**セキュリティモデル**](./docs/security-model.md) · [**導入テンプレート集**](./examples/)

[![Go Static Binary](https://img.shields.io/badge/Go-Pure_Static_Binary_(CGO__ENABLED%3D0)-00ADD8?style=flat-square&logo=go)](./Dockerfile)
[![License: MIT](https://img.shields.io/badge/License-MIT-10B981?style=flat-square)](./LICENSE)
[![Zero External Dependencies](https://img.shields.io/badge/Dependencies-Zero_(Embedded_SQLite_WAL)-6366F1?style=flat-square)](./docs/architecture.md)
[![Protocols](https://img.shields.io/badge/Protocols-HTTP_%7C_SSE_%7C_WebSocket-F59E0B?style=flat-square)](./docs/architecture.md)
[![Guardrails](https://img.shields.io/badge/Guardrails-OIDC_%7C_RBAC_%7C_JP--DLP_%7C_Loop_Breaker-EF4444?style=flat-square)](./docs/security-model.md)

</div>

> *「Dify、n8n、Open WebUI、Ollama の社内PoCは1日で立ち上がる。しかし全社展開しようとした瞬間、情シスから『SSOと監査ログは？』と止められ、経理は『エージェント無限ループで一晩60万円（$4,000）溶けたらどうするのか』と青ざめ、現場からはプロンプトへAWS秘密鍵や個人情報が貼られる——。**GateKeepは、既存OSSのコードを1行も変えずに `docker compose up` ひとつでこの5大課題をすべて解決します。**」*

---

## なぜ GateKeep なのか？（社内AI基盤の5大ブロッカーを即時解消）

1. **Community版OSSへの後付けSSO・多階層RBAC**: 素の Ollama（`:11434`）には認証すら存在せず、Dify / n8n / Open WebUI のOSS版でも全ツール横断のOIDC認証・APIキー失効・モデル制限（例：`viewer` ロールは `gpt-4o-mini` やローカルLLMのみ許可し `/api/delete` を遮断）の統一は困難でした。GateKeepは前段に置くだけで **OIDC (PKCE `S256`) + SHA-256 APIキー + 信頼済みヘッダーSSO** を一括提供します。
2. **日本国内の個人情報（マイナンバー・電話番号）＋クレカLuhn検証＋秘密鍵の自動DLPマスキング**: Go標準 `regexp`（**RE2エンジン**）による $O(n)$ 線形時間スキャンでReDoS攻撃を完全排除。OpenAI / Anthropic / AWS / GitHub APIキーやPEM秘密鍵に加え、**マイナンバー（12桁個人番号）**、**日本の携帯・固定電話番号（`090/080/070/03-...`）**、**Luhnチェックサム検証済みクレジットカード番号**（単なる数値IDの誤検知を防止）を外部LLM送信前に `[REDACTED:<RULE_ID>]` へ自動置換します。生シークレットはSQLite監査ログにも一切残りません。
3. **AIエージェント無限リトライ暴走（ウォレット枯渇）の即時遮断**: LangGraph / Dify / n8n のツール呼び出しループ不具合を **SHA-256正規化プロンプト同一連鎖検知 ＋ 短時間バースト検知** の2段構えで捕捉し、上流LLMのトークンを消費する前に `429 Too Many Requests` (`circuit_breaker_open`) で強制遮断します。
4. **日本円（JPY）＆米ドル（USD）リアルタイム予算上限クォータ**: 部門（テナント）ごとに日次・月次のトークン上限および **USD / 日本円（JPY換算レート設定可能）** のハードリミットを強制します。
5. **外部PostgreSQL・Redis一切不要の超軽量シングルバイナリ**: Python製LLMゲートウェイのようにゲートウェイ自身の運用にPostgres＋Redisクラスタを抱える必要はありません。Pure-Go SQLite (`modernc.org/sqlite` WALモード) と React管理コンソール (`go:embed`) を **`<25MB` の単一静的バイナリ (`CGO_ENABLED=0`)** に完全内蔵し、SSEストリーミング (`FlushInterval: -1`) も n8n / Open WebUI の双方向 **WebSocket** もゼロバッファで透過中継します。

---

## 内蔵リアルタイム管理コンソール＆セキュリティPlayground（`:8111`）

別コンテナのダッシュボード構築は不要です。バイナリ内蔵の `:8111` をブラウザで開くだけで、リアルタイム監査・ポリシー即時ホットリロード・1クリック検証が完結します。

### 1. トラフィック・日本円/USDコスト・防衛KPIオーバービュー
![GateKeep オーバービュー](docs/screenshots/01-overview.png)

### 2. 部門（テナント）別トークン＆JPY/USD予算ゲージ・APIキー管理
![テナント予算とAPIキー管理](docs/screenshots/02-tenants-quotas.png)

### 3. 無停止ホットリロード対応ポリシー設定（DLP・サーキットブレーカー・RBAC・YAML検証）
![ポリシーとガードレール設定](docs/screenshots/03-policies-guardrails.png)

### 4. WebSocketライブ監査ログ＆DLP自動マスキング証跡インスペクタ
![ライブ監査とDLP証跡](docs/screenshots/04-live-audit-dlp.png)

### 5. 1クリック実プロキシ検証 Playground（SSE・DLP・暴走遮断をその場で実演）
![インタラクティブPlayground](docs/screenshots/05-playground.png)

---

## アーキテクチャ：9段階ディフェンス・イン・デプス・パイプライン

`:8110` に到達したすべてのリクエストは、上流OSSコンテナへ届く前に以下の決定論的パイプラインを通過します。

```mermaid
flowchart LR
    Client["クライアント / AIエージェント / ブラウザ"] --> S1["1. Ingress & X-GateKeep-* 偽装ヘッダー完全除去 (T-01)"]
    S1 --> S2["2. 認証 (SHA-256 APIキー / JWT / OIDC PKCE)"]
    S2 --> S3["3. RBAC認可 (パス + HTTPメソッド + LLMモデル + RPM)"]
    S3 --> S4["4. エージェント無限ループ・サーキットブレーカー"]
    S4 --> S5["5. 線形時間DLP自動マスキング (RE2 + Luhn + JP-PII)"]
    S5 --> S6["6. 日次/月次トークン & USD/日本円(JPY) 事前予算検査"]
    S6 --> S7["7. 信頼済みIDヘッダー注入 & ReverseProxy (HTTP / SSE / WS)"]
    S7 --> Upstream["上流OSS (Dify / n8n / Open WebUI / Ollama / OpenAI)"]
    Upstream --> S8["8. ゼロバッファSSE Tee (FlushInterval: -1) & 実トークン計測"]
    S8 --> S9["9. SQLite WAL台帳記録 + <1ms WebSocketライブ配信"]
```

### Open WebUI ゼロ設定 Trusted Header SSO 連携の仕組み

Open WebUI は `WEBUI_AUTH_TRUSTED_EMAIL_HEADER=X-GateKeep-User` を標準サポートしています。GateKeep は最外周の Stage 0 でクライアントが送信した偽装 `X-GateKeep-*` ヘッダーを無条件削除（`T-01` 防御）したうえで、OIDC / APIキー認証済みの正確なメールアドレスを `X-GateKeep-User` として上流へ注入するため、**二重ログイン画面なしのセキュアな後付けSSO** が設定ファイル数行で完了します。

---

## 30秒クイックスタート

### 方法A: Docker Compose（外部Postgres・Redis不要）

```bash
git clone https://github.com/Parumezatizu/gatekeep.git
cd gatekeep
docker compose up -d --build
```

### 方法B: 純粋Goシングルバイナリ実行（`CGO_ENABLED=0`）

Go バイナリに埋め込む `web/dist` は Git で管理します。管理画面を変更したら Node.js 22 の最新版で以下のビルドを実行し、生成物の追加・削除もソースと一緒にコミットしてください。CI は再ビルドして差分を検出します。

```bash
# React管理UIのビルド + 純粋Go静的バイナリのコンパイル
cd web && npm ci && npm test && npm run build && cd ..
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o ./gatekeep ./cmd/gatekeep
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o ./mock-upstream ./cmd/mock-upstream

# 検証用モック上流 (:8112) と GateKeep (:8110 プロキシ / :8111 管理UI) を起動
./mock-upstream -listen 0.0.0.0:8112 &
./gatekeep -config ./gatekeep.yaml
```

ブラウザで **`http://127.0.0.1:8111`** を開いて管理コンソール＆1クリックPlaygroundを試すか、ターミナルから **`http://127.0.0.1:8110`** を直接叩いて動作を確認できます。

### 1. ゼロバッファ SSE トークンストリーミングの確認（`200 OK`）

```bash
curl -N http://127.0.0.1:8110/v1/chat/completions \
  -H "Authorization: Bearer gk_live_dev_demo_9f8e7d6c5b4a3210fedcba98" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-4o-mini",
    "stream": true,
    "messages": [{"role": "user", "content": "GateKeep経由のSSEストリーミング疎通テスト"}]
  }'
```

### 2. APIキー・電話番号・クレカ（Luhn検証）の自動DLPマスキング確認

```bash
curl -s http://127.0.0.1:8110/v1/chat/completions \
  -H "Authorization: Bearer gk_live_dev_demo_9f8e7d6c5b4a3210fedcba98" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-4o",
    "messages": [{
      "role": "user",
      "content": "検証キー sk-proj-LiveSecretKey99887766554433221100 連絡先 090-1234-5678 カード 4532-0151-1283-0366"
    }]
  }'
# 上流へ届く文字列: "検証キー [REDACTED:OPENAI_KEY] 連絡先 [REDACTED:JP_PHONE] カード [REDACTED:CREDIT_CARD]"
```

### 3. エージェント無限ループ・サーキットブレーカー遮断テスト（`429 circuit_breaker_open`）

```bash
# 30秒以内に同一プロンプトが4回以上連続するとサーキットブレーカーが即座にOPENになります:
for i in 1 2 3 4 5; do
  echo "--- Attempt $i ---"
  curl -s -o /dev/null -w "HTTP %{http_code}\n" http://127.0.0.1:8110/v1/chat/completions \
    -H "Authorization: Bearer gk_live_dev_demo_9f8e7d6c5b4a3210fedcba98" \
    -H "Content-Type: application/json" \
    -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"stuck_tool_call_retry_loop()"}]}'
done
# 1〜3回目 -> HTTP 200 | 4回目以降 -> HTTP 429 (circuit_breaker_open)
```

---

## コピペ即稼働テンプレート集（`examples/`）

| 対象OSS | テンプレートディレクトリ | 追加される主なエンタープライズ防衛機能 |
| :--- | :--- | :--- |
| **Open WebUI** | [`examples/open-webui/`](./examples/open-webui/) | `WEBUI_AUTH_TRUSTED_EMAIL_HEADER=X-GateKeep-User` によるゼロ設定SSO、Socket.IO WebSocket透過、DLP秘密情報マスク、部門別日本円/USD予算 |
| **Dify** | [`examples/dify/`](./examples/dify/) | Studio `/console/api/*` のRBAC・SSO保護、`/v1/chat-messages` SSEトークン集計、RAG投入前DLPマスク、Difyエージェント暴走ループ遮断 |
| **n8n** | [`examples/n8n/`](./examples/n8n/) | `/rest/push` 双方向WebSocketライブ実行キャンバス完全対応、`/webhook/*` 専用外部APIキー分離、自己再帰Webhook無限ループ遮断 |
| **Ollama + OpenAI** | [`examples/ollama-openai/`](./examples/ollama-openai/) | 無認証のローカル Ollama (`:11434`) を10秒でマルチテナントAPIキー化、`/api/delete` モデル削除を管理者限定に制限、本番OpenAIキー秘匿 (`inject_api_key`) |

---

## 実機ハードウェア・パフォーマンスベンチマーク

`CGO_ENABLED=0` 純粋Go静的バイナリ ＋ 内蔵 SQLite WAL 環境での実測値：

<!-- BENCHMARK_TABLE_START -->
| ベンチマークシナリオ | 同時接続数 | スループット (RPS) | P50 レイテンシ (追加遅延) | P95 レイテンシ (追加遅延) | P99 レイテンシ (追加遅延) | 備考・検証条件 |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| 素の上流サーバー単体 (`:8112`, プロキシなし) | `c=1` / `c=16` | 8,078 / 37,604 RPS | 0.115 ms (—) | 0.137 ms (—) | 0.147 ms (—) | OpenAI互換 Go HTTP サーバー直接通信 |
| GateKeep 全9段階パイプライン (単一リクエスト遅延) | `c=1` (`n=300`) | 1,404.5 RPS | **0.613 ms (`+0.498 ms`)** | **0.869 ms (`+0.732 ms`)** | **1.175 ms (`+1.028 ms`)** | 認証 + RBAC + 暴走検知 + 12種RE2 DLP + 予算 + SQLite WAL書込 |
| GateKeep 全パイプライン + 5種機密＆Luhn実マスク処理 | `c=1` (`n=300`) | 1,267.4 RPS | **0.677 ms (`+0.562 ms`)** | **0.912 ms (`+0.775 ms`)** | **1.335 ms (`+1.188 ms`)** | OpenAI/AWSキー・Luhn検証クレカ・電話・メールを即時伏せ字置換 |
| GateKeep 高並列負荷試験 (SQLite WAL同期永続化込み) | `c=16` (`n=1000`) | **1,706.9 RPS** | 8.516 ms (`+8.217 ms`) | 17.567 ms (`+16.549 ms`) | 21.800 ms (`+20.144 ms`) | 1,000件全件 `200 OK`・全リクエスト台帳＆監査ログ同期コミット |
| GateKeep 高並列負荷 + 5種機密＆Luhn実マスク処理 | `c=16` (`n=1000`) | **1,514.4 RPS** | 9.717 ms (`+9.418 ms`) | 18.949 ms (`+17.931 ms`) | 24.497 ms (`+22.841 ms`) | 16並列ワーカー下で5種の機密情報をリアルタイム置換 |
| SSEストリーミング初回チャンク遅延 (`FlushInterval: -1`) | `c=1` (`n=100`) | Streaming | **0.682 ms (`+0.452 ms`)** | **0.959 ms (`+0.675 ms`)** | **1.675 ms (`+1.193 ms`)** | バッファリングなし `text/event-stream` TTFB (直接通信 0.230 ms) |
<!-- BENCHMARK_TABLE_END -->

---

## 既存ソリューションとの徹底比較

| 比較項目 | 素のセルフホストOSS (Ollama / Dify / n8n) | 汎用APIゲートウェイ (Nginx / Kong) | Python製LLMプロキシ (LiteLLM Proxy 等) | **GateKeep** |
| :--- | :---: | :---: | :---: | :---: |
| **デプロイ構成・メモリ効率** | 各アプリ依存 | バイナリ + DB / Luaプラグイン | Pythonランタイム + **Postgres + Redis** | **単一Goバイナリ (`<25MB`, `CGO_ENABLED=0`)** |
| **外部DB / Redis 依存** | ツールによる | 多くの場合 Postgres / Redis 必須 | 本番クォータ管理に Postgres + Redis 必須 | **ゼロ（Pure-Go SQLite WAL内蔵）** |
| **Web UI + WebSocket 完全透過** | 標準 | 手動WS設定が必要 | API特化（n8n / Open WebUI画面透過は非対応） | **HTTP + SSE (`FlushInterval: -1`) + WS ネイティブ** |
| **Trusted Header ゼロ設定SSO** | 一部 / 有償版のみ | 複雑な `auth_request` 構築が必要 | API中心 | **OIDC PKCE + `X-GateKeep-User` 偽装防止内蔵** |
| **マイナンバー・Luhn・秘密鍵DLP** | なし | 有償WAFプラグインが必要 | 別途 Presidio コンテナ等が必要 | **標準内蔵 ($O(n)$ RE2, Luhnクレカ, マイナンバー, 電話番号)** |
| **エージェント同一プロンプト暴走遮断** | なし | IP単位レート制限のみ | RPM / TPM 制限のみ | **SHA-256同一ループ連鎖検知 + バースト遮断** |
| **日本円（JPY）＆ USD 二重通貨予算** | なし | なし | USDのみ | **USD / 日本円（JPY）リアルタイム換算・上限強制** |
| **リアルタイムWebSocket管理UI** | なし | 別サービス / 有償版 | 別ビルドUI | **単一バイナリに完全内蔵 (`:8111`) + 1クリック検証UI** |

---

## Open-Core ロードマップ：OSS版 (MIT) vs Enterprise版

| 機能領域 | GateKeep OSS (MIT — 永久無償) | GateKeep Enterprise (計画中) |
| :--- | :--- | :--- |
| **コアプロキシ基盤** | HTTP, SSE (`FlushInterval: -1`), 双方向 WebSocket | マルチリージョン Active-Active プロキシメッシュ |
| **認証・アクセス制御** | APIキー (`SHA-256`), ローカルJWT, 単一OIDC (PKCE), 3階層RBAC | マルチIdP SAML 2.0 / SCIM 2.0 自動同期・カスタムCELポリシー |
| **DLP・情報漏洩防止** | 11種以上の組み込みRE2/Luhnルール（秘密鍵・クレカ・マイナンバー・電話番号）+ カスタム正規表現 | ローカルONNX NER文脈判定・PDF/画像添付ファイルOCRスキャン |
| **コスト・暴走制御** | 同一プロンプトループ遮断、テナント別 日次/月次トークン＆USD/JPY上限 | 事業部階層チャージバック請求レポート・Slack/PagerDuty異常通知 |
| **監査ストレージ** | 内蔵 SQLite WAL、WebSocketライブ配信、CSV/JSONエクスポート | ClickHouse / S3 Object-Lock 改ざん不能WORM SIEM転送 |

---

## ドキュメント・セキュリティ・ライセンス

- [**アーキテクチャ＆9段階パイプライン詳細 (`docs/architecture.md`)**](./docs/architecture.md)
- [**脅威モデル＆セキュリティ設計 (`docs/security-model.md`)**](./docs/security-model.md)
- [**管理API・WebSocketコントラクト (`docs/admin-api-contract.md`)**](./docs/admin-api-contract.md)
- [**コントリビューションガイド (`CONTRIBUTING.md`)**](./CONTRIBUTING.md) · [**脆弱性報告ポリシー (`SECURITY.md`)**](./SECURITY.md) · [**MIT License (`LICENSE`)**](./LICENSE)
