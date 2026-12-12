# GateKeep Admin Console v1.1 — 現行UI & デザインプレイブック準拠 徹底監査レポート

- **監査基準（Playbook全4文書）**:
  - `design-playbook/UNIVERSAL_UI_RULES.md`
  - `design-playbook/ANTI_SLOP_PLAYBOOK.md`
  - `design-playbook/DESKTOP_PRO_TOOL_PLAYBOOK.md`
  - `design-playbook/TOKEN_CHEATSHEET.css`
- **監査対象ファイル（現行UI全14ファイル・計4,321行 ※一時的な `src/proposals/`、`dist/`、`node_modules/` は除外）**:
  - `web/index.html` (17行), `web/src/index.css` (53行), `web/src/main.tsx` (13行), `web/src/i18n.ts` (19行), `web/src/types.ts` (307行), `web/src/api.ts` (370行), `web/src/App.tsx` (622行), `web/src/utils/format.tsx` (193行), `web/src/components/EChart.tsx` (74行), `web/src/components/OverviewTab.tsx` (693行), `web/src/components/TenantsQuotasTab.tsx` (759行), `web/src/components/PoliciesGuardrailsTab.tsx` (897行), `web/src/components/LiveAuditTab.tsx` (628行), `web/src/components/PlaygroundTab.tsx` (746行) — ※UI描画対象10ファイル＋基盤4ファイル
- **目視・契約照合対象**: `docs/screenshots/01-overview.png` 〜 `05-playground.png` (1520×960)、`docs/admin-api-contract.md`、`internal/admin/server.go`、`scripts/windows_e2e_verify.js`

---

## 0. 機械スキャン定量サマリ（エグゼクティブ・オーバービュー）

| 監査カテゴリ | 検査指標 / アンチパターン | 機械スキャン検出数 | 規約基準値 (`design-playbook`) | 判定 |
| :--- | :--- | :---: | :---: | :---: |
| **監査項目1**<br>半透明色枠チップ・アイコン箱・虹色 | `bg-*-{400,500}/8〜30` 半透明有彩色塗り<br>`bg-*-950/40〜60` 暗色有彩色半透明塗り<br>`border-*-{400,500}/20〜60` 半透明有彩色枠<br>発光アイコン箱（盾・Lock・6 KPI・5 Scenario）<br>混在する有彩色ヒュー（Tailwind 8色＋HEX 3色） | **64行 (71箇所)**<br>**7行 (7箇所)**<br>**85行 (85箇所)**<br>**13箱 (+Favicon 1)**<br>**11色系統 (Tailwind 424箇所)** | **0件**（6pxソリッドドット＋素文字へ）<br>**0件**（無彩色明度階段へ）<br>**0件**（無彩色1pxヘアラインへ）<br>**0件**（左上/右上アイコン箱禁止）<br>**95〜99%無彩色**（有彩色は状態3色＋単一CTA） | **違反** |
| **監査項目2**<br>禁止CSS・HTMLアンチパターン | `gradient`（CSS radial/linear 4 + ECharts linear 1）<br>`bg-clip-text` / `background-clip: text`<br>`backdrop-blur-*` / `backdrop-filter`<br>装飾反復アニメ（`animate-pulse` 1 + `animate-ping` 2）<br>`@media (prefers-reduced-motion: reduce)`<br>`transition-all`（全件 `duration-300` 併用）<br>ホバー等の素 `transition`（150ms既定）<br>`hover:scale-*` / `hover:-translate-y-*`<br>絵文字（Emojiアイコン代用）<br>`<div onClick>` / キーボード非対応 `<tr onClick>`<br>`focus:outline-none`（代替 `:focus-visible` 0件） | **5行 (5箇所)**<br>**0件**<br>**5行 (5箇所)**<br>**3行 (3箇所)** *(他spin 5)*<br>**0件（未実装）**<br>**6行 (6箇所)**<br>**31行 (31箇所)**<br>**0件**<br>**0件**<br>**div 0件 / tr 2箇所**<br>**16行 (16箇所)** | **0件**（単色フラット塗り）<br>**0件**<br>**0件**（コンテンツ・Toast・過剰ブラー禁止）<br>**0件**（常時反復アニメ禁止）<br>**必須**（`0.01ms` フォールバック）<br>**0件**（`250ms` 超も禁止）<br>ホバー **`0ms〜80ms`** 上限<br>**0件**<br>**0件**<br>`<button>`/`<a>` 必須・Tab移動可能<br>**0件**（`2px` + `offset 2px` `:focus-visible` 必須） | **違反**<br>適合<br>**違反**<br>**違反**<br>**違反**<br>**違反**<br>**要是正**<br>適合<br>適合<br>**要是正**<br>**違反** |
| **監査項目3**<br>タイポ・ウェイト・等幅・桁揃え | `font-bold` (`700`) / `<strong>` 暗黙 `700`<br>`font-thin` / `font-extralight` / `font-light` (`<=300`)<br>`font-mono` / `monospace` 総数（うちUIラベル等乱用）<br>`tabular-nums` 指定箇所<br>下限未満の `text-[10px]` / 小見出し `tracking-tight` | **`font-bold` 25行 + `<strong>` 11行**<br>**0件**<br>**144行（乱用 約78箇所）**<br>**0件（全面欠落）**<br>**34行 / 1箇所 (`text-base`)** | ウェイトは **`400 / 500 / 600` のみ**<br>**0件**<br>見出し・ラベル・ボタン・バッジへの等幅禁止<br>**全数値・金額・日時・%・秒数に必須**<br>最小 **`11px`** / 14〜18pxの機械的字間詰め禁止 | **違反**<br>適合<br>**違反**<br>**違反**<br>**違反** |
| **監査項目4**<br>角丸・二重枠線・影・余白 | `rounded-2xl` (`16px`) / `rounded-xl` (`12px`)<br>`rounded-full`（ドット・ノブ除くピル/太ゲージ）<br>コントロール・小箱の `rounded-lg` (`8px`)<br>Card-in-Card（入れ子枠線・三重入れ子含む）<br>`shadow-*`（うち通常パネル・ボタンへの影）<br>均等パディング `p-3〜p-6` / 4pxグリッド外 (`p-3.5`, `py-0.2`) | **3行 / 52行**<br>**17行（うちピル・太バー 7行）**<br>**69行**<br>**8構造（計45箱以上の入れ子）**<br>**11行 16トークン（非浮上 7行）**<br>**61行 / `14px`系24箇所・無効クラス4箇所** | Card上限 **`8px`**、Modal上限 **`12px`**<br>Status Pill/Dot以外禁止<br>Button/Input標準 **`4px〜6px`**<br>**二重ボーダー全面禁止**<br>通常カード **`shadow: none`**（Popover/Modalのみ）<br>**光学非対称 (`縦 < 横`)**・**4pxグリッド厳守** | **違反**<br>**違反**<br>**要是正**<br>**違反**<br>**違反**<br>**違反** |
| **監査項目5**<br>情報設計・4状態・グラフ・狭幅 | 装飾パイプライン図 / 言い訳・宣伝バッジ / 冗長説明 `<p>`<br>PrimaryソリッドCTA（`bg-emerald-500`）乱立<br>`loading / error / empty / content` 4状態分離<br>`01-overview.png` ドーナツグラフ見切れ＆3重重複<br>`390×844` / `768×1024` 狭幅崩れ・横溢れ要因 | **図1件(7箱矛盾) / バッジ7種 / 解説20箇所+**<br>**12箇所（同一画面に複数競合）**<br>**全5タブ＋App初期取得で未分離**<br>**左端 `t-4o-mini` / `0%` 切断発生中**<br>**重大要因 6箇所特定** | 装飾図・ポエム全廃、初見3秒アフォーダンス<br>**1画面につきPrimary CTA 1個のみ**<br>**4状態の明示分離必須**<br>文字切れゼロ・5〜6色上限・重複排除<br>狭幅でも横溢れ・ヘッダー圧迫ゼロ | **違反**<br>**違反**<br>**違反**<br>**違反**<br>**違反** |

---

## 1. 監査項目1：半透明色付き枠チップ / アイコン箱 / 虹色配色（Tailwind Badge Slop）

> **規約根拠**: `UNIVERSAL_UI_RULES.md` §2「半透明色付き枠チップ（Tailwind Badge Slop）を全面禁止」「95〜99% 無彩色規律」、`ANTI_SLOP_PLAYBOOK.md` §1-#6/#9・§4-#7、`DESKTOP_PRO_TOOL_PLAYBOOK.md` §2（6つの代替表現：`6px` ソリッドLEDドット＋素テキスト、閾値連動の素の数値色変化、極細負荷バー、2px選択エッジ、中黒 `·` 連結）。

### 1-1. 発光アイコン箱（盾アイコン箱・Lock箱・KPIアイコン箱・シナリオアイコン箱：計13箇所＋Favicon 1箇所）

