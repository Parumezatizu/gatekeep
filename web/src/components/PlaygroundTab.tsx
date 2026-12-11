import React, { useState } from 'react';
import {
  AlertOctagon,
  ArrowRight,
  CheckCircle2,
  Coins,
  EyeOff,
  FlaskConical,
  Loader2,
  Lock,
  Play,
  Radio,
  Send,
  ShieldCheck,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type {
  PlaygroundRunRequest,
  PlaygroundRunResponse,
  PlaygroundScenarioId,
  ToastMessage,
} from '../types';
import {
  formatJPY,
  formatLatency,
  formatNumber,
  formatUSD,
  getActionBadge,
  renderHighlightedRedactions,
} from '../utils/format';

interface PlaygroundTabProps {
  onScenarioComplete: () => Promise<void>;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

interface ScenarioCardDef {
  id: PlaygroundScenarioId;
  num: string;
  title: string;
  jaTitle: string;
  badge: string;
  accentBorder: string;
  accentBg: string;
  icon: React.ReactNode;
  descEn: string;
  descJa: string;
}

const SAMPLE_DLP_PROMPT =
  'Summarize deployment notes for PROJ-SECRET-2026. Contact ceo-secret@corp.jp or 090-1234-5678. Temp creds: sk-proj-LiveSecretKey99887766554433221100, AWS AKIAIOSFODNN7EXAMPLE, billing Visa 4532-0151-1283-0366.';

function tryParseJson(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function prettyJson(raw: string | undefined): string {
  if (!raw) return '';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function extractSentPrompt(sentBody: string | undefined): string {
  if (!sentBody) return '';
  const parsed = tryParseJson(sentBody);
  if (!parsed) return sentBody;
  const msgs = parsed.messages;
  if (Array.isArray(msgs) && msgs.length > 0) {
    return msgs
      .map((m) => {
        const rec = m as { role?: string; content?: string };
        return rec.content ? `[${rec.role || 'user'}] ${rec.content}` : JSON.stringify(m);
      })
      .join('\n');
  }
  if (typeof parsed.query === 'string') return parsed.query;
  if (typeof parsed.prompt === 'string') return parsed.prompt;
  return prettyJson(sentBody);
}

export const PlaygroundTab: React.FC<PlaygroundTabProps> = ({
  onScenarioComplete,
  onToast,
}) => {
  const { lang, t } = useI18n();

  const [runningScenario, setRunningScenario] = useState<PlaygroundScenarioId | null>(null);
  const [activeScenario, setActiveScenario] = useState<PlaygroundScenarioId>('dlp_redact');
  const [result, setResult] = useState<PlaygroundRunResponse | null>(null);

  // Custom Proxy Tester State
  const [customRole, setCustomRole] = useState<'developer' | 'viewer' | 'admin' | 'tight_budget'>(
    'developer'
  );
  const [customMethod, setCustomMethod] = useState<'POST' | 'GET' | 'DELETE'>('POST');
  const [customPath, setCustomPath] = useState('/v1/chat/completions');
  const [customStream, setCustomStream] = useState(false);
  const [repeatCount, setRepeatCount] = useState(1);
  const [customPrompt, setCustomPrompt] = useState(
    'Explain how GateKeep protects self-hosted Dify, n8n, and Ollama clusters from data leaks.'
  );

  const scenarios: ScenarioCardDef[] = [
    {
      id: 'sse_stream',
      num: '1',
      title: '1. SSE Streaming Chat',
      jaTitle: '1. SSE ストリーミング応答 & トークン計測',
      badge: '200 OK · FlushInterval: -1',
      accentBorder: 'border-emerald-500/45 hover:border-emerald-400',
      accentBg: 'bg-emerald-500/10 text-emerald-300',
      icon: <Radio className="w-4 h-4 text-emerald-400" />,
      descEn:
        'Streams OpenAI SSE chunks through :8110 → :8112 with zero buffering, extracting real token usage, USD/JPY cost, and trusted X-GateKeep-* headers.',
      descJa:
        'ゼロバッファリングで OpenAI SSE チャンクを :8110 → :8112 へストリーミング中継し、実トークン数・USD/JPYコスト・信頼ヘッダー注入を検証します。',
    },
    {
      id: 'dlp_redact',
      num: '2',
      title: '2. Secret & PII Leak Protection (DLP)',
      jaTitle: '2. 機密キー & 個人情報 DLP 自動マスク保護',
      badge: '200 OK · [REDACTED:*]',
      accentBorder: 'border-amber-500/45 hover:border-amber-400',
      accentBg: 'bg-amber-500/10 text-amber-300',
      icon: <EyeOff className="w-4 h-4 text-amber-400" />,
      descEn:
        'Sends OpenAI key (sk-proj-...), AWS key (AKIA...), Luhn Visa card, JP phone, email & secret project code — proving upstream only receives [REDACTED:...].',
      descJa:
        'OpenAIキー・AWSキー・Luhn検証クレジットカード・電話番号・メール・機密コードを含むプロンプトを送信し、上流到達時に自動マスクされることを証明します。',
    },
    {
      id: 'runaway_loop',
      num: '3',
      title: '3. Runaway AI Agent Loop Stopper',
      jaTitle: '3. 暴走 AI エージェント無限ループ遮断',
      badge: 'Calls 1..3 → 200 | Call 4 → 429',
      accentBorder: 'border-rose-500/45 hover:border-rose-400',
      accentBg: 'bg-rose-500/10 text-rose-300',
      icon: <AlertOctagon className="w-4 h-4 text-rose-400" />,
      descEn:
        'Simulates a stuck agent firing rapid identical tool-call prompts; proves streak detection trips 429 Circuit Breaker Open on the threshold call.',
      descJa:
        '同一プロンプトを高速連打する暴走エージェントを再現し、閾値到達時に 429 Circuit Breaker Open で即座に遮断されるタイムラインを表示します。',
    },
    {
      id: 'rbac_forbidden',
      num: '4',
      title: '4. RBAC & Header Spoofing Defense',
      jaTitle: '4. RBAC 権限強制 & ヘッダー偽装防御',
      badge: 'Spoof Stripped · 403 Forbidden',
      accentBorder: 'border-purple-500/45 hover:border-purple-400',
      accentBg: 'bg-purple-500/10 text-purple-300',
      icon: <Lock className="w-4 h-4 text-purple-400" />,
      descEn:
        'Uses a viewer API key to call a restricted route while spoofing X-GateKeep-Role: admin — proves ingress strips spoofed headers and enforces 403.',
      descJa:
        'viewer キーで X-GateKeep-Role: admin ヘッダー偽装を試みつつ管理APIを呼び出し、偽装ヘッダー除去と 403 Forbidden 拒否を実証します。',
    },
    {
      id: 'quota_exceeded',
      num: '5',
      title: '5. Budget Quota Ceiling Enforcement',
      jaTitle: '5. テナント予算クォータ上限の強制遮断',
      badge: 'Pre-Flight · 429 Quota Exceeded',
      accentBorder: 'border-orange-500/45 hover:border-orange-400',
      accentBg: 'bg-orange-500/10 text-orange-300',
      icon: <Coins className="w-4 h-4 text-orange-400" />,
      descEn:
        'Executes against the sandbox-tight tenant key to trigger pre-flight token/USD/JPY ceiling enforcement with structured 429 reset_at telemetry.',
      descJa:
        '低予算テナント (sandbox-tight) キーで予算上限を超過させ、上流実行前に構造化 JSON (USD/JPY残高・reset_at) 付き 429 で遮断します。',
    },
  ];

  const executeRequest = async (req: PlaygroundRunRequest) => {
    setRunningScenario(req.scenario);
    setActiveScenario(req.scenario);
    try {
      const res = await api.runPlayground(req);
      setResult(res);
      await onScenarioComplete();
    } catch (err) {
      onToast({
        kind: 'error',
        title: t('Playground Execution Failed', 'Playground 実行エラー'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRunningScenario(null);
    }
  };

  const handleRunCustom = (e: React.FormEvent) => {
    e.preventDefault();
    void executeRequest({
      scenario: 'custom',
      custom_role: customRole,
      custom_method: customMethod,
      custom_path: customPath.trim() || '/v1/chat/completions',
      custom_prompt: customPrompt,
      stream: customStream,
      repeat_count: repeatCount,
    });
  };

  // Extract structured response details for rich display
  const parsedResponseBody = tryParseJson(result?.proxy_response_body);
  const errorPayload =
    (parsedResponseBody?.error as Record<string, unknown> | undefined) ?? parsedResponseBody;
  const usagePayload = parsedResponseBody?.usage as
    | {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        cost_usd?: number;
        cost_jpy?: number;
      }
    | undefined;

  const upstreamReceivedText =
    result?.upstream_echo?.received_prompt ||
    result?.upstream_echo?.received_body ||
    ((parsedResponseBody?.upstream_echo as { received_prompt?: string } | undefined)
      ?.received_prompt ??
      '');

  const upstreamHeaders =
    result?.upstream_echo?.received_headers ||
    ((parsedResponseBody?.upstream_echo as { received_headers?: Record<string, string> } | undefined)
      ?.received_headers ??
      undefined);

  return (
    <div className="space-y-6">
      {/* Lab Intro Banner */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
            <FlaskConical className="w-4 h-4 text-emerald-400" />
            {t(
              '1-Click Live Proxy Verification Lab (Real Traffic Through :8110 → :8112)',
              '1クリック・ライブプロキシ検証ラボ (:8110 → :8112 実トラフィック実行)'
            )}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {t(
              'Every preset fires genuine HTTP/SSE requests through GateKeep Proxy (:8110) with real API keys, updating SQLite ledgers & WebSocket streams live.',
              '各シナリオは実際のAPIキーを用いて GateKeep Proxy (:8110) 経由でリクエストを送信し、SQLite台帳とWebSocket監査ストリームをリアルタイム更新します。'
            )}
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono text-xs">
          <ShieldCheck className="w-3.5 h-3.5" />
          Zero Mock Stubs · Live Loopback Execution
        </span>
      </div>

      {/* 5 Prominent Scenario Preset Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3.5">
        {scenarios.map((sc) => {
          const isRunning = runningScenario === sc.id;
          const isSelected = activeScenario === sc.id && result?.scenario === sc.id;
          return (
            <div
              key={sc.id}
              className={`bg-slate-900/85 rounded-xl p-4 border transition flex flex-col justify-between gap-3.5 ${
                isSelected
                  ? 'border-emerald-400 ring-1 ring-emerald-400/40 shadow-lg shadow-emerald-950/40'
                  : sc.accentBorder
              }`}
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className={`p-1.5 rounded-lg ${sc.accentBg}`}>{sc.icon}</span>
                  <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 font-mono text-[10px] text-slate-300">
                    {sc.badge}
                  </span>
                </div>

                <h3 className="text-xs font-bold text-slate-100 leading-snug">
                  {sc.title}
                </h3>
                {lang === 'ja' && (
                  <div className="text-[11px] font-medium text-cyan-300">{sc.jaTitle}</div>
                )}
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  {lang === 'ja' ? sc.descJa : sc.descEn}
                </p>
              </div>

              <button
                type="button"
                disabled={runningScenario !== null}
                onClick={() => void executeRequest({ scenario: sc.id })}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-emerald-500 hover:text-slate-950 text-slate-100 border border-slate-700 hover:border-emerald-400 font-semibold text-xs transition cursor-pointer disabled:opacity-50"
              >
                {isRunning ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {t('Executing...', '実行中...')}
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5 fill-current" />
                    {t('Run Scenario', 'シナリオ実行')}
                  </>
                )}
              </button>
            </div>
          );
        })}
      </div>

      {/* Live Execution Evidence Report */}
      {result && (
        <div className="bg-slate-900/90 border border-slate-700 rounded-2xl p-5 space-y-5 shadow-xl">
          {/* Evidence Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md border font-mono text-xs font-bold ${
                  getActionBadge(result.proxy_action).classes
                }`}
              >
                HTTP {result.proxy_status} · {result.proxy_action.toUpperCase()}
              </span>
              <span className="px-2.5 py-1 rounded-md bg-slate-950 border border-slate-800 font-mono text-xs text-emerald-300">
                Latency: {formatLatency(result.latency_ms)}
              </span>
              <span className="px-2.5 py-1 rounded-md bg-slate-950 border border-slate-800 font-mono text-xs text-slate-300">
                Scenario: <strong className="text-cyan-300">{result.scenario}</strong>
              </span>
            </div>

            {result.proxy_response_headers?.['X-GateKeep-Request-ID'] && (
              <span className="font-mono text-[11px] text-slate-400">
                X-GateKeep-Request-ID:{' '}
                <code className="text-cyan-300">
                  {result.proxy_response_headers['X-GateKeep-Request-ID']}
                </code>
              </span>
            )}
          </div>

          {/* Scenario-Specific Rich Proof Views */}

          {/* 1. Runaway Loop Step-by-Step Attempt Timeline */}
          {result.attempts && result.attempts.length > 0 && (
            <div className="space-y-2.5">
              <h4 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                <AlertOctagon className="w-4 h-4 text-rose-400" />
                {t(
                  'Step-by-Step Proxy Execution Timeline (Attempts 1..N)',
                  'ステップ別プロキシ実行タイムライン (試行 1..N)'
                )}
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {result.attempts.map((att) => {
                  const blocked = att.status >= 400;
                  return (
                    <div
                      key={att.attempt}
                      className={`rounded-xl p-3.5 border font-mono text-xs space-y-1.5 ${
                        blocked
                          ? 'bg-rose-950/60 border-rose-500/50 text-rose-200'
                          : 'bg-emerald-950/40 border-emerald-500/35 text-emerald-200'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold">Attempt #{att.attempt}</span>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            blocked
                              ? 'bg-rose-500 text-slate-950'
                              : 'bg-emerald-500 text-slate-950'
                          }`}
                        >
                          HTTP {att.status}
                        </span>
                      </div>
                      <div className="text-[11px] font-sans text-slate-200">{att.summary}</div>
                      <div className="text-[10px] text-slate-400">
                        {formatLatency(att.latency_ms)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 2. DLP Side-by-Side Comparison (Client Sent vs Exact Body Received by Upstream) */}
          {(result.sent_body || upstreamReceivedText) && (
            <div className="space-y-2.5">
              <h4 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                <EyeOff className="w-4 h-4 text-amber-400" />
                {t(
                  'Payload Inspection: Client Sent Prompt vs. Exact Body Received by Upstream (:8112)',
                  'ペイロード比較: クライアント送信プロンプト vs. 上流 (:8112) が実際に受信したボディ'
                )}
              </h4>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                <div className="rounded-xl bg-slate-950 border border-slate-800 p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-mono">
                    <span className="text-rose-300 font-semibold">
                      {t('Client Sent to Proxy (:8110)', 'クライアント送信 (:8110 入力)')}
                    </span>
                    <span className="text-slate-500">Outbound Request</span>
                  </div>
                  <pre className="text-xs font-mono text-slate-300 whitespace-pre-wrap break-all leading-relaxed max-h-56 overflow-y-auto">
                    {extractSentPrompt(result.sent_body) || '(empty request body)'}
                  </pre>
                </div>

                <div className="rounded-xl bg-slate-950 border border-emerald-500/35 p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-mono">
                    <span className="text-emerald-300 font-semibold">
                      {t(
                        'Exact Payload Received by Upstream (:8112)',
                        '上流サーバー (:8112) が受信した実ペイロード'
                      )}
                    </span>
                    <span className="text-emerald-400">
                      {upstreamReceivedText
                        ? 'Sanitized & Verified'
                        : 'Blocked Before Upstream!'}
                    </span>
                  </div>
                  <div className="text-xs font-mono text-slate-200 whitespace-pre-wrap break-all leading-relaxed max-h-56 overflow-y-auto">
                    {upstreamReceivedText ? (
                      renderHighlightedRedactions(upstreamReceivedText)
                    ) : (
                      <span className="text-rose-300">
                        {t(
                          'Upstream received ZERO bytes — GateKeep halted the request pre-flight at the proxy boundary!',
                          '上流サーバーには1バイトも到達していません — GateKeep が境界でリクエストを完全遮断しました！'
                        )}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 3. SSE Streamed Chunks & Assembled Answer */}
          {(result.assembled_answer || (result.sse_chunks && result.sse_chunks.length > 0)) && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
              <div className="lg:col-span-7 rounded-xl bg-slate-950 border border-emerald-500/30 p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className="text-emerald-300 font-semibold flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    {t('Assembled Streaming LLM Response', 'SSE ストリーミング結合応答')}
                  </span>
                  {usagePayload && (
                    <span className="text-cyan-300 text-[11px]">
                      {formatNumber(usagePayload.total_tokens)} tokens
                      {usagePayload.cost_usd !== undefined &&
                        ` · ${formatUSD(usagePayload.cost_usd)}`}
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-100 leading-relaxed whitespace-pre-wrap font-mono">
                  {result.assembled_answer}
                </div>
              </div>

              <div className="lg:col-span-5 rounded-xl bg-slate-950 border border-slate-800 p-3.5 space-y-2">
                <div className="flex items-center justify-between text-[11px] font-mono">
                  <span className="text-cyan-300 font-semibold">
                    {t('Raw SSE Event Chunks', '受信 SSE チャンクストリーム')} (
                    {result.sse_chunks?.length ?? 0})
                  </span>
                  <span className="text-slate-500">text/event-stream</span>
                </div>
                <div className="max-h-40 overflow-y-auto space-y-1 font-mono text-[11px] text-slate-300">
                  {(result.sse_chunks ?? []).map((chunk, idx) => (
                    <div
                      key={idx}
                      className="px-2 py-1 rounded bg-slate-900/90 border border-slate-800/80 break-all"
                    >
                      {chunk}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* 4. Quota Exceeded Structured Telemetry Card (when 429 quota_exceeded) */}
          {errorPayload &&
            (errorPayload.current_tokens !== undefined ||
              errorPayload.limit_tokens !== undefined ||
              errorPayload.reset_at !== undefined) && (
              <div className="rounded-xl bg-orange-950/40 border border-orange-500/45 p-4 space-y-2.5">
                <div className="text-xs font-semibold text-orange-200 flex items-center gap-2">
                  <Coins className="w-4 h-4 text-orange-400" />
                  {t(
                    'Structured HTTP 429 Pre-Flight Quota Ceiling Telemetry',
                    '構造化 HTTP 429 プリフライト予算上限超過テレメトリ'
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 font-mono text-xs">
                  <div className="bg-slate-950/80 rounded-lg p-2.5 border border-slate-800">
                    <div className="text-[10px] text-slate-400">current_tokens</div>
                    <div className="text-orange-300 font-bold">
                      {formatNumber(Number(errorPayload.current_tokens ?? 0))}
                    </div>
                  </div>
                  <div className="bg-slate-950/80 rounded-lg p-2.5 border border-slate-800">
                    <div className="text-[10px] text-slate-400">limit_tokens</div>
                    <div className="text-slate-200 font-bold">
                      {formatNumber(Number(errorPayload.limit_tokens ?? 0))}
                    </div>
                  </div>
                  <div className="bg-slate-950/80 rounded-lg p-2.5 border border-slate-800">
                    <div className="text-[10px] text-slate-400">current_usd / limit_usd</div>
                    <div className="text-cyan-300 font-bold">
                      {formatUSD(Number(errorPayload.current_usd ?? 0))} /{' '}
                      {formatUSD(Number(errorPayload.limit_usd ?? 0))}
                    </div>
                  </div>
                  <div className="bg-slate-950/80 rounded-lg p-2.5 border border-slate-800">
                    <div className="text-[10px] text-slate-400">current_jpy / limit_jpy</div>
                    <div className="text-amber-300 font-bold">
                      {formatJPY(Number(errorPayload.current_jpy ?? 0))} /{' '}
                      {formatJPY(Number(errorPayload.limit_jpy ?? 0))}
                    </div>
                  </div>
                  <div className="bg-slate-950/80 rounded-lg p-2.5 border border-slate-800">
                    <div className="text-[10px] text-slate-400">reset_at</div>
                    <div className="text-emerald-300 text-[11px] truncate">
                      {String(errorPayload.reset_at ?? '—')}
                    </div>
                  </div>
                </div>
              </div>
            )}

          {/* 5. Headers Proof (Client Sent Headers vs Trusted X-GateKeep-* Headers Received by Upstream) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            <div className="rounded-xl bg-slate-950 border border-slate-800 p-3.5 space-y-2">
              <div className="text-[11px] font-mono font-semibold text-slate-300">
                {t('Client Sent Headers (to :8110)', 'クライアント送信ヘッダー (:8110 宛)')}
              </div>
              <div className="space-y-1 font-mono text-xs">
                {Object.entries(result.sent_headers ?? {}).map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-2 border-b border-slate-900 pb-1">
                    <span className="text-slate-400">{k}:</span>
                    <span
                      className={`text-right break-all ${
                        k.toLowerCase().includes('role')
                          ? 'text-rose-300 font-semibold'
                          : 'text-slate-200'
                      }`}
                    >
                      {v}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl bg-slate-950 border border-slate-800 p-3.5 space-y-2">
              <div className="text-[11px] font-mono font-semibold text-emerald-300 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {upstreamHeaders
                  ? t(
                      'Trusted X-GateKeep-* Identity Headers Received by Upstream (:8112)',
                      '上流 (:8112) が受信した信頼済み X-GateKeep-* IDヘッダー'
                    )
                  : t('Proxy HTTP Response Body', 'プロキシ HTTP レスポンス JSON')}
              </div>

              {upstreamHeaders ? (
                <div className="space-y-1 font-mono text-xs">
                  {Object.entries(upstreamHeaders).map(([k, v]) => (
                    <div
                      key={k}
                      className="flex justify-between gap-2 border-b border-slate-900 pb-1"
                    >
                      <span className="text-cyan-300">{k}:</span>
                      <span className="text-emerald-300 text-right break-all">{v}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <pre className="text-xs font-mono text-slate-300 whitespace-pre-wrap break-all max-h-40 overflow-y-auto">
                  {prettyJson(result.proxy_response_body)}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Custom Live Proxy Tester Panel */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Terminal className="w-4 h-4 text-cyan-400" />
              {t(
                'Custom Arbitrary Prompt & Route Tester',
                'カスタム・プロンプト & エンドポイント検証パネル'
              )}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {t(
                'Test any OpenAI, Dify (/dify/*), n8n (/n8n/*), or Open WebUI (/openwebui/*) route with different RBAC personas.',
                'OpenAI互換・Dify・n8n・Open WebUI 向けパスに対して任意のRBACロールや機密文字列を組み合わせてライブ検証できます。'
              )}
            </p>
          </div>

          <button
            type="button"
            onClick={() => setCustomPrompt(SAMPLE_DLP_PROMPT)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-500/35 text-xs font-medium cursor-pointer"
          >
            <EyeOff className="w-3.5 h-3.5" />
            {t('Inject Sample Secrets & PII', 'テスト用機密キー & 個人情報を挿入')}
          </button>
        </div>

        <form onSubmit={handleRunCustom} className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3">
            <div className="lg:col-span-3">
              <label className="block text-xs text-slate-400 mb-1">
                {t('Caller API Key Persona', '呼び出しAPIキー (ロール)')}
              </label>
              <select
                value={customRole}
                onChange={(e) =>
                  setCustomRole(
                    e.target.value as 'developer' | 'viewer' | 'admin' | 'tight_budget'
                  )
                }
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
              >
                <option value="developer">developer (engineering)</option>
                <option value="admin">admin (engineering)</option>
                <option value="viewer">viewer (audit-viewers)</option>
                <option value="tight_budget">tight_budget (sandbox-tight)</option>
              </select>
            </div>

            <div className="lg:col-span-2">
              <label className="block text-xs text-slate-400 mb-1">HTTP Method</label>
              <select
                value={customMethod}
                onChange={(e) => setCustomMethod(e.target.value as 'POST' | 'GET' | 'DELETE')}
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
              >
                <option value="POST">POST</option>
                <option value="GET">GET</option>
                <option value="DELETE">DELETE</option>
              </select>
            </div>

            <div className="lg:col-span-4">
              <label className="block text-xs text-slate-400 mb-1">
                {t('Target Upstream Path', 'ターゲットパス')}
              </label>
              <input
                type="text"
                value={customPath}
                onChange={(e) => setCustomPath(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div className="lg:col-span-1">
              <label className="block text-xs text-slate-400 mb-1">
                {t('Repeat', '連打数')}
              </label>
              <input
                type="number"
                min={1}
                max={10}
                value={repeatCount}
                onChange={(e) => setRepeatCount(Math.max(1, Math.min(10, Number(e.target.value))))}
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div className="lg:col-span-2 flex items-end">
              <label className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={customStream}
                  onChange={(e) => setCustomStream(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span className="font-mono text-slate-200">SSE Stream</span>
              </label>
            </div>
          </div>

          <div className="flex flex-col md:flex-row gap-3">
            <textarea
              rows={2}
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              placeholder="Enter custom prompt to send through GateKeep Proxy (:8110)..."
              className="flex-1 rounded-xl bg-slate-950 border border-slate-800 p-3 font-mono text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
            />
            <button
              type="submit"
              disabled={runningScenario !== null}
              className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition cursor-pointer disabled:opacity-50 shrink-0"
            >
              {runningScenario === 'custom' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {t('Sending...', '送信中...')}
                </>
              ) : (
                <>
                  <Send className="w-4 h-4" />
                  {t('Send Through Proxy', 'プロキシ経由で送信')}
                  <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
