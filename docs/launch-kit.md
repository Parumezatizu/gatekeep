# GateKeep OSS Bilingual Launch Kit (Zenn/Qiita, X/Twitter, Hacker News)

This launch kit contains ready-to-publish technical promotion assets for **GateKeep v1.0**:
1. **Zenn / Qiita Deep-Dive Technical Article (Japanese)**
2. **X (Twitter) 6-Post Viral Launch Thread (Japanese & English)**
3. **Hacker News `Show HN` Launch Post**

---

## 1. Zenn / Qiita Deep-Dive Technical Article Draft (Japanese)

````markdown
---
title: "Dify・n8n・Open WebUI・Ollamaに後付けSSO・DLP・暴走遮断を足す単一バイナリGo製プロキシ「GateKeep」を作った"
emoji: "🛡️"
type: "tech"
topics: ["go", "dify", "n8n", "ollama", "security"]
published: true
---

## はじめに：社内AIツール「PoCは1日、本番展開は半年待ち」問題

社内で **Dify**、**n8n**、**Open WebUI**、**Ollama** を動かした経験があるエンジニアなら、きっと一度はこの壁にぶつかったことがあるはずです。

Docker Compose で PoC を立ち上げるのは30分で終わります。現場の評判も上々。ところが「いざ全社公開しよう」となった瞬間、以下の **5つの現実的なブロッカー** が一斉に噴出します。

1. **情シスの壁（認証・SSO・権限分離）**: 「Ollama の `:11434` が素通しで誰でもモデル削除 `/api/delete` を叩ける」「Community 版 OSS ごとにアカウント管理がバラバラで退職者失効ができない」
2. **情報漏洩の壁（プロンプトDLP）**: 開発者がデバッグ中に `sk-proj-...` や `AKIA...` の本番キー、顧客の電話番号、クレジットカード番号、マイナンバーをそのまま外部 LLM プロンプトに貼り付けてしまう
3. **経理の壁（エージェント無限ループ破産）**: 金曜夜にデプロイした Dify / n8n の AI エージェントがツール呼び出しエラーで無限リトライに突入し、月曜朝に **一晩で $4,000（約60万円）** の API 請求が届く
4. **プロトコルの壁（SSE と WebSocket）**: 既存の API ゲートウェイを挟むと LLM の `text/event-stream` (SSE) がバッファリングされて体感速度が激減したり、n8n のライブ実行キャンバス用 WebSocket (`/rest/push`) が切れたりする
5. **運用コストの壁**: 既存のプロキシ系 OSS を入れようとすると「本番運用には別途 PostgreSQL クラスタと Redis クラスタを立ててください」と言われ、プロキシ自体の保守が重荷になる

これらを **「既存 OSS のコードを1行も書き換えず」「外部 DB / Redis 依存ゼロの単一 Go 静的バイナリ (`CGO_ENABLED=0`, コンテナ `<25MB`)」** で一挙に解決するために開発したのが、MIT ライセンスのオープンソース **GateKeep** です。

---

## アーキテクチャ全体像：9段階の防衛パイプライン

GateKeep は `:8110`（プロキシ Ingress）と `:8111`（`go:embed` でバイナリに内蔵された React リアルタイム管理コンソール）の2ポートのみで動作します。永続化には CGO 不要の Pure-Go SQLite (`modernc.org/sqlite`) を WAL モードで内蔵しています。

```mermaid
flowchart LR
    C["Browser / AI Agent / Webhook"] --> S1["1. X-GateKeep-* 偽装ヘッダー除去"]
    S1 --> S2["2. SHA-256 APIキー / OIDC PKCE 認証"]
    S2 --> S3["3. RBAC (パス・HTTPメソッド・モデル制限)"]
    S3 --> S4["4. SHA-256 同一プロンプト暴走ブレーカー"]
    S4 --> S5["5. RE2 + Luhn 線形時間 DLP マスキング"]
    S5 --> S6["6. 日次/月次 トークン & 日本円(JPY)/USD 予算検査"]
    S6 --> S7["7. 信頼済みヘッダー注入 & HTTP/SSE/WS 中継"]
    S7 --> U["Dify / n8n / Open WebUI / Ollama / OpenAI"]
    U --> S8["8. FlushInterval: -1 非破壊 SSE Tee トークン計測"]
    S8 --> S9["9. SQLite WAL 記録 & WebSocket ライブ監査配信"]
```

ここからは、Go で実装するうえで特にこだわった **3つのコア技術設計** を解説します。

---