| # | ファイル | 行番号 | 箇所 | 該当コード / クラス名 | 処置方針 |
| :-: | :--- | :--- | :--- | :--- | :--- |
| 0 | `web/index.html` | L10 | Data-URI Favicon | `rx='8' fill='#020617' stroke='#10b981'` + `fill='#10b981' fill-opacity='0.2'` | 単色ソリッドのミニマル記号へ簡素化 |
| 1 | `src/App.tsx` | L322-324 | ヘッダー左上ブランドロゴ箱 | `w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/40 ... shadow-inner shadow-emerald-500/20` + `<Shield className="w-5 h-5 text-emerald-400" />` | 発光箱・内向き影を撤去しフラットなブランド表記へ |
| 2 | `src/App.tsx` | L577-579 | 管理者ログインモーダル見出し | `p-2 rounded-xl bg-emerald-500/15 text-emerald-400 border border-emerald-500/30` + `<Lock className="w-4 h-4" />` | アイコン箱を全廃し見出しテキストのみにする |
| 3 | `src/components/OverviewTab.tsx` | L330-332 | KPI 1 (Total Proxied Requests) 右上 | `p-1.5 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/20` + `<Activity />` | KPIストリップから右上アイコン箱を完全撤去 |
| 4 | `src/components/OverviewTab.tsx` | L365-367 | KPI 2 (Consumed Tokens & Cost) 右上 | `p-1.5 rounded-lg bg-cyan-500/10 text-cyan-400 border border-cyan-500/20` + `<Coins />` | 完全撤去 |
| 5 | `src/components/OverviewTab.tsx` | L391-393 | KPI 3 (DLP Secrets & PII Guard) 右上 | `p-1.5 rounded-lg bg-amber-500/10 text-amber-400 border border-amber-500/20` + `<EyeOff />` | 完全撤去 |
| 6 | `src/components/OverviewTab.tsx` | L416-418 | KPI 4 (Runaway Agent Stops) 右上 | `p-1.5 rounded-lg bg-rose-500/10 text-rose-400 border border-rose-500/20` + `<AlertOctagon />` | 完全撤去 |
| 7 | `src/components/OverviewTab.tsx` | L439-441 | KPI 5 (RBAC & Quota Blocks) 右上 | `p-1.5 rounded-lg bg-indigo-500/10 text-indigo-400 border border-indigo-500/20` + `<Lock />` | 完全撤去 |
| 8 | `src/components/OverviewTab.tsx` | L465-467 | KPI 6 (Proxy Overhead & Latency) 右上 | `p-1.5 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/20` + `<Gauge />` | 完全撤去 |
| 9 | `src/components/PlaygroundTab.tsx` | L124-126, L289 | シナリオ1 (`sse_stream`) 左上 | `p-1.5 rounded-lg bg-emerald-500/10 text-emerald-300` + 外枠 `border-emerald-500/45` + `<Radio />` | 5色の戦隊カラー枠＆アイコン箱を全廃し無彩色リスト/カード化 |
| 10 | `src/components/PlaygroundTab.tsx` | L138-140, L289 | シナリオ2 (`dlp_redact`) 左上 | `p-1.5 rounded-lg bg-amber-500/10 text-amber-300` + 外枠 `border-amber-500/45` + `<EyeOff />` | 完全撤去 |
| 11 | `src/components/PlaygroundTab.tsx` | L152-154, L289 | シナリオ3 (`runaway_loop`) 左上 | `p-1.5 rounded-lg bg-rose-500/10 text-rose-300` + 外枠 `border-rose-500/45` + `<AlertOctagon />` | 完全撤去 |
| 12 | `src/components/PlaygroundTab.tsx` | L166-168, L289 | シナリオ4 (`rbac_forbidden`) 左上 | `p-1.5 rounded-lg bg-purple-500/10 text-purple-300` + 外枠 `border-purple-500/45` + `<Lock />` | 完全撤去 |
| 13 | `src/components/PlaygroundTab.tsx` | L180-182, L289 | シナリオ5 (`quota_exceeded`) 左上 | `p-1.5 rounded-lg bg-orange-500/10 text-orange-300` + 外枠 `border-orange-500/45` + `<Coins />` | 完全撤去 |

### 1-2. 半透明色付き背景 (`bg-*-{400,500,950}/<alpha>` 計71行・78箇所) ＆ 半透明色付き枠線 (`border-*-{400,500}/<alpha>` 計85行・85箇所) 全箇所棚卸し

アイコン箱（1-1）以外の全バッジ・チップ・色枠パネル・半透明色ボタンのファイル別・行番号別リスト：

- **`web/index.html` (1行)**:
  - `L13`: `selection:bg-emerald-500/30 selection:text-emerald-200`（蛍光エメラルド選択ハイライト）
- **`src/utils/format.tsx` (11行 — 全テーブルに波及する発生源)**:
  - `L103`: `allowed` → `bg-emerald-500/15 text-emerald-300 border-emerald-500/30`
  - `L110`: `dlp_redacted` → `bg-amber-500/15 text-amber-300 border-amber-500/35`
  - `L117`: `dlp_blocked` → `bg-rose-500/15 text-rose-300 border-rose-500/35`
  - `L124`: `quota_exceeded` → `bg-orange-500/15 text-orange-300 border-orange-500/35`
  - `L131`: `breaker_tripped` → `bg-rose-500/20 text-rose-200 border-rose-400/40`
  - `L138`: `rbac_denied` → `bg-purple-500/15 text-purple-300 border-purple-500/35`
  - `L145`: `auth_failed` → `bg-red-500/15 text-red-300 border-red-500/35`
  - `L161, L163, L167`: `getRoleBadgeClass` (`admin`: `bg-indigo-500/15 border-indigo-500/35`, `developer`: `bg-cyan-500/15 border-cyan-500/35`, `default`: `bg-emerald-500/15 border-emerald-500/35`)
  - `L185`: `renderHighlightedRedactions` → `bg-amber-500/20 text-amber-200 border border-amber-400/40`（※XSSフリー構造は維持しつつトークン色へ整理）
- **`src/App.tsx` (7行)**:
  - `L345`: ヘッダー `Proxy :8110 Active` チップ (`bg-slate-900 border border-emerald-500/30 text-emerald-300`)
  - `L355-356`: ヘッダー WebSocket 状態チップ (`border-cyan-500/35 text-cyan-300` / `border-amber-500/35 text-amber-300`)
  - `L438`: アクティブタブ背景塗り (`border-emerald-400 text-emerald-300 bg-emerald-500/8 rounded-t-lg`)
  - `L534, L536, L537`: Toast 3種枠線 (`border-emerald-500/50`, `border-rose-500/50`, `border-cyan-500/50`)
- **`src/components/OverviewTab.tsx` (10行 ※KPIアイコン箱6行除く)**:
  - `L277`: `8-Stage Guardrail Pipeline Active` チップ (`bg-emerald-500/15 text-emerald-300 border-emerald-500/30`)
  - `L290, L294, L298, L302, L306`: パイプライン図の5色枠チップ (`border-cyan-500/30`, `border-rose-500/30`, `border-amber-500/30`, `border-indigo-500/30`, `border-emerald-500/30`)
  - `L314`: `Launch Live Proxy Verification Lab` ボタン (`bg-emerald-500/20 hover:bg-emerald-500/30 border-emerald-500/40`)
  - `L400, L403`: KPI 3 内 `Masked` / `Blocked` チップ (`bg-amber-500/15 border-amber-500/30`, `bg-rose-500/15 border-rose-500/30`)
  - `L666`: Live Ticker 内 `{findingsCount} DLP` チップ (`bg-amber-500/15 text-amber-300 border-amber-500/30`)
- **`src/components/TenantsQuotasTab.tsx` (9行)**:
  - `L277, L282`: `BREAKER: OPEN` (`bg-rose-500/20 border-rose-400/40`) / `BREAKER: CLOSED` (`bg-emerald-500/15 border-emerald-500/30`)
  - `L395`: `Reset Usage & Breaker` ボタン (`bg-rose-500/15 hover:bg-rose-500/25 border-rose-500/30`)
  - `L427`: `crypto/subtle Constant-Time SHA-256` バッジ (`bg-emerald-500/10 border-emerald-500/25`)
  - `L435, L455`: ワンタイム秘密キーバナー (`bg-emerald-950/60 border-2 border-emerald-500/60`) ＆ `<code>` 枠 (`border-emerald-500/40`)
  - `L609, L613`: APIキー状態 `REVOKED` (`bg-rose-500/15 border-rose-500/30`) / `ACTIVE` (`bg-emerald-500/15 border-emerald-500/30`)
  - `L630`: `Revoke` ボタン (`bg-rose-500/15 hover:bg-rose-500/25 border-rose-500/30`)
- **`src/components/PoliciesGuardrailsTab.tsx` (20行)**:
  - `L260, L262, L264`: `getCategoryStyle` (`secret`: `bg-rose-500/15 border-rose-500/30`, `pii`: `bg-cyan-500/15 border-cyan-500/30`, `default`: `bg-purple-500/15 border-purple-500/30`)
  - `L359, L369, L379`: DLP 3モード選択カード (`border-amber-500/60 bg-amber-500/10`, `border-rose-500/60 bg-rose-500/10`, `border-cyan-500/60 bg-cyan-500/10`)
  - `L416`: DLPルールカードホバー枠 (`hover:border-emerald-500/50`)
  - `L444`: `Luhn Checksum` チップ (`bg-emerald-500/15 border-emerald-500/30`)
  - `L499, L526, L554, L582`: Circuit Breaker 4スライダー値バッジ（意味なく4色：`bg-rose-500/15 border-rose-500/30`, `bg-cyan-500/15 border-cyan-500/30`, `bg-amber-500/15 border-amber-500/30`, `bg-indigo-500/15 border-indigo-500/30`）
  - `L664, L694, L709`: RBAC タグクラウド（許可パス `bg-emerald-500/10 border-emerald-500/25`、拒否パス `bg-rose-500/15 border-rose-500/30`、許可モデル `bg-indigo-500/15 border-indigo-500/30`）
  - `L731`: `SSRF Guard` バッジ (`bg-emerald-500/15 border-emerald-500/30`)
  - `L769`: OIDC `ENABLED` バッジ (`bg-emerald-500/15 border-emerald-500/30`)
  - `L845`: `Validate YAML` ボタン (`bg-cyan-500/15 hover:bg-cyan-500/25 border-cyan-500/35`)
  - `L871-872`: YAML検証フィードバック枠 (`bg-rose-950/60 border-rose-500/50` / `bg-emerald-950/60 border-emerald-500/50`)
- **`src/components/LiveAuditTab.tsx` (11行)**:
  - `L133-134`: `Resume` / `Pause` ストリームボタン (`bg-amber-500/20 hover:bg-amber-500/30 border-amber-500/40` / `bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/35`)
  - `L256`: アクティブフィルタピル (`bg-cyan-500/20 text-cyan-200 border-cyan-400/50`)
  - `L306`: 監査テーブル選択行 (`bg-cyan-500/15`)
  - `L351`: テーブル内 `{f.rule_id}×{f.count}` チップ (`bg-amber-500/15 border-amber-500/30`)
  - `L413`: ドロワー `SSE Stream` チップ (`bg-emerald-500/15 border-emerald-500/30`)
  - `L454`: ドロワー遮断理由ボックス (`bg-rose-950/60 border-rose-500/40`)
  - `L560, L564`: ドロワーDLP検出カード (`border-amber-500/30`) ＆件数チップ (`bg-amber-500/15`)
  - `L591, L605`: ドロワー左右Diff枠（正常イベントでも常に左 `border-rose-500/30`・右 `border-emerald-500/30`）
