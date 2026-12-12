import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Play, Send } from 'lucide-react';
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
  getVerdictMeta,
  renderHighlightedRedactions,
} from '../utils/format';

interface PlaygroundTabProps {
  onScenarioComplete: () => Promise<void>;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

interface ScenarioItemDef {
  id: PlaygroundScenarioId;
  titleEn: string;
  titleJa: string;
  summaryEn: string;
  summaryJa: string;
  expectedMeta: string;
}

const SAMPLE_DLP_PROMPT =
  'Summarize deployment notes for PROJ-SECRET-2026. Contact ceo-secret@corp.jp or 090-1234-5678. Temp creds: sk-proj-LiveSecretKey99887766554433221100, AWS AKIAIOSFODNN7EXAMPLE, billing Visa 4532-0151-1283-0366.';

const SCENARIOS: ScenarioItemDef[] = [
  {
    id: 'sse_stream',
    titleEn: '1. SSE Streaming Chat',
    titleJa: '1. SSE ストリーミング応答 & トークン計測',
    summaryEn: 'Zero-buffer SSE proxy (:8110 → :8112) with real token & USD/JPY accounting.',
    summaryJa: 'ゼロバッファリング SSE 中継 (:8110 → :8112) とトークン・通貨コスト計測を検証。',
    expectedMeta: 'HTTP 200 · text/event-stream',
  },
  {
    id: 'dlp_redact',
    titleEn: '2. Secret & PII Leak Protection (DLP)',
    titleJa: '2. 機密キー & 個人情報 DLP 自動マスク保護',
    summaryEn: 'Redacts OpenAI/AWS keys, Luhn Visa card, phone, and email in-flight before upstream.',
    summaryJa: 'APIキー・Luhn検証カード・電話番号・メールを上流送信前に [REDACTED:*] へ置換。',
    expectedMeta: 'HTTP 200 · [REDACTED:*]',
  },
  {
    id: 'runaway_loop',
    titleEn: '3. Runaway AI Agent Loop Stopper',
    titleJa: '3. 暴走 AI エージェント無限ループ遮断',
    summaryEn: 'Fires rapid identical prompts until SHA-256 streak detector trips HTTP 429 breaker.',
    summaryJa: '同一プロンプト連打で SHA-256 連続検知を作動させ、閾値到達で HTTP 429 遮断。',
    expectedMeta: 'Calls 1..3 → 200 · Call 4 → 429',
  },
  {
    id: 'rbac_forbidden',
    titleEn: '4. RBAC & Header Spoofing Defense',
    titleJa: '4. RBAC 権限強制 & ヘッダー偽装防御',
    summaryEn: 'Strips spoofed X-GateKeep-Role: admin header at ingress and enforces viewer 403.',
    summaryJa: '偽装 X-GateKeep-Role: admin ヘッダーを入口で除去し、viewer 権限の 403 拒否を実証。',
    expectedMeta: 'HTTP 403 · RBAC Denied',
  },
  {
    id: 'quota_exceeded',
    titleEn: '5. Budget Quota Ceiling Enforcement',
    titleJa: '5. テナント予算クォータ上限の強制遮断',
    summaryEn: 'Triggers pre-flight token & USD/JPY budget ceiling check on sandbox-tight key.',
    summaryJa: '低予算テナントキーで実行前プリフライト予算検査を作動させ HTTP 429 で遮断。',
    expectedMeta: 'HTTP 429 · Quota Limit',
  },
];

function tryParseJson(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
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
  const isJa = lang === 'ja';

  const [runningScenario, setRunningScenario] = useState<PlaygroundScenarioId | null>(null);
  const [activeScenario, setActiveScenario] = useState<PlaygroundScenarioId>('dlp_redact');
  const [result, setResult] = useState<PlaygroundRunResponse | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [lastRequest, setLastRequest] = useState<PlaygroundRunRequest>({ scenario: 'dlp_redact' });
  const [showRawHeaders, setShowRawHeaders] = useState<boolean>(false);
  const [customOpen, setCustomOpen] = useState<boolean>(false);

  const [customRole, setCustomRole] = useState<'developer' | 'viewer' | 'admin' | 'tight_budget'>('developer');
  const [customMethod, setCustomMethod] = useState<'POST' | 'GET' | 'DELETE'>('POST');
  const [customPath, setCustomPath] = useState('/v1/chat/completions');
  const [customStream, setCustomStream] = useState(false);
  const [repeatCount, setRepeatCount] = useState(1);
  const [customPrompt, setCustomPrompt] = useState(
    'Explain how GateKeep protects self-hosted Dify, n8n, and Ollama clusters from data leaks.'
  );

  const executeRequest = async (req: PlaygroundRunRequest) => {
    setLastRequest(req);
    setRunningScenario(req.scenario);
    setActiveScenario(req.scenario);
    setRunError(null);
    try {
      const res = await api.runPlayground(req);
      setResult(res);
      await onScenarioComplete();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setRunError(msg);
      onToast({
        kind: 'error',
        title: t('Playground Execution Failed', '検証シナリオの実行に失敗しました'),
        detail: msg,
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

  const inspectorState: 'loading' | 'error' | 'empty' | 'content' =
    runningScenario !== null
      ? 'loading'
      : runError && !result
        ? 'error'
        : !result
          ? 'empty'
          : 'content';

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
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start min-w-0">
      <div className="xl:col-span-5 flex flex-col gap-3 min-w-0">
        <section className="ui-table-card" aria-label={t('Verification scenarios', '検証シナリオ一覧')}>
          <div className="flex items-center justify-between gap-2 select-none" style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-default)' }}>
            <h2 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 600 }}>
              {t('Verification Scenarios', '検証シナリオ (実プロキシ実行)')}
            </h2>
            <span style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>:8110 → :8112</span>
          </div>

          <div>
            {SCENARIOS.map((sc, idx) => {
              const isSelected = activeScenario === sc.id;
              const isRunning = runningScenario === sc.id;
              return (
                <div
                  key={sc.id}
                  style={{
                    padding: '12px 16px',
                    borderBottom: idx < SCENARIOS.length - 1 ? '1px solid var(--border-subtle)' : 'none',
                    borderLeft: isSelected ? '2px solid var(--accent-solid)' : '2px solid transparent',
                    backgroundColor: isSelected ? 'var(--bg-subtle)' : 'transparent',
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: '12px',
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 'var(--text-dense)', fontWeight: 600, color: 'var(--fg-primary)' }}>
                      {isJa ? sc.titleJa : sc.titleEn}
                    </div>
                    <div style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)', marginTop: '2px' }}>
                      {isJa ? sc.summaryJa : sc.summaryEn}
                    </div>
                    <div className="tabular-nums" style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', marginTop: '4px' }}>
                      {sc.expectedMeta}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={runningScenario !== null}
                    onClick={() => void executeRequest({ scenario: sc.id })}
                    className={`ui-btn ui-btn-sm ${isSelected && !customOpen ? 'ui-btn-primary' : 'ui-btn-secondary'}`}
                    style={{ flexShrink: 0, marginTop: '2px' }}
                    aria-label={`Run Scenario ${sc.titleEn}`}
                  >
                    <Play className="w-3 h-3" aria-hidden="true" />
                    <span>{isRunning ? 'Executing...' : t('Run Scenario', 'シナリオ実行')}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        <section className="ui-table-card" aria-label={t('Custom request builder', 'カスタムリクエスト')}>
          <button
            type="button"
            aria-expanded={customOpen}
            onClick={() => {
              setCustomOpen((prev) => !prev);
              if (!customOpen) setActiveScenario('custom');
            }}
            className="w-full flex items-center justify-between gap-2 cursor-pointer"
            style={{
              padding: '12px 16px',
              background: 'transparent',
              border: 'none',
              color: 'var(--fg-primary)',
              fontFamily: 'var(--font-sans)',
              fontSize: 'var(--text-base)',
              fontWeight: 600,
              textAlign: 'left',
            }}
          >
            <span>{t('Custom Request Builder', 'カスタム・プロンプト & パス検証')}</span>
            {customOpen ? (
              <ChevronUp className="w-4 h-4" style={{ color: 'var(--fg-muted)' }} aria-hidden="true" />
            ) : (
              <ChevronDown className="w-4 h-4" style={{ color: 'var(--fg-muted)' }} aria-hidden="true" />
            )}
          </button>

          {customOpen && (
            <form
              onSubmit={handleRunCustom}
              style={{ padding: '14px 16px', borderTop: '1px solid var(--border-default)', display: 'flex', flexDirection: 'column', gap: '12px' }}
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="gk-cust-role" style={{ display: 'block', fontSize: 'var(--text-xs)', color: 'var(--fg-secondary)', marginBottom: '4px', fontWeight: 500 }}>
                    {t('Caller Persona', '呼び出しロール')}
                  </label>
                  <select
                    id="gk-cust-role"
                    value={customRole}
                    onChange={(e) => setCustomRole(e.target.value as 'developer' | 'viewer' | 'admin' | 'tight_budget')}
                    className="ui-select ui-select-sm"
                    style={{ width: '100%' }}
                  >
                    <option value="developer">developer (engineering)</option>
                    <option value="admin">admin (engineering)</option>
                    <option value="viewer">viewer (audit-viewers)</option>
                    <option value="tight_budget">tight_budget (sandbox-tight)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="gk-cust-method" style={{ display: 'block', fontSize: 'var(--text-xs)', color: 'var(--fg-secondary)', marginBottom: '4px', fontWeight: 500 }}>
                    {t('HTTP Method', 'HTTP メソッド')}
                  </label>
                  <select
                    id="gk-cust-method"
                    value={customMethod}
                    onChange={(e) => setCustomMethod(e.target.value as 'POST' | 'GET' | 'DELETE')}
                    className="ui-select ui-select-sm"
                    style={{ width: '100%' }}
                  >
                    <option value="POST">POST</option>
                    <option value="GET">GET</option>
                    <option value="DELETE">DELETE</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                <div className="sm:col-span-7">
                  <label htmlFor="gk-cust-path" style={{ display: 'block', fontSize: 'var(--text-xs)', color: 'var(--fg-secondary)', marginBottom: '4px', fontWeight: 500 }}>
                    {t('Target Path', 'ターゲットパス')}
                  </label>
                  <input id="gk-cust-path" type="text" value={customPath} onChange={(e) => setCustomPath(e.target.value)} className="ui-input ui-input-sm font-code" style={{ width: '100%' }} />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="gk-cust-rep" style={{ display: 'block', fontSize: 'var(--text-xs)', color: 'var(--fg-secondary)', marginBottom: '4px', fontWeight: 500 }}>
                    {t('Repeat', '連打')}
                  </label>
                  <input id="gk-cust-rep" type="number" min={1} max={10} value={repeatCount} onChange={(e) => setRepeatCount(Math.max(1, Math.min(10, Number(e.target.value))))} className="ui-input ui-input-sm tabular-nums" style={{ width: '100%' }} />
                </div>

                <div className="sm:col-span-3 flex items-center gap-2" style={{ height: '28px' }}>
                  <button type="button" role="switch" aria-checked={customStream} aria-label="SSE Stream" className="ui-switch" onClick={() => setCustomStream((prev) => !prev)}>
                    <span className="ui-switch-thumb" />
                  </button>
                  <span style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-secondary)' }}>SSE</span>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label htmlFor="gk-cust-prompt" style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-secondary)', fontWeight: 500 }}>
                    {t('Prompt Payload', '送信プロンプト')}
                  </label>
                  <button type="button" onClick={() => setCustomPrompt(SAMPLE_DLP_PROMPT)} className="ui-btn ui-btn-sm ui-btn-ghost" style={{ height: '22px', padding: '0 6px', fontSize: 'var(--text-xs)' }}>
                    {t('Insert Sample Secrets & PII', 'サンプル機密データを挿入')}
                  </button>
                </div>
                <textarea id="gk-cust-prompt" rows={3} value={customPrompt} onChange={(e) => setCustomPrompt(e.target.value)} className="ui-textarea" style={{ width: '100%' }} />
              </div>

              <div className="flex justify-end">
                <button type="submit" disabled={runningScenario !== null} className="ui-btn ui-btn-primary">
                  <Send className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{runningScenario === 'custom' ? 'Executing...' : t('Send Through Proxy', 'プロキシ経由で送信')}</span>
                </button>
              </div>
            </form>
          )}
        </section>
      </div>

      <section className="ui-table-card xl:col-span-7 min-w-0" aria-label={t('Execution diff inspector', '実行結果・差分インスペクタ')}>
        {inspectorState === 'loading' && (
          <div aria-busy="true" style={{ padding: '40px 24px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div className="inline-flex items-center gap-2" style={{ fontWeight: 600 }}>
              <span className="ui-dot ui-dot-neutral" />
              <span>Executing... ({runningScenario})</span>
            </div>
            <div style={{ color: 'var(--fg-secondary)' }}>
              {t(
                'Sending live loopback HTTP request through GateKeep Proxy (:8110 → :8112)…',
                'GateKeep プロキシ (:8110 → :8112) 経由で実リクエストを実行しています…'
              )}
            </div>
          </div>
        )}

        {inspectorState === 'error' && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3" style={{ padding: '24px' }}>
            <div className="flex flex-col gap-1">
              <div className="inline-flex items-center gap-2">
                <span className="ui-dot ui-dot-danger" />
                <span style={{ fontWeight: 600, color: 'var(--danger-fg)' }}>{t('Scenario execution failed', 'シナリオ実行に失敗しました')}</span>
              </div>
              <div style={{ color: 'var(--fg-secondary)' }}>{runError}</div>
            </div>
            <button type="button" className="ui-btn ui-btn-sm ui-btn-secondary" onClick={() => void executeRequest(lastRequest)}>
              {t('Retry', '再試行')}
            </button>
          </div>
        )}

        {inspectorState === 'empty' && (
          <div style={{ padding: '44px 24px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div className="inline-flex items-center gap-2">
              <span className="ui-dot ui-dot-neutral" />
              <h3 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 600 }}>
                {t('Ready to inspect live proxy behavior', 'ライブ検証インスペクタ待機中')}
              </h3>
            </div>
            <p style={{ margin: 0, color: 'var(--fg-secondary)', maxWidth: '56ch' }}>
              {t(
                'Select any scenario on the left and click Run Scenario to compare the outbound prompt sent to :8110 against the exact payload received by the upstream LLM (:8112).',
                '左のリストからシナリオを実行すると、プロキシ (:8110) への送信ペイロードと上流LLM (:8112) が実際に受信したペイロードの Before / After 差分がここに表示されます。'
              )}
            </p>
          </div>
        )}

        {inspectorState === 'content' && result && (
          <div>
            <div className="flex flex-wrap items-center justify-between gap-3" style={{ padding: '12px 18px', backgroundColor: 'var(--bg-subtle)', borderBottom: '1px solid var(--border-default)' }}>
              {(() => {
                const v = getVerdictMeta(result.proxy_action, result.proxy_status);
                return (
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="tabular-nums" style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontWeight: 600, color: v.textColor }}>
                      <span className={`ui-dot ${v.dotClass}`} />
                      <span>HTTP {result.proxy_status} · {result.proxy_action}</span>
                    </span>
                    <span style={{ color: 'var(--fg-muted)' }}>·</span>
                    <span style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)' }}>
                      Scenario:{' '}
                      <span className="font-code" style={{ color: 'var(--fg-primary)', fontWeight: 500 }}>{result.scenario}</span>
                    </span>
                    <span style={{ color: 'var(--fg-muted)' }}>·</span>
                    <span className="tabular-nums" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)' }}>{formatLatency(result.latency_ms)}</span>
                  </div>
                );
              })()}
              {result.proxy_response_headers?.['X-GateKeep-Request-ID'] && (
                <code className="font-code" style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>
                  {result.proxy_response_headers['X-GateKeep-Request-ID']}
                </code>
              )}
            </div>

            {(result.sent_body || upstreamReceivedText) && (
              <div style={{ padding: '16px 18px', borderBottom: '1px solid var(--border-default)' }}>
                <h3 style={{ margin: '0 0 10px', fontSize: 'var(--text-base)', fontWeight: 600 }}>
                  {t('Before / After Payload Diff (:8110 Ingress → :8112 Upstream)', 'Before / After ペイロード差分 (:8110 送信 → :8112 上流受信)')}
                </h3>

                <div className="gk-diff-grid">
                  <div className="gk-diff-pane">
                    <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--fg-secondary)', marginBottom: '6px' }}>
                      {t('Before — Client Sent to Proxy (:8110)', 'Before — クライアント送信 (:8110)')}
                    </div>
                    <pre className="font-code" style={{ margin: 0, fontSize: 'var(--text-sm)', lineHeight: '1.45', color: 'var(--fg-secondary)', whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: '220px', overflowY: 'auto' }}>
                      {extractSentPrompt(result.sent_body) || '(empty request body)'}
                    </pre>
                  </div>

                  <div className="gk-diff-pane">
                    <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--fg-primary)', marginBottom: '6px' }}>
                      {t('After — Exact Body Received by Upstream (:8112)', 'After — 上流 (:8112) 実受信ボディ')}
                    </div>
                    <div className="font-code" style={{ fontSize: 'var(--text-sm)', lineHeight: '1.45', color: 'var(--fg-primary)', whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: '220px', overflowY: 'auto' }}>
                      {upstreamReceivedText ? (
                        renderHighlightedRedactions(upstreamReceivedText)
                      ) : (
                        <span style={{ color: 'var(--danger-fg)', fontFamily: 'var(--font-sans)' }}>
                          {t('Blocked pre-flight at proxy boundary — 0 bytes sent to upstream.', 'プロキシ境界で事前遮断されました（上流への送信データ 0 バイト）。')}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {result.attempts && result.attempts.length > 0 && (
              <div style={{ padding: '16px 18px', borderBottom: '1px solid var(--border-default)' }}>
                <h3 style={{ margin: '0 0 10px', fontSize: 'var(--text-base)', fontWeight: 600 }}>
                  {t('Attempt Execution Sequence', '連続試行タイムライン')}
                </h3>
                <div className="w-full overflow-x-auto">
                  <table className="ui-table" style={{ border: '1px solid var(--border-default)' }}>
                    <thead>
                      <tr>
                        <th scope="col">{t('Attempt', '試行')}</th>
                        <th scope="col">{t('Status', 'ステータス')}</th>
                        <th scope="col">{t('Outcome', '結果')}</th>
                        <th scope="col" className="is-right">{t('Latency', '遅延')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.attempts.map((att) => {
                        const blocked = att.status >= 400;
                        return (
                          <tr key={att.attempt}>
                            <td className="tabular-nums" style={{ fontWeight: 500 }}>#{att.attempt}</td>
                            <td className="tabular-nums">
                              <span className="inline-flex items-center gap-1.5" style={{ color: blocked ? 'var(--danger-fg)' : 'var(--fg-primary)', fontWeight: blocked ? 500 : 400 }}>
                                <span className={`ui-dot ${blocked ? 'ui-dot-danger' : 'ui-dot-success'}`} />
                                <span>HTTP {att.status}</span>
                              </span>
                            </td>
                            <td style={{ color: 'var(--fg-secondary)' }}>{att.summary}</td>
                            <td className="is-right tabular-nums" style={{ color: 'var(--fg-secondary)' }}>{formatLatency(att.latency_ms)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {(result.assembled_answer || (result.sse_chunks && result.sse_chunks.length > 0)) && (
              <div style={{ padding: '16px 18px', borderBottom: '1px solid var(--border-default)' }}>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <h3 style={{ margin: '0 0 10px', fontSize: 'var(--text-base)', fontWeight: 600 }}>
                    {t('Assembled Streaming Response', 'SSE ストリーミング結合応答')}
                  </h3>
                  {usagePayload && (
                    <span className="tabular-nums" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}>
                      {formatNumber(usagePayload.total_tokens)} tokens
                      {usagePayload.cost_usd !== undefined ? ` · ${formatUSD(usagePayload.cost_usd)}` : ''}
                    </span>
                  )}
                </div>
                {result.assembled_answer && (
                  <div style={{ padding: '12px 14px', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--bg-inset)', border: '1px solid var(--border-default)', fontFamily: 'var(--font-sans)', fontSize: 'var(--text-base)', lineHeight: 'var(--leading-base)', color: 'var(--fg-primary)', whiteSpace: 'pre-wrap' }}>
                    {result.assembled_answer}
                  </div>
                )}
              </div>
            )}

            {errorPayload &&
              (errorPayload.current_tokens !== undefined ||
                errorPayload.limit_tokens !== undefined ||
                errorPayload.reset_at !== undefined) && (
                <div style={{ padding: '16px 18px', borderBottom: '1px solid var(--border-default)' }}>
                  <h3 style={{ margin: '0 0 10px', fontSize: 'var(--text-base)', fontWeight: 600 }}>
                    {t('HTTP 429 Quota Ceiling Telemetry', 'HTTP 429 予算上限超過テレメトリ')}
                  </h3>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>{t('Tokens Used / Limit', '使用 / 上限トークン')}</div>
                      <div className="tabular-nums" style={{ fontWeight: 600, color: 'var(--warning-fg)' }}>
                        {formatNumber(Number(errorPayload.current_tokens ?? 0))} / {formatNumber(Number(errorPayload.limit_tokens ?? 0))}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>USD</div>
                      <div className="tabular-nums" style={{ fontWeight: 600 }}>
                        {formatUSD(Number(errorPayload.current_usd ?? 0))} / {formatUSD(Number(errorPayload.limit_usd ?? 0))}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>JPY</div>
                      <div className="tabular-nums" style={{ fontWeight: 600 }}>
                        {formatJPY(Number(errorPayload.current_jpy ?? 0))} / {formatJPY(Number(errorPayload.limit_jpy ?? 0))}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>{t('Reset At', 'リセット時刻')}</div>
                      <div className="font-code" style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-secondary)' }}>{String(errorPayload.reset_at ?? '—')}</div>
                    </div>
                  </div>
                </div>
              )}

            <div>
              <button
                type="button"
                aria-expanded={showRawHeaders}
                onClick={() => setShowRawHeaders((prev) => !prev)}
                className="w-full flex items-center justify-between gap-2 cursor-pointer"
                style={{ padding: '10px 18px', background: 'transparent', border: 'none', color: 'var(--fg-secondary)', fontFamily: 'var(--font-sans)', fontSize: 'var(--text-sm)', fontWeight: 500, textAlign: 'left' }}
              >
                <span>{t('Inspect HTTP Headers & Raw Response Payload', 'HTTP ヘッダー & 生レスポンス JSON を表示')}</span>
                {showRawHeaders ? <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" /> : <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />}
              </button>

              {showRawHeaders && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4" style={{ padding: '14px 18px', borderTop: '1px solid var(--border-default)', backgroundColor: 'var(--bg-inset)' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--fg-secondary)', marginBottom: '6px' }}>
                      {t('Client Sent Headers (:8110)', 'クライアント送信ヘッダー (:8110)')}
                    </div>
                    <div className="font-code" style={{ fontSize: 'var(--text-xs)' }}>
                      {Object.entries(result.sent_headers ?? {}).map(([k, v]) => (
                        <div key={k} className="flex justify-between gap-2" style={{ padding: '3px 0', borderBottom: '1px solid var(--border-subtle)' }}>
                          <span style={{ color: 'var(--fg-muted)' }}>{k}:</span>
                          <span style={{ textAlign: 'right', wordBreak: 'break-all' }}>{v}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--fg-secondary)', marginBottom: '6px' }}>
                      {upstreamHeaders
                        ? t('Trusted X-GateKeep-* Headers (:8112)', '上流受信 X-GateKeep-* ヘッダー (:8112)')
                        : t('Proxy HTTP Response Body', 'プロキシ HTTP レスポンス JSON')}
                    </div>
                    {upstreamHeaders ? (
                      <div className="font-code" style={{ fontSize: 'var(--text-xs)' }}>
                        {Object.entries(upstreamHeaders).map(([k, v]) => (
                          <div key={k} className="flex justify-between gap-2" style={{ padding: '3px 0', borderBottom: '1px solid var(--border-subtle)' }}>
                            <span style={{ color: 'var(--fg-muted)' }}>{k}:</span>
                            <span style={{ textAlign: 'right', wordBreak: 'break-all' }}>{v}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <pre className="font-code" style={{ margin: 0, fontSize: 'var(--text-xs)', whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: '180px', overflowY: 'auto' }}>
                        {prettyJson(result.proxy_response_body)}
                      </pre>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