## 技術ポイント1：`FlushInterval: -1` と非破壊 `io.TeeReader` によるゼロ遅延 SSE トークン計測

LLM プロキシで最もやってはいけない設計が「レスポンス全文をメモリにバッファリングしてからトークン数を数える」ことです。これをやると TTFB（Time To First Token）が数秒〜数十秒悪化し、チャット UI がフリーズしたように見えます。

GateKeep では Go 標準の `httputil.ReverseProxy` に対し **`FlushInterval: -1`** を設定し、チャンクが届いた瞬間にクライアントへ即時フラッシュさせつつ、`ModifyResponse` でレスポンスボディに軽量なストリーム検査ラッパーを噛ませています。

```go
proxy := &httputil.ReverseProxy{
    Director:      director,
    FlushInterval: -1, // text/event-stream を1バイトも滞留させず即時フラッシュ
    ModifyResponse: func(resp *http.Response) error {
        if strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream") {
            resp.Body = newSSETeeReadCloser(resp.Body, func(usage TokenUsage) {
                // ストリーム完了時に SQLite WAL 台帳更新 + WebSocket 監査ブロードキャスト
                ledger.RecordCompletion(ctx, principal, usage)
            })
        }
        return nil
    },
}
```

この非破壊ストリームラッパーは、クライアントへの `Read(p []byte)` を一切ブロックせずに改行単位で `data: {...}` 行だけをインクリメンタルに覗き見します。OpenAI (`stream_options.include_usage`) や Dify (`message_end` / `workflow_finished`) が最終チャンクに付与する正確な `usage` を優先抽出し、万が一上流が `usage` を返さない場合でもストリームされた `delta.content` のルーン数からフォールバック推計するため、**体感遅延ゼロと正確な USD / 日本円コスト集計** を両立しています。

さらに `Connection: Upgrade` かつ `Upgrade: websocket` のリクエストは Go の `ReverseProxy` がネイティブに双方向ソケットへ昇格するため、**n8n のワークフロー実行ステータス配信** や **Open WebUI の Socket.IO** も設定不要でそのまま通ります。

---

## 技術ポイント2：ReDoS 耐性 100% の `RE2` ＋ クレカ `Luhn` 検証によるインライン DLP

プロンプト検査で PCRE 系の正規表現エンジンを使うと、悪意ある長大文字列でバックトラッキング爆発（ReDoS）を起こしプロキシ自体が DoS 状態に陥ります。

GateKeep の `internal/dlp` は Go 標準 `regexp`（**RE2 / Thompson NFA エンジン**）のみを採用しているため、どんな数メガバイトのプロンプトに対しても厳密に **$O(n)$ 線形時間** でスキャンが完了します。

また、実運用で課題になるのが「16桁の数字を片っ端からクレジットカード扱いしてしまい、注文IDやタイムスタンプまで誤マスクする問題」です。GateKeep では RE2 で 13〜19 桁の候補スパンを高速抽出した直後に、**Luhn アルゴリズム（Mod-10 チェックサム）** を通ったものだけを `[REDACTED:CREDIT_CARD]` に置換します。

```go
func passesLuhn(digits string) bool {
    sum := 0
    alt := false
    for i := len(digits) - 1; i >= 0; i-- {
        n := int(digits[i] - '0')
        if alt {
            n *= 2
            if n > 9 {
                n -= 9
            }
        }
        sum += n
        alt = !alt
    }
    return len(digits) >= 13 && sum%10 == 0
}
```

これに加え、日本の現場で必須となる **マイナンバー（12桁個人番号）**、**日本の携帯・固定電話番号（`090/080/070/03-...`）**、さらに `sk-...` / `sk-ant-...` / `AKIA...` / `ghp_...` / PEM秘密鍵を標準搭載しています。さらに重要なセキュリティ不変条件として、**SQLite の監査ログにはマスク後の `[REDACTED:...]` 文字列のみを書き込み、生の秘密情報はディスクに1バイトも保存しません**。

---

## 技術ポイント3：Open WebUI / Dify へのゼロ設定 Trusted Header SSO と偽装防止（`T-01`）

Open WebUI には `WEBUI_AUTH_TRUSTED_EMAIL_HEADER` という非常に便利な環境変数があります。リバースプロキシが信頼できるメールアドレスヘッダーを渡せば、ログイン画面なしで自動的にユーザーを認証・プロビジョニングしてくれる機能です。

しかし設定を誤ってクライアントからのリクエストヘッダーを素通ししてしまうと、攻撃者が `curl -H "X-GateKeep-User: ciso@company.jp"` を送るだけで管理者になりすませてしまいます。