- **`src/components/PlaygroundTab.tsx` (8行 ※シナリオ定義10行除く)**:
  - `L267`: `Zero Mock Stubs` バッジ (`bg-emerald-500/15 border-emerald-500/30`)
  - `L380-381`: 試行タイムラインカード (`bg-rose-950/60 border-rose-500/50` / `bg-emerald-950/40 border-emerald-500/35`)
  - `L430`: 上流受信ペイロード箱 (`border-emerald-500/35`)
  - `L464`: SSE結合応答箱 (`border-emerald-500/30`)
  - `L510`: 429クォータ超過詳細箱 (`bg-orange-950/40 border-orange-500/45`)
  - `L634`: `Inject Sample Secrets & PII` ボタン (`bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/35`)

### 1-3. 虹色配色（計11色系統混在：Tailwind有彩色8系統 257行・424トークン ＋ ECharts HEX 3色）

- **Tailwind有彩色ユーティリティ内訳（計8色系統・257行・424出現）**:
  - `emerald`: **163箇所** / `cyan`: **78箇所** / `rose`: **75箇所** / `amber`: **57箇所** / `indigo`: **18箇所** / `orange`: **15箇所** / `purple`: **13箇所** / `red`: **5箇所**
- **ECharts / CSS 直書き有彩色HEX（`OverviewTab.tsx:L40-48` `MODEL_COLORS` 等・計37行）**:
  - `#10b981` (emerald), `#06b6d4` / `#22d3ee` (cyan), `#6366f1` (indigo), `#f59e0b` (amber), `#f43f5e` (rose) に加え、**`#ec4899` (pink), `#8b5cf6` (violet), `#14b8a6` (teal)** の3色相が追加され、アプリ全体で **11有彩色ヒュー** が無秩序に混在している。
- **象徴的な色氾濫箇所**:
  - `OverviewTab.tsx:L335, L370, L396, L421, L444, L470`: 6大KPIカードの主数値自体がカードごとに **白 → シアン → アンバー → ローズ → インディゴ → エメラルド** の6色に塗り分けられ、異常値が全く識別できない。
  - `App.tsx:L374`, `OverviewTab.tsx:L490, L515, L595`, `TenantsQuotasTab.tsx:L211, L388, L414, L438`, `PoliciesGuardrailsTab.tsx:L275, L311, L464, L496, L612, L728, L763, L811`, `LiveAuditTab.tsx:L178, L194, L537, L582`, `PlaygroundTab.tsx:L254, L366, L411, L512, L617`: 全セクション見出し・補助ボタン先頭のLucideアイコン（25箇所）に毎回異なるネオン色が割り当てられている。
  - HTTPメソッド・URL・テナントID・コスト・レイテンシ等の通常データ列（`OverviewTab.tsx:L565, L663, L678, L680`, `TenantsQuotasTab.tsx:L258, L592, L597`, `PoliciesGuardrailsTab.tsx:L750, L751`, `LiveAuditTab.tsx:L326, L333, L365, L370`）まで常時 `text-cyan-300` / `text-emerald-300` / `text-amber-300` でネオン着色されている。

---

## 2. 監査項目2：禁止CSS・HTMLアンチパターン（機械スキャン全件リスト）

> **規約根拠**: `UNIVERSAL_UI_RULES.md` §2・§3、`ANTI_SLOP_PLAYBOOK.md` §0-7・§1-#1/#2/#13/#14・§2-5・§4-#1/#2/#10/#11/#12、`TOKEN_CHEATSHEET.css` §2・§7・§8。

### 2-1. `gradient`（radial / linear / ECharts LinearGradient）：計5行（5箇所）

1. `src/index.css:L48` (`.mission-grid-bg` ※`src/App.tsx:L314` でルート適用): `radial-gradient(circle at 15% 0%, rgba(16, 185, 129, 0.08), transparent 36%)`
2. `src/index.css:L49` (`.mission-grid-bg`): `radial-gradient(circle at 85% 0%, rgba(6, 182, 212, 0.08), transparent 36%)`
3. `src/index.css:L50` (`.mission-grid-bg`): `linear-gradient(to bottom, rgba(15, 23, 42, 0.4) 1px, transparent 1px)`
4. `src/index.css:L51` (`.mission-grid-bg`): `linear-gradient(to right, rgba(15, 23, 42, 0.4) 1px, transparent 1px)`
5. `src/components/OverviewTab.tsx:L161-171` (`timelineOption` series[0] `Allowed Requests` の `areaStyle.color`): `type: 'linear'`（`rgba(16, 185, 129, 0.28)` → `rgba(16, 185, 129, 0.01)` の縦グラデーション塗り）

### 2-2. `bg-clip-text` / `background-clip: text`：計0件
- 機械スキャン結果：**0件**（適合）。

### 2-3. `backdrop-blur-*` / `backdrop-filter`：計5行（5箇所）

1. `src/App.tsx:L316`: トップ固定 `<header>` — `bg-slate-950/90 backdrop-blur-md`
2. `src/App.tsx:L532`: Toast通知カード（コンテンツ浮遊面） — `rounded-xl p-3.5 border shadow-2xl ... backdrop-blur-md bg-slate-900/95`
3. `src/App.tsx:L571`: ログインモーダル背面オーバーレイ — `bg-black/75 backdrop-blur-xs`
4. `src/components/TenantsQuotasTab.tsx:L646`: クォータ編集モーダル背面オーバーレイ — `bg-black/70 backdrop-blur-xs`
5. `src/components/LiveAuditTab.tsx:L398`: 監査インスペクタードロワー背面オーバーレイ — `bg-black/65 backdrop-blur-xs`
- **是正方針**: Toastカード等のコンテンツ面は100%不透明（`--bg-elevated`）とし、モーダル背面も `TOKEN_CHEATSHEET.css` (`--bg-backdrop: rgba(1, 4, 9, 0.72)`) 準拠の単色ディミングへ統一してGPU負荷とブラー乱用を排除する。

### 2-4. 装飾 `@keyframes` / `animate-pulse` / `animate-ping`（および `prefers-reduced-motion` 欠落）

- **カスタム `@keyframes` 定義**: **0件**
- **常時反復する装飾アニメーション (`animate-pulse` / `animate-ping`)**: **計3行（3箇所） — 全撤去対象**
  1. `src/App.tsx:L346`: ヘッダー `Proxy :8110 Active` 内の緑ドット `w-2 h-2 rounded-full bg-emerald-400 animate-pulse`
  2. `src/components/OverviewTab.tsx:L584`: Live WebSocket Ticker 見出し横の波紋ドット `animate-ping absolute inline-flex h-full w-full rounded-full opacity-75`
  3. `src/components/TenantsQuotasTab.tsx:L278`: `BREAKER: OPEN` バッジ内の赤ドット `w-2 h-2 rounded-full bg-rose-400 animate-ping`
- **（参考）非同期処理中の機能的スピナー (`animate-spin`)**: **計5行（5箇所）**（`src/App.tsx:L422`, `src/components/TenantsQuotasTab.tsx:L398`, `src/components/PoliciesGuardrailsTab.tsx:L837`, `src/components/PlaygroundTab.tsx:L314, L730`）
- **【重大違反】`@media (prefers-reduced-motion: reduce)` 対応**: **`0件`（`src/index.css` に未実装）**。

### 2-5. `transition-all` / `transition: all`（＋ `duration-300` ＆ 素 `transition`）

- **`transition-all`（全件 `duration-300` = `300ms` 併用の二重規約違反）**: **計6行（6箇所）**
  1. `src/components/OverviewTab.tsx:L340`: KPI 1 許可率バー `bg-emerald-400 h-full transition-all duration-300`
  2. `src/components/OverviewTab.tsx:L344`: KPI 1 遮断率バー `bg-rose-500 h-full transition-all duration-300`
  3. `src/components/TenantsQuotasTab.tsx:L302`: 日次トークン進捗バー `h-full transition-all duration-300`
  4. `src/components/TenantsQuotasTab.tsx:L322`: 月次トークン進捗バー `h-full transition-all duration-300`
  5. `src/components/TenantsQuotasTab.tsx:L342`: 日次USD予算進捗バー `h-full transition-all duration-300`
  6. `src/components/TenantsQuotasTab.tsx:L366`: 月次USD予算進捗バー `h-full transition-all duration-300`
- **ホバー要素等への素 `transition`（Tailwind既定 `150ms` > ホバー上限 `0ms〜80ms`）**: **計31行（31箇所）**
  - `App.tsx:L393, L404, L420, L436` (4) / `OverviewTab.tsx:L314, L325, L360, L386, L411, L434, L460, L644` (8) / `TenantsQuotasTab.tsx:L251, L386, L395, L461, L558, L588, L630` (7) / `PoliciesGuardrailsTab.tsx:L297, L389, L414, L425` (4) / `LiveAuditTab.tsx:L131, L176, L192, L254, L304` (5) / `PlaygroundTab.tsx:L281, L310, L726` (3)。ホバー背景変化は `0ms`（即時）〜 `80ms` に是正する。

### 2-6. `hover:scale-*` / `hover:-translate-y-*` および 絵文字（Emoji）
- `hover:scale-*` / `hover:translate-*`: **0件**（適合）。
- 絵文字アイコン: **0件**（適合）。

### 2-7. `<div onClick>`（およびキーボード非対応の非ボタン対話要素 `<tr onClick>`）

- `<div onClick>`: **0件**（適合）。
- **キーボードTab到達不能な `<tr onClick>`**: **計2箇所**
  1. `src/components/OverviewTab.tsx:L638-644`: Live Ticker テーブル行 `<tr onClick={() => { onInspectEvent(ev); onNavigate('audit'); }} className="hover:bg-slate-800/60 cursor-pointer transition ...">`（内部に `<button>` がなく、`tabIndex={0}` や `onKeyDown` も未実装のためキーボード操作不可）
  2. `src/components/LiveAuditTab.tsx:L301-308`: 監査ログテーブル行 `<tr onClick={() => onSelectEvent(ev)} ...>`（※右端列 `L375-384` に `<button>` Eyeアイコンはあるが、行自体の `tabIndex` / `Enter` キー対応は未実装。なお E2E `windows_e2e_verify.js:L104-106` が `tr` クリックを実行するため、`<tr>` 要素と `onClick` 自体は維持した上でキーボード対応を付与すること）

