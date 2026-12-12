# GateKeep Admin Console v1.1 — 3案プロトタイプ独立監査・比較審査レポート

- **監査対象リポジトリ**: `gatekeep`
- **基準プレイブック**:
  1. `design-playbook/UNIVERSAL_UI_RULES.md`
  2. `design-playbook/ANTI_SLOP_PLAYBOOK.md`
  3. `design-playbook/DESKTOP_PRO_TOOL_PLAYBOOK.md`
  4. `design-playbook/TOKEN_CHEATSHEET.css`（`web/src/tokens.css` へ統合済）
- **監査対象実機スクリーンショット（Windows PC 実機 Google Chrome + Playwright `1440×900` 撮影）**:
  - 案A (`Clean Light SaaS`): `docs/ui-proposals/proposal-a-light.png` (`web/src/proposals/ProposalALight.tsx`)
  - 案B (`Neutral Dark Ops`): `docs/ui-proposals/proposal-b-dark.png` (`web/src/proposals/ProposalBDark.tsx`)
  - 案C (`Dense Pro Instrument`): `docs/ui-proposals/proposal-c-instrument.png` (`web/src/proposals/ProposalCInstrument.tsx`)
- **監査体制**: 実装隊から完全に分離された読み取り専用の独立UI・規約監査サブエージェントによる実画像ピクセル計測＋ソースコード静的機械監査

---

## 1. 審査結論（エグゼクティブ・サマリ）

厳格なプレイブック準拠度、`TOKEN_CHEATSHEET.css` に基づく Light / Dark 両対応トークン純度、および全5タブ（Overview / Tenants & Quotas / Policies & Guardrails / Live Audit & DLP Inspector / Interactive Playground）への拡張性を総合審査した結果、**案A（`Clean Light SaaS`：86 / 100点）を本実装のベース骨格・最優秀案として選定**する。

なお、本実装（Phase 4）にあたっては案Aの唯一のコード違反（`<tr onClick>` 1件）および実機画像で検出された微細余白欠陥（左チャート下の `67px` 空白・下端7行目の水平見切れ）を完全に解消するとともに、次点の **案C（`Dense Pro Instrument`：82 / 100点）** で高く評価された「1列目 `<button>` Stretched-Link 行選択」「監査イベントの即時インライントリアージ」「DLPマスク前後のクリーンな Before / After 差分インスペクタ」、および **案B（`Neutral Dark Ops`：78 / 100点）** の「純無彩色 Dark 面階層（`[data-theme="dark"]` 切替時）」を `tokens.css` ベースで統合する。

---

## 2. 出荷前クイック監査 5項目（違反件数比較）

コード全文の静的スキャンおよび Windows 実機 Chrome (`1440×900` / `768×1024` / `390×844`) スクリーンショット・DOM計測に基づく違反件数一覧：