GateKeep は **パイプラインの最外周（Stage 0：認証処理よりも前）** で `X-GateKeep-` プレフィックスを持つ全ヘッダーを無条件削除し、OIDC (PKCE `S256`) または `SHA-256` 定数時間検証済み API キーから得られた `Principal` 情報だけを使って上流ディスパッチ直前にヘッダーを再注入します。

### Open WebUI との連携設定例（`examples/open-webui/docker-compose.yml` 抜粋）

```yaml
  open-webui:
    image: ghcr.io/open-webui/open-webui:main
    # ホスト側へ 8080 を公開せず内部ネットワークに閉じ込めることでバイパスを完全防止
    environment:
      - WEBUI_AUTH=true
      - WEBUI_AUTH_TRUSTED_EMAIL_HEADER=X-GateKeep-User
    networks:
      - openwebui_internal
```

これだけで、Google Workspace / Keycloak / Okta / Authentik を使った SSO と、プロンプト DLP、部門別の日本円（JPY）予算上限が Open WebUI に即時適用されます。Dify (`examples/dify/`) や n8n (`examples/n8n/`)、無認証のローカル Ollama (`examples/ollama-openai/`) 向けの `docker-compose.yml` もリポジトリに同梱しています。

---

## 30秒で試すには

```bash
git clone https://github.com/gatekeep-oss/gatekeep.git
cd gatekeep
docker compose up -d --build
```

起動後、`http://127.0.0.1:8111` を開くと内蔵の **Interactive Security Playground** からブラウザ1クリックで「SSEストリーミング」「DLP秘密鍵・クレカ自動マスク」「エージェント無限ループ `429` 遮断」「RBAC権限拒否」「低予算テナントの日本円/USDクォータ超過」を実プロキシ経由で体験できます。

ぜひ手元の Dify / n8n / Open WebUI / Ollama 環境の前段に置いて試してみてください。GitHub Star や Issue / PR でのフィードバックをお待ちしています！
````

---

## 2. X (Twitter) Viral 6-Post Launch Threads

### A. Japanese Launch Thread (6 Posts)

**Post 1/6 (Hook + Overview Screenshot `01-overview.png`)**
Dify、n8n、Open WebUI、Ollamaを社内展開する時の5大事故：
・SSOがない／Ollama `:11434` が無認証素通し
・プロンプトにAWS鍵やマイナンバー・クレカ誤貼付
・AIエージェント無限ループで一晩60万円溶ける
・Postgres+Redis必須の重いゲートウェイは運用がつらい

全部1つのGo単一バイナリで解決するOSS「GateKeep」を公開しました🛡️
*(Attach: `docs/screenshots/01-overview.png`)*

**Post 2/6 (Zero Dependencies & Sub-25MB Binary)**
GateKeepの設計哲学は「ゲートウェイ自身の運用コストをゼロにする」こと。

・`CGO_ENABLED=0` の純粋Goシングルバイナリ（Dockerイメージ `<25MB`）
・外部PostgreSQL不要、外部Redis不要（Pure-Go SQLite WAL内蔵）
・React製リアルタイム管理コンソール＆WebSocketライブ監査を `go:embed` で1バイナリに完全同梱
・`docker compose up -d` から30秒で稼働します。

**Post 3/6 (DLP: RE2 + Luhn + JP-PII + Screenshot `04-live-audit-dlp.png`)**
うっかりプロンプトに貼られた機密情報は上流LLMへ出る前にインライン自動マスク（`[REDACTED:...]`）します。

・OpenAI / Anthropic / AWS / GitHubキー / PEM秘密鍵
・Luhnアルゴリズム検証済みクレカ番号（単なる16桁IDの誤検知なし）
・マイナンバー＆日本の電話番号
・Go標準 `RE2` エンジン採用でReDoS脆弱性ゼロ。生シークレットは監査DBにも一切保存しません。
*(Attach: `docs/screenshots/04-live-audit-dlp.png`)*

**Post 4/6 (Agent Loop Breaker & JPY/USD Quotas + Screenshot `02-tenants-quotas.png`)**
金曜夜にデプロイしたDifyやn8nのエージェントが無限リトライに入って月曜朝に青ざめる事故も防ぎます。

1. 正規化プロンプトのSHA-256連続同一ループ検知＋バースト検知で即座に `429 circuit_breaker_open` 遮断
2. 部門（テナント）ごとの日次・月次トークン＆日本円（JPY）/ USD リアルタイム予算上限を強制
*(Attach: `docs/screenshots/02-tenants-quotas.png`)*