### 2-8. `outline-none` / `focus:outline-none`（代替 `:focus-visible` リングなし）：計16行（16箇所）

- **プロジェクト内の `:focus-visible` 実装件数**: **`0件`（完全欠落）**
- **`focus:outline-none` でブラウザ標準アウトラインを消去し、`1px` 枠色変更のみで `2px` + `offset 2px` リングを持たないフォーム要素（全16箇所）**:
  - `src/components/TenantsQuotasTab.tsx`: `L501` (Key Label input), `L515` (User ID input), `L526` (Tenant select), `L546` (Role select), `L678` (Daily Token input), `L693` (Monthly Token input), `L709` (Daily USD input), `L727` (Monthly USD input) — **8箇所**
  - `src/components/PoliciesGuardrailsTab.tsx`: `L891` (`gatekeep.yaml` textarea) — **1箇所**
  - `src/components/LiveAuditTab.tsx`: `L212` (Search input), `L230` (Tenant filter select) — **2箇所**
  - `src/components/PlaygroundTab.tsx`: `L654` (Caller Role select), `L668` (HTTP Method select), `L684` (Target Path input), `L698` (Repeat input), `L721` (Custom Prompt textarea) — **5箇所**
- **追加指摘（デスクトップ道具クローム規律）**: ナビ・タブ・ツールバー・KPIラベルへの `user-select: none` (`select-none`) 指定が **`0件`**。

---

## 3. 監査項目3：タイポグラフィ・ウェイト・等幅乱用・数値桁揃え

> **規約根拠**: `UNIVERSAL_UI_RULES.md` §2「基準本文 `13px〜14px`」「ウェイトは `400 / 500 / 600` の3種のみ（`300` 以下・`700` 以上は禁止）」「モノスペースの乱用禁止」「数値列は `tabular-nums`（右揃え）」、`ANTI_SLOP_PLAYBOOK.md` §2-4、`DESKTOP_PRO_TOOL_PLAYBOOK.md` §3-4。

### 3-1. 禁止ウェイト `700` 以上（`font-bold` 25行 ＋ `<strong>` 11行 ＝ 計36箇所）および `300` 以下（0件）

- `font-extrabold` (`800`) / `font-black` (`900`): **0件**
- `font-thin` (`100`) / `font-extralight` (`200`) / `font-light` (`300`): **0件**
- **`font-bold` (`700`) 使用箇所（全25行 — `font-semibold` `600` または `font-medium` `500` へ降格対象）**:
  - `src/App.tsx` (4行): `L327` (`GateKeep` ロゴ文字), `L395` (`EN` トグル), `L406` (`JA` トグル), `L581` (`GateKeep Admin Login` 見出し)
  - `src/components/OverviewTab.tsx` (6行): `L335, L370, L396, L421, L444, L470`（6大KPIカードの主数値すべて）
  - `src/components/PoliciesGuardrailsTab.tsx` (5行): `L499, L526, L554, L582`（Breaker 4スライダーの値チップ）, `L637`（RBACロール名チップ）
  - `src/components/LiveAuditTab.tsx` (2行): `L142` (`+{pausedQueueCount}` バッジ), `L563` (DLP `f.rule_id`)
  - `src/components/PlaygroundTab.tsx` (8行): `L295` (5シナリオカード `<h3>`), `L336` (結果HTTP判定バッジ), `L385` (`Attempt #{att.attempt}`), `L387` (`HTTP {att.status}`), `L521, L527, L533, L540` (429クォータ統計値4箇所)
- **`<strong>` 要素による暗黙 `font-weight: 700/bolder`（全11行 — `<span className="font-medium|font-semibold">` へ置換対象）**:
  - `src/App.tsx:L380` (`¥{usdToJpy}`) / `src/components/OverviewTab.tsx:L476` (P95値) / `src/components/TenantsQuotasTab.tsx:L225` (FX Rate値) / `src/components/LiveAuditTab.tsx:L160` (件数), `L455` (`Guardrail Block Reason:`), `L501` (HTTP Method), `L509` (Model名), `L517` (Total tokens), `L523` (Cost USD), `L525` (Latency) / `src/components/PlaygroundTab.tsx:L346` (`{result.scenario}`)

### 3-2. `font-mono` / `monospace` 全144行の精査と「見出し・ラベル・ボタン・バッジ・テーブル一括指定」乱用箇所（約78箇所）

現行UIでは全144行（`index.css:L17` 定義1行 + JSX `font-mono` 138行 + ECharts `fontFamily: 'monospace'` 5行）で等幅フォントが使われており、本来の正当用途（YAMLコード、Request ID、キーPrefix、正規表現、JSONペイロード `<pre>` 等 約66箇所）を超えて、**UIラベル・日本語見出し・ボタン・ステータスバッジ・テーブル全体**に乱用されている：

1. **ヘッダーバッジ・言語切替ボタン・フッター全文への乱用 (`src/App.tsx` 7箇所)**:
   - `L345` (`Proxy :8110 Active`), `L353` (`WebSocket Live Stream Connected`), `L367` (`Hot-Reload #...`), `L379` (`USD/JPY`), `L385` (`EN`/`JA` 切替ボタングループ), `L450` (タブ件数ピル), `L515` (`<footer>` 宣伝テキスト全文)
   - さらに `L593, L604` のログインモーダル Username / Password `<input>` まで `font-mono` 化。
2. **ステータスバッジ・ロールバッジ・モードバッジ・言い訳ラベルへの乱用 (28箇所)**:
   - `OverviewTab.tsx`: `L281` (パイプライン7箱全体), `L348` (`Allowed` / `Blocked` ラベル行), `L376` (`Tokens:` / `総トークン:` ラベル行), `L399` (`Masked` / `Blocked` チップ), `L424` (`Circuit Breaker` / `サーキットブレーカー` 行), `L447, L452` (`403 RBAC` 等), `L473` (`AVG` / `P95` 行), `L503` (`FX` バッジ)
   - `TenantsQuotasTab.tsx`: `L224` (`FX Rate` バッジ), `L262` (`日次リセット:` / `月次リセット:` の日本語ラベルを含むメタ行), `L277, L282` (`BREAKER: OPEN/CLOSED`), `L427` (`Constant-Time SHA-256`), `L477` (`セキュリティ通知: ...` の日本語説明文全文), `L600` (ロールバッジ), `L607` (`REVOKED` / `ACTIVE` バッジ)
   - `PoliciesGuardrailsTab.tsx`: `L397` (`Log & Pass-Through` 等バッジ), `L437` (`SECRET` / `PII` カテゴリバッジ), `L444` (`Luhn Checksum`), `L499, L526, L554, L582` (`calls` 等スライダー値チップ), `L513, L541, L569, L597` (`2 (Strict)` 等スライダー目盛), `L637` (ロール名バッジ), `L643` (`RPM Limit:` ラベル行), `L731` (`SSRF Guard`), `L767` (`STANDBY (CONFIGURED)`)
   - `LiveAuditTab.tsx`: `L142` (`+N` キューバッジ), `L155` (`リアルタイム接続中 · N 件表示` の日本語ステータス全文), `L405` (ドロワー判定バッジ), `L413` (`SSE Stream` バッジ)
   - `PlaygroundTab.tsx`: `L267` (`Zero Mock Stubs` バッジ), `L290` (`Spoof Stripped` 等バッジ), `L336` (HTTP判定バッジ), `L342` (`Latency:` バッジ), `L345` (`Scenario:` バッジ), `L710` (`SSE Stream` チェックボックスラベル)
3. **セクション内日本語/英語ラベル・説明文・LLM自然文回答への親要素一括 `font-mono` 汚染 (24箇所)**:
   - `PoliciesGuardrailsTab.tsx`: `L657, L688, L703`（`許可パス:` / `許可メソッド:` / `明示拒否パス:` / `許可LLMモデル:` の日本語ラベルごと `font-mono`）、`L777`（OIDC `Provider:` 等のカード全体）、`L869`（YAML検証成功・エラーの日本語メッセージ全文）
   - `LiveAuditTab.tsx`: `L454`（`ガードレール遮断理由:` アラート全体）、`L465, L494`（ドロワー内 Principal / Upstream 会計カードの全キーラベル）、`L543` (`rules matched`), `L549`（`このリクエストでは機密キーや個人情報パターンは検出されませんでした。` の日本語説明文）、`L592, L606`（Diff左右の日本語小見出し `1. マスク前...` / `2. 上流受信...`）
   - `PlaygroundTab.tsx`: `L378`（Attemptカード全体）、`L419, L431, L465, L484, L558, L580`（証拠レポート内6箇所の日本語/英語小見出しバー）、**`L478`（SSEで結合されたLLMの自然言語回答テキスト `result.assembled_answer` にまで `font-mono` 適用）**、`L518`（429クォータ統計グリッド全体）
4. **テーブル `<table>` / `<thead>` 列見出し / `<tbody>` 全体への一括 `font-mono` 適用 (7箇所)**:
   - `OverviewTab.tsx:L543` (`<table className="w-full text-xs font-mono">` — 日本語見出し `モデル / トークン / コスト` まで等幅)
   - `OverviewTab.tsx:L623` (`<thead>` `時刻 / 判定 / テナント...`) ＆ `L633` (`<tbody className="... font-mono">`)
   - `TenantsQuotasTab.tsx:L572` (`<thead>` `プレフィックス / ラベル / ユーザーID...`)
   - `PoliciesGuardrailsTab.tsx:L738` (`<table className="w-full text-xs font-mono">` — `サービス / プレフィックス / 転送先URL`)
   - `LiveAuditTab.tsx:L280` (`<thead>` `時刻 / ステータス...`) ＆ `L291` (`<tbody className="... font-mono">`)