| クイック監査項目 | 案A: Clean Light SaaS | 案B: Neutral Dark Ops | 案C: Dense Pro Instrument | 監査判定・検出詳細 |
| :--- | :---: | :---: | :---: | :--- |
| **1. 半透明色付き枠チップ・アイコン箱**<br>(`.chip`/`.badge` 色枠、`bg-*-500/15`、盾/KPI箱) | **0件** | **0件** | **0件** | 3案とも `6px` ソリッドドット (`.ui-dot-*`)＋素の文字色コントラストのみで統一。<br>※旧共有 `web/src/utils/format.tsx` に残存する旧バッジ関数は Phase 4 で完全廃止する。 |
| **2. 禁止装飾CSS・アニメ・非button対話・outline消去**<br>(`gradient`, `backdrop-filter`, `@keyframes`, `transition-all`, `hover:scale`, 絵文字, `<div onClick>`, `outline: none`) | **1件** | **0件** | **0件** | グラデーション（ECharts `LinearGradient` 含む）・ブラー・アニメ・`outline:none`・絵文字・`<div onClick>` は全案 **0件**。<br>・案Aのみ L1675 に非button行クリック `<tr onClick>` **1件** 検出。 |
| **3. タイポ尺度・ウェイト・等幅混入・Tabular右揃え**<br>(本文 `13〜14px`, ウェイト `400/500/600` のみ, UIラベル等への等幅混入禁止, 数値列 `tabular-nums` 右揃え) | **0件** | **1件** | **3件** | 全案ともウェイト `400/500/600` 厳守（`font-bold`/`700+` 0件）、数値列 `tabular-nums` 右揃え完備。<br>・案B: L1785 テナント名 `{ev.tenant_id}` への `font-code` 混入 **1件**。<br>・案C: L572 `14px` ブランド名への `tracking-tight`、L444/464/479 ECharts軸 `10px`（基準 `11px` 未満）、L755/809/1563 自然言語エラー文 `{error}` への `font-code` 適用 **計3件**。 |
| **4. 1画面1主役・初見3秒アフォーダンス・4状態分離**<br>(単一Primary CTA、言い訳サブタイトル廃止、`loading/error/empty/content` 4状態) | **0件** | **1件** | **2件** | 全案とも4状態明示分離・言い訳サブタイトル0行・装飾パイプライン図0件。<br>・案B: ヘッダ横の内部用語露出＆一部JA未翻訳 (`armed`, `Proxy`, `WS Stream`, `Config`) **1件**。<br>・案C: 右上 Primary CTA `Playground` と左ナビ第5タブ `Playground` の同名衝突 **1件** ＋ 主要見出し (`Traffic & Guardrail Trace`, `Model Attribution`, `Tokens`) JA未翻訳 **1件**。 |
| **5. 実機スクショ視覚品質 & レスポンシブ耐性**<br>(`1440×900` ピクセル検査＋`768`/`390` 横溢れゼロ) | **2件** | **2件** | **3件** | 3案すべて `1440` / `768` / `390` で横スクロール (`hasHorizontalOverflow: false`)・文字重なり **0件**。<br>・案A: 左チャート下の不自然な白余白 `67px`、画面下端 `y=887..899` での監査7行目水平切断 **計2件**。<br>・案B: 右モデル列3段組肥大化 (`429px`) に伴う左凹み枠内の黒余白 `121px`、監査表示5行への圧迫＆極薄グリッド線 (`1.12:1`) **計2件**。<br>・案C: `y=104` alphaボーダー二重合成による発光線 (`RGB 59,60,62`)、監査 Status 列の `● 429 Quota 429` 重複文字列バグ、無彩色面積比 `94.60%`（基準 `95%` に対し `-0.40%`） **計3件**。 |
| **合計指摘件数** | **3件** | **4件** | **8件** | **案Aが最も違反が少なく、全指摘が軽微なレイアウト調整と行 `<button>` 化で完治可能** |

---

## 3. 100点満点 定量比較スコア表

| 評価カテゴリ（各20点満点） | 案A: Clean Light SaaS | 案B: Neutral Dark Ops | 案C: Dense Pro Instrument | 比較評価コメント |
| :--- | :---: | :---: | :---: | :--- |
| **1. 無彩色ベース＆面階層規律 (20点)** | **19** | **17** | **16** | **案A**: 実測無彩色面積比 `96.11%`、モデルバーも1位のみアクセント・2位以下 `var(--neutral-300)` で模範的。<br>**案B**: 無彩色面積比 `96.41%` と極めて静謐だが、`PURE_NEUTRAL_DARK_VARS` の inline 注入でテーマ切替機構を上書き。<br>**案C**: 全モデル負荷バーの青塗り等で無彩色比 `94.60%`（僅かに95%割れ）＋ `y=104` 二重alpha発光線。 |
| **2. タイポグラフィ＆Tabular数値規律 (20点)** | **19** | **16** | **15** | **案A**: スケール・ウェイト・等幅分離すべて違反ゼロ（USD小数桁フォーマットの統一余地のみ）。<br>**案B**: テナント名への等幅適用およびスケール外 `15px` 直書きあり。<br>**案C**: `14px` への `tracking-tight`、ECharts軸 `10px`、エラー文等幅の3点で減点。 |
| **3. 1画面1主役＆初見3秒アフォーダンス (20点)** | **17** | **18** | **15** | **案A**: 動詞付き単一 Primary CTA (`Open Playground` / `Playgroundを開く`) と完全日英翻訳が明快。`<tr onClick>` のみ減点。<br>**案B**: 4領域独立4状態＋監査3セグメントフィルタの導線が優秀。<br>**案C**: 主CTA `Playground` とナビタブ `Playground` の同名重複が初見アフォーダンスを損なう。 |
| **4. チャート＆テーブル視覚完成度 (20点)** | **14** | **13** | **17** | **案A**: 凡例・軸の視認性は最良だが、左右カード高差によるチャート下 `67px` 空白と7行目下端切断あり。<br>**案B**: 凹みチャート枠内の上下計 `121px` 黒空白と監査5行圧迫が明確な欠点。<br>**案C**: `1440×900` 内に波形＋モデル表＋監査15行を収める密度は圧巻（`429 Quota 429` 重複バグのみ減点）。 |
| **5. GateKeep適性＆Light/Dark全5タブ拡張性 (20点)** | **17** | **14** | **19** | **案A**: `tokens.css` 準拠度が最高で Light/Dark 切替にそのまま対応し、フォーム・YAML編集を含む全5タブへ最も自然に展開可能。<br>**案B**: inline Dark 固定のため Light 展開時に再設計が必要。<br>**案C**: SOC監視・下部折りたたみ DLP Inspector Dock のドメイン適性は最高だが、`40px` 単一バーへの全コントロール集約はフォーム系タブや中幅画面で窮屈。 |
| **総合スコア（100点満点）** | **86点（1位・採用）** | **78点（3位）** | **82点（2位）** | **案Aをベースアーキテクチャとして採用し、案Cの監視・検査ギミックと案Bの無彩色Dark面表現を統合** |