**Post 5/6 (Zero-Buffer SSE, WebSockets & Open WebUI Zero-Config SSO)**
汎用プロキシで壊れがちなAI特有の通信もネイティブ透過：

・`FlushInterval: -1` ＋ 非破壊 `TeeReader` でSSEチャンク遅延ゼロのまま実トークン課金を集計
・n8nライブ実行やOpen WebUIの双方向WebSocket完全対応
・Open WebUIの `WEBUI_AUTH_TRUSTED_EMAIL_HEADER=X-GateKeep-User` と直結し、偽装ヘッダー除去付きのゼロ設定OIDC SSOを実現！

**Post 6/6 (1-Click Playground & GitHub Link + Screenshot `05-playground.png`)**
Dify / n8n / Open WebUI / Ollama 用のコピペ `docker-compose.yml` テンプレートも同梱しています。内蔵Playgroundからブラウザ1クリックでDLPマスクや無限ループ遮断を試せます。

MITライセンス（永久無償）です。ぜひ触ってStarで応援してもらえると嬉しいです！👇
https://github.com/gatekeep-oss/gatekeep
*(Attach: `docs/screenshots/05-playground.png`)*

---

### B. English Launch Thread (6 Posts)

**Post 1/6 (Hook + Overview Screenshot `01-overview.png`)**
Self-hosted AI tools (Dify, n8n, Open WebUI, Ollama) ship fast—until Security asks for SSO, Finance panics over a $4,000 overnight runaway agent loop, or someone pastes an AWS key into a prompt.

Meet **GateKeep**: an open-source, single-binary Go reverse proxy that fixes all five with zero code changes.
*(Attach: `docs/screenshots/01-overview.png`)*

**Post 2/6 (Single Binary, Zero Postgres/Redis)**
Most LLM gateways force you to babysit external PostgreSQL + Redis clusters just to proxy JSON.

GateKeep compiles to a single `CGO_ENABLED=0` static Go binary (`<25MB` container) embedding:
- HTTP + SSE + Bidirectional WebSocket proxy (`:8110`)
- Pure-Go SQLite in WAL mode
- Real-time React Admin Console & WebSocket Audit UI (`:8111`)

**Post 3/6 (Pre-Flight RE2 + Luhn DLP + Screenshot `04-live-audit-dlp.png`)**
Inline DLP that won't ReDoS your hot path:
- Uses Go's linear-time `RE2` engine ($O(n)$ scan guarantee)
- Masks OpenAI, Anthropic, AWS, GitHub & PEM keys in-flight (`[REDACTED:OPENAI_KEY]`)
- Modulo-10 **Luhn checksum** verification on credit cards to kill false positives
- Zero raw secrets ever written to SQLite audit logs
*(Attach: `docs/screenshots/04-live-audit-dlp.png`)*

**Post 4/6 (Runaway Agent Loop Circuit Breaker + Quotas + Screenshot `02-tenants-quotas.png`)**
Traditional rate limiters don't catch a LangGraph, Dify, or n8n agent stuck repeating the exact same broken tool call every 4 seconds for 14 hours.

GateKeep hashes canonical prompt payloads (SHA-256) in a sliding window, trips `429 circuit_breaker_open` on stuck loops, and enforces hard daily/monthly token + USD/JPY budgets.
*(Attach: `docs/screenshots/02-tenants-quotas.png`)*

**Post 5/6 (Zero-Buffer SSE + WebSockets + Open WebUI Trusted Header SSO)**
Unlike API-only proxies that break web UIs:
- `FlushInterval: -1` + non-destructive `io.TeeReader` streams SSE tokens with zero TTFB buffering while metering exact token usage
- Tunnels n8n `/rest/push` & Open WebUI Socket.IO WebSockets natively
- Plugs straight into Open WebUI `WEBUI_AUTH_TRUSTED_EMAIL_HEADER=X-GateKeep-User` (stripping spoofed headers at Stage 0!)

**Post 6/6 (Drop-In Examples & GitHub CTA + Screenshot `05-playground.png`)**
Ships with copy-paste `docker-compose.yml` templates for:
- Open WebUI (zero-config SSO)
- Dify (Studio + `/v1/chat-messages`)
- n8n (WebSocket canvas + scoped `/webhook/*` keys)
- Local Ollama (`:11434` instant multi-tenant auth + `/api/delete` lock)