5. **フォーム `<select>` や ECharts ラベルへの乱用 (12箇所)**:
   - `<select>` への `font-mono`: `TenantsQuotasTab.tsx:L526, L546`, `LiveAuditTab.tsx:L230` (`すべてのテナント`), `PlaygroundTab.tsx:L654, L668` (5箇所)
   - ECharts 軸・凡例・ドーナツラベルへの `fontFamily: 'monospace'`: `OverviewTab.tsx:L130, L140, L147, L245, L263` (5箇所)
   - モーダル副題への `font-mono`: `TenantsQuotasTab.tsx:L653` (テナント表示名 `{editingTenant.name}` ごと等幅)

### 3-3. `tabular-nums`（`font-variant-numeric: tabular-nums`）欠落箇所：プロジェクト全体で `0件`（全面欠落）

`index.css` にも全TSXファイルにも `tabular-nums` が **1箇所も指定されていない**。UIフォントをサンセリフ（`--font-sans`）に正す際、桁揺れ防止のため以下の全数値要素に `tabular-nums`（テーブル数値列は `tabular-nums text-right`）の付与が必須である：

- **`src/App.tsx`**: 為替レート `¥{usdToJpy.toFixed(1)}` (`L380`)、Uptime属性 (`L370`)、監査イベント件数バッジ (`L450`)
- **`src/components/OverviewTab.tsx`**: 6大KPI全主数値＆内訳件数・割合・コスト・レイテンシ (`L335, L349, L352, L370, L373, L378, L396, L401, L404, L421, L444, L448, L449, L453, L470, L476`)、FXレート (`L504`)、モデル内訳表のTokens列・Cost USD/JPY列 (`L561, L565, L566`)、Live Tickerの時刻・HTTPコード・DLP件数・Tokens/Cost・Latency列 (`L647, L654, L668, L676-678, L681`)
- **`src/components/TenantsQuotasTab.tsx`**: FXレート (`L225`)、日次/月次リセット残り時間 (`L265, L269`)、4ゲージの `%` および `used / limit` トークン・USD・JPY全数値 (`L297, L307-308, L317, L327-328, L337, L348, L351, L361, L372, L375`)、APIキー表の作成日時・最終利用日時 (`L619, L622`)、クォータ編集モーダルの4数値 `<input>` ＆ JPY換算値 (`L678, L693, L709, L712, L727, L730`)
- **`src/components/PoliciesGuardrailsTab.tsx`**: 有効DLPルール件数 (`L317-318`)、Circuit Breaker 4スライダーの現在値・最小/最大目盛 (`L500, L514-516, L527, L542-544, L555, L570-572, L583, L598-600`)、RBAC `rpm_limit` 入力 (`L651`)
- **`src/components/LiveAuditTab.tsx`**: 未処理キュー件数 (`L143`)、表示件数 (`L160`)、監査テーブルの時刻・HTTPコード・DLP件数・Tokens/Cost・Latency列 (`L311, L319, L353, L362-366, L371`)、ドロワー内の日時・Tokens (In/Out/Total)・Cost USD/JPY・Latency・DLP一致件数 (`L438, L515-517, L523-526, L544, L565`)
- **`src/components/PlaygroundTab.tsx`**: 結果HTTPステータス・Latency (`L339, L343`)、各Attempt番号・HTTPコード・Latency (`L385, L393, L398`)、SSEトークン・コスト・チャンク件数 (`L472-474, L487`)、429クォータ詳細の5数値 (`L522, L528, L534-535, L541-542`)、Repeat連打数 `<input>` (`L698`)

### 3-4. タイポ尺度・字間の追加違反
- **最小 `11px` 未満の `text-[10px]` 乱用**: **計34行（34箇所）**（`App.tsx` 3, `OverviewTab.tsx` 4, `TenantsQuotasTab.tsx` 2, `PoliciesGuardrailsTab.tsx` 10, `LiveAuditTab.tsx` 7, `PlaygroundTab.tsx` 8）。`TOKEN_CHEATSHEET.css` の最小トークン `--text-xs` (`11px`) 以上へ引き上げる必要がある。
- **小見出しへの機械的 `tracking-tight`**: `src/App.tsx:L327` の `text-base` (`16px`) に `tracking-tight (-0.025em)` が付与されている（Kumo規約では `20px` 以上の大見出し・KPI数値のみ負の字間を許容）。

---

## 4. 監査項目4：角丸・二重ボーダー・シャドウ・パディング

> **規約根拠**: `UNIVERSAL_UI_RULES.md` §2「角丸上限：Badge `4px`、Button/Input `6px`、Card `8px`、Modal `12px`」「二重ボーダー（Card-in-Card）禁止」「通常パネルの `box-shadow` は `none`」「`4px` グリッド厳守・光学非対称パディング（縦 < 横）」、`ANTI_SLOP_PLAYBOOK.md` §1-#3/#4/#7/#12・§2-3/#2-5。

### 4-1. 過大角丸（`rounded-2xl` 3行 / `rounded-xl` 52行 / `rounded-full` 17行 / コントロール `rounded-lg` 69行）

1. **`rounded-2xl` (`16px` — 業務UIで全面禁止、Modal上限 `12px` 超過)：計3行（3箇所）**
   - `src/App.tsx:L574`: 管理者ログインモーダル外枠 (`rounded-2xl p-6 shadow-2xl`)
   - `src/components/TenantsQuotasTab.tsx:L647`: クォータ編集モーダル外枠 (`rounded-2xl p-5 shadow-2xl`)
   - `src/components/PlaygroundTab.tsx:L331`: 通常ページ内パネルである実行結果レポート外枠 (`rounded-2xl p-5 shadow-xl`)
2. **`rounded-xl` (`12px` — Card上限 `8px`・Button/Input上限 `6px` 超過)：計52行（52箇所）**
   - `src/App.tsx` (3行): `L322` (ブランド盾アイコン箱), `L532` (Toastカード), `L577` (ログインLockアイコン箱)
   - `src/components/OverviewTab.tsx` (10行): `L275` (パイプラインバナー), `L325, L360, L386, L411, L434, L460` (6大KPIカード), `L486, L511` (ECharts 2パネル), `L579` (Live Tickerパネル)
   - `src/components/TenantsQuotasTab.tsx` (4行): `L251` (テナントカード外枠), `L410` (API Key Vault外枠), `L435` (ワンタイムキー表示バナー), `L489` (キー発行フォーム箱)
   - `src/components/PoliciesGuardrailsTab.tsx` (14行): `L271` (上部ポリシーバー), `L307` (DLP外枠), `L389` (DLP 3モードカード), `L460` (Breaker外枠), `L493, L521, L549, L577` (Breaker 4スライダー箱), `L609` (RBAC外枠), `L633` (RBACロール箱), `L725` (Upstreams外枠), `L760` (OIDC外枠), `L807` (YAMLエディタ外枠), **`L891` (`<textarea>` にまで `rounded-xl`)**
   - `src/components/LiveAuditTab.tsx` (8行): `L125` (監査ツールバー外枠), `L268` (監査テーブル外枠), `L454, L465, L494, L534, L591, L605` (ドロワー内の入れ子6カード)
   - `src/components/PlaygroundTab.tsx` (13行): `L251` (Introバナー), `L281` (5シナリオカード), `L378` (Attempt箱), `L418, L430` (ペイロード比較2箱), `L464, L483` (SSE 2箱), `L510` (429クォータ箱), `L557, L579` (ヘッダー比較2箱), `L613` (カスタムテスター外枠), **`L721` (`<textarea>` に `rounded-xl`)**, **`L726` (`Send Through Proxy` `<button>` に `rounded-xl`)**
3. **`rounded-full` (`9999px`)：計17行（うちドット8行・トグルスイッチ2行を除く ピル/太バー乱用 7行）**
   - **是正対象のピル・太ゲージ（7行）**:
     - `src/App.tsx:L450`: Auditタブ件数ピル (`rounded-full bg-slate-800`) → `4px` (`rounded-xs`/`--radius-xs`) へ
     - `src/components/OverviewTab.tsx:L338`: KPI 1 プログレスバー (`h-1.5 rounded-full`)
     - `src/components/TenantsQuotasTab.tsx:L300, L320, L340, L364`: テナント4本の太い進捗バー (`h-2 rounded-full`)
     - `src/components/LiveAuditTab.tsx:L254`: アクションフィルタ7個のピルボタン (`px-3 py-1 rounded-full`) → コンパクト `4px〜6px` チップ/セグメントへ
   - （参考：極小ステータスドット `App.tsx:L346`, `OverviewTab.tsx:L556, L584, L589, L653`, `TenantsQuotasTab.tsx:L278, L283`, `LiveAuditTab.tsx:L318` 計8行、およびトグルノブ `PoliciesGuardrailsTab.tsx:L425, L429` 2行）
4. **コントロール・小要素の `rounded-lg` (`8px` > Button/Input上限 `6px`)：計69行**
   - 全 `<input>` / `<select>` / `<button>` / ヘッダーバッジに一律 `rounded-lg` (`8px`) が指定されており、`TOKEN_CHEATSHEET.css` の `--radius-sm: 6px`（小バッジは `--radius-xs: 4px`）より1段緩い。また外枠カードと内側要素で同心円計算（`外側radius > 内側radius`）が崩れている箇所がある。

### 4-2. Card-in-Card（入れ子枠線・二重/三重ボーダー）：計8構造パターン