---

## 4. 各案の実機スクリーンショット目視監査詳細 ＆ 改善事項

### 案A：`Clean Light SaaS`（`proposal-a-light.png` — 86点 / 最優秀案）
- **視覚・構造評価**:
  - Light トークン（`--bg-canvas` `#f8f9fa` / `--bg-surface` `#ffffff` / `1px` 2段階ヘアライン罫線 / 角丸 `6px`）を用いた左 `232px` サイドバー＋上部 `48px` ヘッダー＋12カラムグリッドの王道構成。
  - 無彩色面積比 `96.11%`、二重ボーダー `0箇所`、ECharts の折れ線＋DLP/Blockバーと軸ラベル（`11px`、`hideOverlap: true`）の文字被りも `0箇所`。旧UIの最大の問題であった「半透明バッジ乱立」「ドーナツグラフ文字切れ」「モノスペース乱用」「言い訳サブタイトル」が完全に一掃されている。
- **検出された問題点と本実装（Phase 4）での修正方針**:
  1. **`<tr onClick>` の排除**: 監査テーブルの `<tr onClick>` を廃止し、1列目セル内の `<button>`（Stretched-Link パターン）および明示的な行検査 `<button>` のみで行選択を行う。
  2. **中段左右カード高の同期（チャート下 `67px` 空白と下端行切断の同時解消）**: 右カラム `Model Usage` をコンパクトな1行テーブル/水平バー構成に引き締め、左カラム `<EChart>` コンテナを `flex: 1` でカード高に動的フィットさせることで、下部空白をゼロにしつつファーストビュー内の監査ログ可視行数を増やす。
  3. **Dark切替時のECharts連動**: `data-theme="dark"` 切替時に `tokens.css` の純無彩色 Dark トークン（OKLCH ΔL ≈ 0.03〜0.06、青み・発光ゼロ）と連動して ECharts の軸線・グリッド線・ツールチップ配色も自動切替する。

### 案B：`Neutral Dark Ops`（`proposal-b-dark.png` — 78点）
- **視覚・構造評価**:
  - ネオンシアンや青みスレートを一切排した純無彩色ダーク（実測無彩色面積比 `96.41%`）と、`--bg-inset` 凹みプロット面による階層表現は `ANTI_SLOP_PLAYBOOK.md` §5 の理想形に近い。
- **不採用（ベース非採用）理由と知見の活用**:
  - コンポーネントルートに Dark CSS変数をインライン注入しているため Light テーマへの自然切替が阻害されていること、および右モデル列の3段組レイアウト（高さ `429px`）が左チャート凹み枠内に計 `121px` の黒余白を生み監査テーブルを5行へ圧迫していることから単体採用は見送る。ただし、`tokens.css` の `[data-theme="dark"]` 適用時の面階層・コントラスト調整（グリッド線が消えない明度確保）および監査イベントのクイックフィルタ設計は Phase 4 に取り入れる。

### 案C：`Dense Pro Instrument`（`proposal-c-instrument.png` — 82点）
- **視覚・構造評価**:
  - `DESKTOP_PRO_TOOL_PLAYBOOK.md` に準拠した角丸 `0〜4px`・`40px` 単一トップバー・隙間ない `1px` 罫線ペイン分割により、`1440×900` 1画面に KPI 6指標・ステップ波形・モデル帰属表・監査ログ **15行** を完全収容した高密度設計はインフラ計器盤として極めて水準が高い。