100% MIT licensed. Try the 30-second quickstart & star on GitHub:
https://github.com/gatekeep-oss/gatekeep
*(Attach: `docs/screenshots/05-playground.png`)*

---

## 3. Hacker News `Show HN` Post Draft

**Title:**
`Show HN: GateKeep – Single-binary Go reverse proxy adding SSO, DLP, budgets, and loop circuit-breakers to Dify/n8n/Ollama`

**Text:**
Hi HN,

We built GateKeep (MIT licensed), a single-binary pure-Go (`CGO_ENABLED=0`) security and cost-control reverse proxy designed to drop directly in front of self-hosted AI and workflow tools like Dify, n8n, Open WebUI, and raw Ollama endpoints without modifying upstream code.

Repo: https://github.com/gatekeep-oss/gatekeep

### Why we built it

Rolling out self-hosted AI tools internally keeps hitting the same operational gap:
1. Raw Ollama (`:11434`) has zero auth or RBAC (anyone on the subnet can call `DELETE /api/delete`), while Community builds of workflow/chat UIs each handle SSO, API keys, and audit logs differently.
2. Autonomous n8n/Dify/LangGraph agents occasionally enter infinite tool-retry loops over a weekend and burn thousands of dollars before regular high-ceiling RPM limits notice.
3. Existing Python-based LLM gateways work well for pure `/v1/chat/completions` routing, but typically require running external Postgres + Redis for quotas and aren't designed to proxy full WebSocket-heavy browser SPAs like n8n (`/rest/push`) or Open WebUI (`/ws/socket.io`).

### Technical highlights & trade-offs

- **Zero external dependencies (`<25MB` image)**: We used `modernc.org/sqlite` (pure Go, no CGO) in WAL mode (`synchronous=NORMAL`, `busy_timeout=5000`) for API key hashes, token/cost ledgers, and redacted audit logs, and embedded the React Admin Console directly via `go:embed`. For single-node and departmental deployments (thousands of RPS), avoiding Postgres + Redis cuts operational friction dramatically; the trade-off is that multi-region shared quotas aren't distributed across nodes yet.
- **Zero-buffering SSE accounting (`FlushInterval: -1`)**: Buffering `text/event-stream` responses ruins LLM time-to-first-token (TTFB). We configure `httputil.ReverseProxy` with `FlushInterval: -1` and wrap `resp.Body` in a non-destructive line-scanning `TeeReader` that extracts `usage` chunks (OpenAI `include_usage`, Dify `message_end`/`workflow_finished`, or streamed `delta.content` fallback) on the fly without delaying chunk flushes.
- **ReDoS-immune inline DLP**: All secret and PII patterns (`sk-...`, `AKIA...`, GitHub tokens, PEM private keys, phone numbers, national IDs) run on Go's standard `regexp` (RE2 Thompson NFA, strictly $O(n)$ time), with modulo-10 Luhn checksum validation on 13–19 digit spans so random numeric IDs aren't falsely redacted as credit cards. Raw secrets are redacted before hitting disk—SQLite only ever sees `[REDACTED:<RULE_ID>]`.
- **Stage-0 anti-spoofing + Trusted Header SSO**: Every inbound `X-GateKeep-*` header is unconditionally stripped before auth runs, and verified `Principal` claims are injected upstream (`X-GateKeep-User`, `X-GateKeep-Role`, `X-GateKeep-Tenant`). That connects cleanly to Open WebUI's `WEBUI_AUTH_TRUSTED_EMAIL_HEADER=X-GateKeep-User` for zero-config OIDC SSO (PKCE `S256`).
- **Prompt-fingerprint loop circuit breaker**: Alongside daily/monthly token & USD/JPY ceilings, an in-memory sharded sliding window hashes `(tenant, user, path, canonical_prompt)` with SHA-256 and trips `429 circuit_breaker_open` after $N$ identical consecutive/windowed retries.

### Trying it locally (30s)

`docker compose up -d --build` spins up GateKeep (`:8110` proxy, `:8111` embedded console) alongside a built-in OpenAI/Dify/n8n mock upstream (`:8112`). Opening `http://127.0.0.1:8111` includes a 1-click live Playground that fires real HTTP/SSE requests through `:8110` so you can inspect the DLP diffs, loop breaker trips, and RBAC spoofing blocks immediately. Drop-in Compose templates for Open WebUI, Dify, n8n, and Ollama live under `examples/`.

We'd love feedback on the security threat model (`docs/security-model.md`), edge cases in SSE usage extraction across different local inference engines (vLLM/llama.cpp/Ollama), and any DLP detectors you'd want built in next!