1. **`OverviewTab.tsx` 空状態の二重枠 (`L511 → L536`, `L579 → L613`)**: 外枠 `border-slate-800 rounded-xl` カードの中にさらに `border border-dashed border-slate-800 rounded-lg` の内枠を描画。
2. **`TenantsQuotasTab.tsx` テナント4ゲージ箱 (`L251 → L293, L313, L333, L357`)**: テナントカード外枠 (`border-slate-800 rounded-xl p-4`) の中に4つの小カード (`bg-slate-950/60 border-slate-800/80 rounded-lg p-3`) が並び、**4テナントで計16個の箱内箱**を形成。
3. **`TenantsQuotasTab.tsx` API Key Vault (`L410 → L435 → L455`, `L410 → L489`)**: Vault外枠 (`border-slate-800 rounded-xl p-5`) の中に、**`border-2`（2px太枠違反）** のワンタイム表示バナー (`L435` → さらに内側に `border-emerald-500/40` の `<code>` `L455` で**三重枠線**)、およびキー発行フォーム枠 (`L489` `border-slate-800 rounded-xl p-4`) が入れ子。
4. **`PoliciesGuardrailsTab.tsx` DLPセクション (`L307 → L389 ×3, L414 ×12 → L437/L444/L449`)**: DLP外枠カードの中に3モードカード (`rounded-xl border`) と12ルールカード (`rounded-lg border`) の **計15枚のサブカード**、さらに各ルールカード内に3つの `border` 付きタグが三重入れ子。
5. **`PoliciesGuardrailsTab.tsx` Circuit Breaker (`L460 → L493, L521, L549, L577`)**: 外枠カードの中にスライダー1本ごとの個別 `rounded-xl border` カード4箱が入れ子。
6. **`PoliciesGuardrailsTab.tsx` RBAC Matrix & OIDC (`L609 → L633 ×3`, `L760 → L777`)**: 本来1枚の比較テーブルで描くべきRBAC権限が外枠カード＋ロール別3カード＋内部枠付きチップの三重入れ子。OIDCも外枠カード (`L760`) の中に内枠ボックス (`L777`)。
7. **`LiveAuditTab.tsx` インスペクタードロワー (`L399 → L454, L465, L494, L534 → L560, L591, L605`)**: ドロワー内に6個の `rounded-xl border` 箱が並び、特にDLP一致セクションはドロワー (`L399`) → 親カード (`L534`) → ルール子カード (`L560`) の**三重枠線**。
8. **`PlaygroundTab.tsx` 実行結果レポート (`L331 → L378, L418, L430, L464, L483 → L495, L510 → L519..L545, L557, L579`)**: `rounded-2xl` 外枠の中に最大11個の `rounded-xl border` カードが入り、SSEチャンク (`L483 → L495`) と429クォータ統計 (`L510 → L519..L545`) は**三重入れ子**。

### 4-3. 通常カード・ボタンの `shadow-*` 乱用：計11行（16トークン、うち非浮上要素への禁止影 7箇所）

| ファイル | 行番号 | 要素区分 | 検出クラス | 判定 |
| :--- | :--- | :--- | :--- | :--- |
| `src/App.tsx` | L322 | ヘッダー盾アイコン箱（非浮上） | `shadow-inner shadow-emerald-500/20` | **禁止（削除）** |
| `src/components/OverviewTab.tsx` | L275 | パイプラインバナー（非浮上） | `shadow-lg shadow-black/20` | **禁止（削除）** |
| `src/components/TenantsQuotasTab.tsx` | L435 | ワンタイムキー表示バナー（非浮上） | `shadow-lg shadow-emerald-950/40` | **禁止（削除）** |
| `src/components/PoliciesGuardrailsTab.tsx` | L271 | ポリシー上部アクションバー（非浮上） | `shadow-lg` | **禁止（削除）** |
| `src/components/PoliciesGuardrailsTab.tsx` | L297 | Apply Guardrail Policies ボタン（非浮上） | `shadow-md shadow-emerald-950/50` | **禁止（削除）** |
| `src/components/PlaygroundTab.tsx` | L283 | 選択中シナリオカード（非浮上） | `shadow-lg shadow-emerald-950/40` | **禁止（削除）** |
| `src/components/PlaygroundTab.tsx` | L331 | 実行結果レポート外枠（非浮上） | `shadow-xl` | **禁止（削除）** |
| `src/App.tsx` | L532, L574 | Toast / ログインモーダル（浮上要素） | `shadow-2xl` ×2 | `--shadow-popover` / `--shadow-modal` へ適正化 |
| `src/components/TenantsQuotasTab.tsx` | L647 | クォータ編集モーダル（浮上要素） | `shadow-2xl` | `--shadow-modal` へ適正化 |
| `src/components/LiveAuditTab.tsx` | L399 | インスペクタードロワー（浮上要素） | `shadow-2xl` | `--shadow-modal` へ適正化 |

### 4-4. 均等パディング（計61行）および `4px` グリッド違反・無効クラス

- **上下左右均等パディング (`p-3`〜`p-6`)：計61行（61箇所）**
  - 内訳：`p-6` (`24px`) **2行** (`App.tsx:L574`, `LiveAuditTab.tsx:L399`) / `p-5` (`20px`) **10行** (`TenantsQuotasTab.tsx:L410, L647`, `PoliciesGuardrailsTab.tsx:L307, L460, L609, L725, L760, L807`, `PlaygroundTab.tsx:L331, L613`) / `p-4` (`16px`) **25行** / `p-3.5` (`14px`) **15行** / `p-3` (`12px`) **9行**。
  - テキストを含むカード・ボタンは `px-5 py-4` (`20px / 16px`) や `px-3 py-1.5` (`12px / 6px`) 等の光学非対称パディング（`縦 < 横`）へ是正する。
- **`4px` グリッド外の端数・存在しない無効クラス**:
  - `14px` 端数（`p-3.5` 15箇所 + `gap-3.5` 5箇所 + `space-y-3.5` 4箇所 ＝ **計24箇所**）および `p-2.5` (`10px`) 5箇所。
  - **Tailwind未定義の無効クラス `py-0.2` が4箇所残存**: `src/App.tsx:L450`, `src/components/OverviewTab.tsx:L666`, `src/components/LiveAuditTab.tsx:L142, L351`（CSS出力されず無効化されているバグ）。

---

## 5. 監査項目5：情報設計・初見3秒アフォーダンス・4状態分離・グラフ破綻・レスポンシブ

> **規約根拠**: `UNIVERSAL_UI_RULES.md` §2「1画面1主役」「初見3秒アフォーダンス」「4状態の明示分離」「狭幅・レスポンシブ耐性」、`ANTI_SLOP_PLAYBOOK.md` §1-#6/#14/#15・§3・§5-#16/#20、`DESKTOP_PRO_TOOL_PLAYBOOK.md` §1・§3。

### 5-1. 装飾8段階パイプライン図（論理矛盾つきREADME装飾）
- **`src/components/OverviewTab.tsx:L275-321`**:
  - 見出しチップで `8-Stage Guardrail Pipeline Active`（`8段階ガードレール・パイプライン稼働中`）と宣言しながら、横並びチップは `1.HeaderSanitize` → `2.Auth(SHA256/OIDC)` → `3.RBAC+RPM` → `4.LoopBreaker` → `5.DLP:redact` → `6.Quota(USD/JPY)` → `7.Proxy(SSE/WS)` の **7個しか存在しない**。
  - クリック操作もメトリクス連動もなく、ファーストビュー最上段の貴重な垂直領域（約60px）と視覚的注意を奪っているため、バナーごと完全撤去する。

### 5-2. 言い訳バッジ・自己宣伝コピー（計7種）
1. `src/components/PlaygroundTab.tsx:L267-270`: `Zero Mock Stubs · Live Loopback Execution`（AI生成デモ特有の自己弁護バッジ）
2. `src/components/TenantsQuotasTab.tsx:L427-430`: `crypto/subtle Constant-Time SHA-256`（Go標準パッケージ名の誇示バッジ）
3. `src/components/TenantsQuotasTab.tsx:L477-482`: `Security Notice: GateKeep computed the hex SHA-256 digest and persisted only the hash + 16-char prefix in SQLite WAL.`（冗長な内部実装解説）
4. `src/components/PoliciesGuardrailsTab.tsx:L731-734`: `SSRF Guard`（操作不能な飾りバッジ）
5. `src/components/LiveAuditTab.tsx:L596, L613`: Diff枠右上の `Zero Raw Secrets Stored` / `Forwarded Safely`
6. `src/components/PlaygroundTab.tsx:L438-441`: `Sanitized & Verified` / `Blocked Before Upstream!`
7. `src/App.tsx:L515-524`: フッターの `GateKeep Open-Source Single-Binary Security Proxy · Go ReverseProxy + Pure-Go SQLite WAL + RE2 DLP` 技術宣伝コピー2行

### 5-3. 冗長サブタイトル・解説ポエム・日英二重併記（計20箇所以上）
- **常時露出している2行説明 `<p>` 群**:
  - `App.tsx:L334-338`（ヘッダーキャッチコピー）、`App.tsx:L582`（ログイン副題）
  - `OverviewTab.tsx:L496-501`（Timeline解説）、`L521-526`（Model配分解説）、`L537-540` / `L614-617`（`<1ms!` 等の煽り入り空状態文）
  - `TenantsQuotasTab.tsx:L217-222`（プリフライト予算解説）、`L420-425`（Bearer認証解説）、`L439-442`（`NEVER stored on disk` 強調見出し）
  - `PoliciesGuardrailsTab.tsx:L284-289`（Atomic pointer swap解説）、`L316-321`（DLP解説）、`L354-380`（DLP 3モードの長文解説3本）、`L469-474`（Breaker SHA-256解説）、`L618-623`（RBACヘッダー除去解説）、`L822-827`（YAML SSRF 169.254.169.254解説）
  - `PlaygroundTab.tsx:L251-271`（Lab Introバナー丸ごと冗長）、`L127-187`（5シナリオ各140字の長文説明）、`L622-627`（カスタムテスター解説）
- **日本語モード (`lang === 'ja'`) 時の日英二重表記ノイズ**:
  - `App.tsx:L443-448`: `Overview (リアルタイム概要)` 等の括弧書き併記でタブ幅が肥大化。
  - `PlaygroundTab.tsx:L295-300`: 英語 `sc.title` の直下にシアン色の日本語 `sc.jaTitle` を2段重ね表示。
  - `PoliciesGuardrailsTab.tsx:L850, L862`: `Validate YAML (検証)`、`Save & Hot-Reload (保存・即時反映)` の二重表記。