- **不採用（ベース非採用）理由と知見の活用**:
  - `y=104` のアルファ枠線二重合成、`● 429 Quota 429` 重複表記バグ、トップバー主CTA `Playground` とナビタブ名の衝突、一部日本語未翻訳、`tracking-tight`・`10px` 軸文字など計8件の微細違反が残っている点、および `Tenants & Quotas`（テナント割当編集・APIキー発行モーダル/パネル）や `Policies & Guardrails`（12種DLPルール・Breaker閾値・YAMLホットリロード編集）まで全5タブを統一展開するには案Aの左サイドバー＋メインワークスペース骨格の方が情報整理・狭幅レスポンシブ耐性に優れる点から、ベース骨格には案Aを選定する。
  - 一方で案Cの **「Stretched-Link `<button>` 行選択」「DLPマスク前後を比較するクリーンな Before / After 差分インスペクタ」「余分なカード入れ子を作らない高密度テーブル規律」** は GateKeep の本質価値を最も引き出すため、Phase 4 の `Overview`・`Live Audit & DLP Inspector`・`Interactive Playground` に全面移植する。

---

## 5. 最優秀案（案Aベース統合アーキテクチャ）の全5タブ本実装仕様（Phase 4 設計指針）

1. **共通シェル ＆ トークン (`tokens.css` + `App.tsx`)**
   - `TOKEN_CHEATSHEET.css` の Light / Dark 両トークンを100%使用（デフォルト Light、ヘッダーのテーマ切替 `<button>` で純無彩色 Dark `[data-theme="dark"]` へ即時 `0ms` 切替、`localStorage` 永続化）。
   - 左 `232px` サイドバー（狭幅 `768px` / `390px` ではドロワー開閉 `<button>` へ自動適応、横溢れゼロ）＋ `48px` コンテキストトップバー（現在タブタイトル、期間セレクタ［Overview時］、Light/Dark切替、EN/JA切替、更新ボタン、画面唯一の Primary CTA）。
   - 言い訳サブタイトル・ヘッダーバッジ乱立・絵文字・グラデーション・半透明色枠チップ・`font-bold` (`700+`)・`<div onClick>` / `<tr onClick>`・`outline: none` を全ファイルで **完全 0 件** とする。
2. **全5タブの 1画面1主役 ＆ 4状態分離 (`loading / error / empty / content`)**
   - **Tab 1 — Overview**: 装飾パイプライン図を全廃。4セルKPI帯（`tabular-nums`＋`6px` ソリッドドット状態表示）＋中段 8:4 グリッド（左：動的フルハイト時系列トラフィック＆介入チャート、右：文字被りゼロの水平バー付きモデル別トークン・コスト内訳テーブル［1位のみアクセント色、2位以下無彩色］）＋下段 最新監査イベントテーブル（クイックフィルタ＋クリックで詳細ドロワー/タブ連携）。
   - **Tab 2 — Tenants & Quotas**: テナント別クォータ＆予算消化テーブル（`tabular-nums` 右揃え、超過/警告は `6px` ドット＋無彩色トラック上のソリッドバーで表現、編集・リセット `<button>`）＋ APIキー管理テーブル（単一 Primary CTA `Issue API Key`、平文キー1回表示＆コピー、失効操作）。
   - **Tab 3 — Policies & Guardrails**: 左ペインに DLP モード＆12ルール切替・Circuit Breaker 4閾値・RBAC ロール別 RPM・Upstreams/OIDC 読み取り専用定義をクリーンな `1px` 罫線セクションで整理し、右（または下部切替）に `gatekeep.yaml` ライブ検証＆ホットリロード保存エディタ（単一 Primary CTA `Save & Hot-Reload`）を配置。Card-in-Card 入れ子箱を全廃。
   - **Tab 4 — Live Audit & DLP Inspector**: WebSocket ライブストリーム制御（Pause/Resume キュー件数表示、検索、テナント・アクションフィルタ、CSV/JSON エクスポート）＋高密度監査テーブル（Stretched-Link `<button>` 行選択、`tabular-nums`）＋選択行の DLP ルール＆ Before / After ペイロード差分インスペクタ。
   - **Tab 5 — Interactive Playground**: 旧UIの派手な色付きカード5枚並びを廃止。左カラムにシンプルな5シナリオ選択・実行リスト（`1. SSE Streaming Chat` 〜 `5. Budget Quota Ceiling Enforcement`＋コンパクトなカスタムリクエスト折りたたみ開示）を配置し、右カラムに実行結果ステータス・DLPマスク Before / After 差分・生レスポンスのクリーンなインスペクタを配置。