### 5-4. Primary CTA 乱立と主導線（3秒アフォーダンス）の分散
- **規約違反**: ソリッドアクセント塗り `bg-emerald-500` が **12箇所**、さらに半透明色塗りアクションボタンが多数同時配置され、「今どのボタンを押すべきか」の優先順位が崩壊している：
  - **全画面共通の干渉 (`App.tsx:L395, L406`)**: ヘッダー右上の `EN` / `JA` 言語トグルが常時 `bg-emerald-500 text-slate-950 font-bold`（Primary CTA色）で発光しており、各画面本来の主ボタンから視線を奪っている。
  - **`PoliciesGuardrailsTab.tsx`**: 上部の `Apply Guardrail Policies` (`L297` `bg-emerald-500`) と下部の `Save & Hot-Reload` (`L857` `bg-emerald-500`) の **2つのソリッドPrimary CTA** に加え、12個の緑トグル (`L426` `bg-emerald-500`) とシアン塗り `Validate YAML` (`L845`) が同一ページに競合。構造化GUI設定とRaw YAMLエディタをタブまたは折りたたみ（Progressive Disclosure）で分離し、表示中の主CTAを1個に絞るべきである。
  - **`TenantsQuotasTab.tsx`**: 破壊的操作である `Reset Usage & Breaker` (`L395` 赤塗り×4枚) と `Revoke` (`L630` 赤塗り×N行) が常時色付きで露出し、`Issue API Key` (`L558` `bg-emerald-500`) と競合している（破壊的操作は通常無彩色枠＋ホバー/確認ダイアログ化すべき）。

### 5-5. `loading / error / empty / content` 4状態未分離箇所（全画面横断の構造欠陥）

| コンポーネント | 箇所 | 現行の挙動（欠陥内容） | 必要な4状態分離 |
| :--- | :--- | :--- | :--- |
| `src/App.tsx` | `L137-189` (`refreshAll`, `refreshLiveTelemetry`) | `initialLoading` も `fetchError` state も存在しない。`401` 以外のAPI失敗（500エラー・通信断）を `catch` で無言握りつぶし、`stats=null`, `tenants=[]`, `auditEvents=[]` のまま子タブを描画する。 | 初回ロード中 (`loading`)・API取得失敗 (`error` バナー＋再試行ボタン)・データ0件 (`empty`)・正常 (`content`) を明示分離する。 |
| `OverviewTab.tsx` | `L58-69`, `L535-541`, `L612-618` | `stats === null`（未ロード/失敗時）でも `?? 0` フォールバックにより **「総リクエスト `0`・許可率 `100.0%`」の正常値として偽装表示**し、モデル表とTickerには `Empty` 文言を表示する。 | `stats === null && loading` 時はスケルトン、`error` 時はエラー表示、実データ0件時のみ簡潔な `Empty` を出す。 |
| `TenantsQuotasTab.tsx` | `L230-405`, `L570-641` | `tenants` / `keys` 配列に対し **`loading`・`error`・`empty` の分岐が一切なく（0箇所）**、未取得時は空のグリッドと見出し行だけの空 `<table>` が露出する。 | テナント一覧・APIキー一覧それぞれに `loading` / `error` / `empty` 状態を実装する。 |
| `PoliciesGuardrailsTab.tsx` | `L60-118`, `L120-137`, `L409-456`, `L627-718` | `policies === null` の間、初期空配列 `rules: []`, `roles: {}` で描画されるため **`0 of 0 detectors armed`・RBAC欄が完全空白**になる。`loadRawYaml` 失敗時もToastのみで `<textarea>` が空欄化し誤保存リスクがある。 | `policies === null` / `loadingYaml` 時のローディング表示と、取得失敗時の編集ロック＆再読込UIを分離する。 |
| `LiveAuditTab.tsx` | `L268-275` | 初回フェッチ中もAPIエラー時もすべて `filteredEvents.length === 0` に合流し、「条件に一致する監査イベントがありません」と誤表示する。 |①初期ロード中、②取得エラー、③総イベント0件、④フィルタ一致0件（フィルタ解除導線つき）を分離する。 |
| `PlaygroundTab.tsx` | `L200-217`, `L330` | 未実行時の結果領域プレースホルダ（`empty`）がなく実行後に突然巨大パネルが出現してレイアウトが大きく縦シフトする。API失敗時もToastのみで結果枠に `error` 状態が残らない。 | 結果ペインの骨格を常設または安定配置し、`idle(empty)` / `running(loading)` / `error` / `result(content)` を明示する。 |

### 5-6. ドーナツグラフ文字見切れ（`docs/screenshots/01-overview.png` 実測検証）＆二軸チャート問題
1. **`01-overview.png` ドーナツグラフ左端ラベル切断（`OverviewTab.tsx:L213-271, L530-575`）**:
   - **実測事実**: `1520×960` スクリーンショット `01-overview.png` 右パネル左半分において、ドーナツグラフの外引き出しラベル `gpt-4o-mini` / `100%` がキャンバス左境界で完全にクリップされ、**`t-4o-mini`** および **`0%`**（先頭の `gp` と `10` が欠落）として描画されている。
   - **構造原因**: `xl:col-span-5` カードをさらに `md:col-span-6` で左右二分割した幅約 `260px` の狭小キャンバスに `radius: ['52%', '76%']` の円を描き、外側に `label: { show: hasData, formatter: '{b}\n{d}%' }` を出したことによる物理的な横幅不足。
   - **情報の三重重複**: 同一カード内に ①ドーナツ外ラベル (`gpt-4o-mini`)、②下部 `legend` (`gpt-4o-mini`)、③右テーブル1列目 (`gpt-4o-mini`) と同じモデル名が3回重複描画されている。ドーナツ外ラベルと下部凡例を廃止（または横棒比率バー＋単一テーブルへ統合）すれば見切れと重複を同時に根絶できる。
2. **タイムライン二軸チャートの視覚過密（`OverviewTab.tsx:L72-211`）**:
   - 平滑曲線 (`smooth: 0.35`)＋エメラルド縦グラデーション面積塗り＋角丸アンバー棒＋角丸ローズ棒＋シアン破線ダイヤモンドマーカーの4系列2軸が重なり、シアン着色の右Y軸名 `Tokens` (`L144-147`) と右上凡例 `Consumed Tokens` (`L113-119`, `grid.top: 38`) が密集している。

### 5-7. 狭幅（`390×844` / `768×1024`）での横溢れ・レイアウト崩れ要因（計6箇所）
1. **ルート `overflow-x: hidden` による無言クリッピング (`src/index.css:L14`)**: `body { overflow-x: hidden; }` が設定されているため、子要素が横幅を超過した際にスクロールバーすら出ず右端のUI・ボタンが画面外へ切断される。
2. **スティッキーヘッダーの垂直圧迫 (`src/App.tsx:L316-459`)**: `390×844` 幅ではブランド＋2行キャッチコピー＋ステータスバッジ群＋言語切替＋5タブナビが4〜5段に折り返し、**固定ヘッダーだけで高さ約210〜240px（画面高の約28%）を常時占有**する。
3. **監査ドロワー内 `Request ID` 行の横溢れ (`src/components/LiveAuditTab.tsx:L419-436`)**: `<div className="mt-2 flex items-center gap-2 font-mono text-xs">` に `flex-wrap` も `min-w-0` もなく、`<code>{selectedEvent.request_id}</code>` に `truncate` / `break-all` がないため、`390px` 幅（`p-6` 差引後の内寸 `342px`）で長いRequest IDとコピーボタンが右端を突き抜ける。
4. **監査ドロワー内メタデータ2カードの横衝突 (`src/components/LiveAuditTab.tsx:L469-528`)**: `flex justify-between` 行の右辺値（長い `user_id` メールアドレス、`upstream / model`、`prompt + completion = total`、`$USD (¥JPY) · latency`）に `min-w-0` / `truncate` / `flex-wrap` がなく、`390px` 幅で左ラベルと正面衝突する。
5. **ワンタイム秘密キー表示枠の `min-w-[260px]` 強制 (`src/components/TenantsQuotasTab.tsx:L455`)**: 外余白 `px-4` (`32px`) ＋ Vault `p-5` (`40px`) ＋ バナー `p-4` (`32px`) を差し引くと `390px` 画面での残り内寸は `286px` しかなく、`min-w-[260px]` とコピーボタンが窮屈に段落ちする。
6. **`768×1024`（`md` ブレークポイント直上）でのチャート＆フォーム過密 (`OverviewTab.tsx:L113, L530-575`, `TenantsQuotasTab.tsx:L489`)**:
   - `390px` 幅では `timelineOption` の4項目横並び `legend` (`top: 0, right: 8`) がプロット領域 (`grid.top: 38`) に重なる。
   - `768px` 幅では `OverviewTab.tsx:L530` の `md:grid-cols-12` が発火してドーナツと3列表が各幅約 `330px` に二分割され、ドーナツラベル切れがさらに深刻化する。また `TenantsQuotasTab.tsx:L489` の `md:grid-cols-12`（`3+3+2+2+2` の5列横並びフォーム）は `768px` 幅で2列分（約 `105px` 幅）の `<select>` と `Issue API Key` ボタンが極端に潰れる。

---

## 6. 機能維持＆E2E互換コントラクト一覧（リデザイン時の絶対死守仕様）

UIリデザインにあたっては、視覚Slopを全廃しつつも、**バックエンド通信（契約14 APIグループ＋認証API＋WebSocket）・状態同期・XSS安全性・Playwright E2E検証スクリプト（`scripts/windows_e2e_verify.js`）との互換性を100%維持**しなければならない。

### 6-1. Admin REST API 全エンドポイント対照表（`docs/admin-api-contract.md` / `web/src/api.ts` / `internal/admin/server.go`）

| # | 区分 | HTTPメソッド & パス | `web/src/api.ts` メソッド | UI側の必須機能・状態更新コントラクト |
| :-: | :--- | :--- | :--- | :--- |
| 1 | Health | `GET /admin/api/health` | `api.getHealth()` (`L68`) | `version`, `uptime_seconds`, `proxy_listen`, `config_hash`, `dlp_mode`, `breaker_enabled`, `oidc_enabled`, `upstreams` 取得。`401` 応答時に管理者ログインモーダルを開く (`App.tsx:L150, L178`)。 |
| 2 | Stats | `GET /admin/api/stats` | `api.getStats()` (`L83`) | 6領域メトリクス（総数/許可/遮断、Tokens & USD/JPY、DLP redact/block、Breaker stops、RBAC 403/Quota 429/Auth 401、Avg/P95 Latency）＋ `timeseries` ＋ `model_breakdown`。初回＋12秒ポーリング＋WS受信320msデバウンス更新。 |
| 3 | Tenants | `GET /admin/api/tenants` | `api.getTenants()` (`L108`) | `tenants[]`（日次/月次トークン・USD/JPY使用量＆上限・リセット時刻・`breaker_open`）および `usd_to_jpy` 為替レート取得。 |
| 4 | Tenants | `PUT /admin/api/tenants/{id}/quota` | `api.updateTenantQuota()` (`L116`) | `daily_token_limit`, `monthly_token_limit`, `daily_usd_limit`, `monthly_usd_limit` 更新（入力中のリアルタイムJPY換算プレビュー維持）＋全体再取得。 |
| 5 | Tenants | `POST /admin/api/tenants/{id}/reset` | `api.resetTenant()` (`L126`) | 対象テナントの使用量カウンターおよびサーキットブレーカー `OPEN` 状態の即時リセット＋全体再取得。 |
| 6 | API Keys | `GET /admin/api/keys` | `api.getKeys()` (`L134`) | 発行済APIキー一覧（`key_prefix`, `label`, `user_id`, `tenant_id`, `role`, `revoked`, `created_at`, `last_used_at`）取得。 |
| 7 | API Keys | `POST /admin/api/keys` | `api.createKey()` (`L139`) | `label`, `user_id`, `tenant_id`, `role` で新規発行し、応答 `plaintext_key` を**ワンタイム表示＆クリップボードコピー（`navigator.clipboard` ＋ hidden textarea フォールバック）**。 |
| 8 | API Keys | `DELETE /admin/api/keys/{id}` | `api.revokeKey()` (`L146`) | 指定キーの失効（`revoked: true`）＋全体再取得。 |
| 9 | Policies | `GET /admin/api/policies` | `api.getPolicies()` (`L152`) | `dlp`（有効フラグ・3モード・12ルール）、`breaker`（有効フラグ・閾値群）、`rbac`（ロール別権限・RPM）、`upstreams`、`models`、`oidc` 設定の取得。 |
| 10 | Policies | `PUT /admin/api/policies` | `api.updatePolicies()` (`L192`) | GUI上のDLP（有効/無効・3モード・全有効化・個別ルールON/OFF）、Breaker（有効/無効・4閾値）、RBAC（各ロール `rpm_limit`）をゼロダウンタイム適用し、`config_hash` とRaw YAMLを再同期。 |
| 11 | Config | `GET /admin/api/config/raw` | `api.getRawConfig()` (`L201`) | `gatekeep.yaml` の生YAML文字列と `config_hash` 取得・再読込。 |
| 12 | Config | `POST /admin/api/config/validate` | `api.validateRawConfig()` (`L205`) | 保存前のYAML構文・RE2正規表現・JWTエントロピー・SSRF保護検証（`200 valid:true` / `400 error` インライン結果表示）。 |
| 13 | Config | `PUT /admin/api/config/raw` | `api.saveRawConfig()` (`L232`) | `gatekeep.yaml` のアトミック保存＆ホットリロード適用＋全体再同期。 |
| 14 | Audit & Export | `GET /admin/api/audit`<br>`GET /admin/api/audit/export` | `api.getAuditEvents()` (`L241`)<br>`api.getAuditExportUrl()` (`L262`) | 初期一覧取得（`limit=120`、フィルタパラメータ対応）および現在のフィルタ条件（`action`, `tenant_id`, `search`）を引き継いだ `format=csv` / `format=json` ダウンロード。 |
| +1 | Playground | `POST /admin/api/playground/run` | `api.runPlayground()` (`L275`) | 5プリセット（`sse_stream`, `dlp_redact`, `runaway_loop`, `rbac_forbidden`, `quota_exceeded`）＋ `custom`（ロール4種・メソッド3種・パス・連打1〜10・SSE有無・プロンプト・サンプル機密挿入）の実行と全証拠（`attempts`, `sent_body` vs `upstream_echo`, `sse_chunks` & `assembled_answer`, `429` クォータ内訳, `sent_headers` vs `received_headers`）の描画。 |
| Auth | Session | `POST /admin/api/auth/login` | `api.loginAdmin()` (`L76`) | `admin_console_require_login: true` 環境で `401` 検知時に表示されるセッション認証フォーム送信（※バックエンド `server.go:L180-200` には `/logout`, `/session`, `/oidc/*` も実装済）。 |

*(※注：`GET /admin/api/audit` とエクスポートURL生成 `GET /admin/api/audit/export` を同一Audit系と数え、オプション認証 `auth/login` を除いた主要データAPIが14種、HTTPパス総数では `api.ts` 内全16エンドポイントすべてを無欠損で維持する。)*

### 6-2. WebSocket リアルタイム監査ストリーム ＆ クライアント機能契約

1. **`WS /admin/ws/events` (`connectAuditWebSocket`, `src/api.ts:L294-369`)**:
   - `http:` → `ws:` / `https:` → `wss:` 自動判定、`{ type: "audit_event", event: AuditEvent }` フレーム受信、切断時の指数バックオフ自動再接続（`1000ms * 1.6^attempt`、上限 `8000ms`）、接続状態インジケータ表示。
   - `id` または `request_id` による重複排除と最大 **250件** のリングバッファ保持 (`App.tsx:L207-215`)。
   - イベント受信から **320ms デバウンス**での `refreshLiveTelemetry()` 自動発火 (`App.tsx:L219-225`)。
2. **ストリーム一時停止 / 再開 (`Pause` / `Resume`, `App.tsx:L236-256`)**:
   - 一時停止中は `pausedQueue`（最大200件）にバッファリングして保留件数（`+N`）を表示し、再開時に重複なしで先頭マージする。
3. **クロスナビゲーション & ドロワー詳細 (`OverviewTab.tsx:L639-642`, `LiveAuditTab.tsx:L397-624`)**:
   - Overviewの最新イベント行クリックで当該イベントを選択状態 (`selectedAuditEvent`) にセットしつつ `audit` タブへ遷移してドロワーを即座に開く。
   - ドロワー内での Request ID クリップボードコピー、遮断理由、Principal/Upstream会計、DLP検出ルール、マスク前後Diff表示。
4. **バイリンガル切替 (`I18nContext`, `src/i18n.ts`) & XSSフリー描画 (`src/utils/format.tsx:L175-193`)**:
   - `EN` / `JA` 即時切替（**初期値は必ず `'en'`**）。
   - `renderHighlightedRedactions()` による `dangerouslySetInnerHTML` 不使用の安全な `[REDACTED:<RULE_ID>]` トークン強調。

### 6-3. `scripts/windows_e2e_verify.js`（Playwright E2E）完全互換要件リスト

`scripts/windows_e2e_verify.js`（ビューポート `1520×960`）が検証する全DOMセレクタ・テキスト・順序の絶対制約：

1. **ゼロエラー終了契約 (`L23-27, L112-116`)**:
   - `console.error` および未捕捉 `pageerror` が **0件** であること（1件でも出ると `process.exit(2)` で失敗する）。
2. **初期ブランド文字列契約 (`L43`)**:
   - 初回描画時に `page.waitForSelector('text=GateKeep')` が解決されること。
3. **5タブの `<button>` ロール＆アクセシブル名契約 (`L46, L84, L90, L96, L102`)**:
   - 必ず `<button>` 要素として以下の正規表現にマッチする名前を持つこと：
     - `/Overview/i`（※`L84` が `.first().click()` を使うため、**DOM上でOverviewタブボタンより前に `Overview` を含む別 `<button>` を絶対に配置しないこと**）
     - `/Tenants & Quotas/i`
     - `/Policies & Guardrails/i`
     - `/Live Audit & DLP Inspector/i`
     - `/Interactive Playground/i`
4. **Playground シナリオ見出し・ボタン順序・完了判定テキスト契約 (`L47-81`)**:
   - タブ遷移直後に `text=1. SSE Streaming Chat` が画面内に存在すること (`L47`)。
   - `page.getByRole('button', { name: /Run Scenario/i })` にマッチする `<button>` が **DOM順（`nth(0)`〜`nth(4)`）で正確に以下の5シナリオ順** で並ぶこと：
     - `nth(0)` → `sse_stream`: 完了時 `document.body.innerText` に `Scenario: sse_stream` と `HTTP 200` を含むこと
     - `nth(1)` → `dlp_redact`: 完了時 `document.body.innerText` に `Scenario: dlp_redact` と `[REDACTED:` を含むこと
     - `nth(2)` → `runaway_loop`: 完了時 `document.body.innerText` に `Scenario: runaway_loop` と `HTTP 429` を含むこと
     - `nth(3)` → `rbac_forbidden`: 完了時 `document.body.innerText` に `Scenario: rbac_forbidden` と `HTTP 403` を含むこと
     - `nth(4)` → `quota_exceeded`: 完了時 `document.body.innerText` に `Scenario: quota_exceeded` と `HTTP 429` を含むこと
   - 実行中は画面テキストに `Executing...` が出現（または完了時に `Executing...` が完全に消滅）し、結果表示部に **`Scenario: ${result.scenario}`**（コロン＋半角スペース＋小文字ID）および **`HTTP ${result.proxy_status}`** がそのまま `innerText` として露出していること（CSS `text-transform: uppercase` を `Scenario: ...` 値にかけると `innerText` が大文字化され `includes('Scenario: sse_stream')` が失敗するため、**`result.scenario` 表示部に `uppercase` を絶対にかけないこと**！）。
5. **各タブ固有のセレクタ契約 (`L86, L91, L97, L104-108`)**:
   - **Overview (`L86`)**: `page.locator('canvas').count()` — ECharts の Canvas レンダラー (`renderer: 'canvas'`) を維持すること。
   - **Tenants & Quotas (`L91`)**: `page.waitForSelector('text=engineering')` — テナント識別子 `engineering` が初期表示されること。
   - **Policies & Guardrails (`L97`)**: `page.waitForSelector('text=OPENAI_KEY')` — DLPルール `OPENAI_KEY` が初期表示されること（折りたたみ等で初期非表示にしないこと）。
   - **Live Audit & DLP Inspector (`L104-108`)**: `page.locator('tr', { hasText: /DLP/i }).first().click()` — 監査イベント一覧は必ずセマンティックな `<table>` / `<tr>` で描画し、`DLP` 文字列を含む `<tr>` 行クリックで詳細インスペクターが開くこと。
