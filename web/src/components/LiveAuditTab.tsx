import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Eye,
  FileJson,
  FileSpreadsheet,
  Filter,
  Pause,
  Play,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { AuditEvent, TenantRecord } from '../types';
import {
  formatDateTime,
  formatJPY,
  formatLatency,
  formatNumber,
  formatTimeShort,
  formatUSD,
  getActionBadge,
  getRoleBadgeClass,
  renderHighlightedRedactions,
} from '../utils/format';

interface LiveAuditTabProps {
  events: AuditEvent[];
  tenants: TenantRecord[];
  wsConnected: boolean;
  streamPaused: boolean;
  pausedQueueCount: number;
  onTogglePause: () => void;
  selectedEvent: AuditEvent | null;
  onSelectEvent: (ev: AuditEvent | null) => void;
}

const ACTION_FILTERS: Array<{ value: string; en: string; ja: string }> = [
  { value: '', en: 'All', ja: 'すべて' },
  { value: 'allowed', en: 'Allowed', ja: '許可 (Allowed)' },
  { value: 'dlp_redacted', en: 'DLP Redacted', ja: 'DLP マスク' },
  { value: 'dlp_blocked', en: 'DLP Blocked', ja: 'DLP 遮断' },
  { value: 'quota_exceeded', en: 'Quota Exceeded', ja: '予算超過' },
  { value: 'breaker_tripped', en: 'Breaker Tripped', ja: '暴走遮断' },
  { value: 'rbac_denied', en: 'RBAC Denied', ja: 'RBAC 拒否' },
];

export const LiveAuditTab: React.FC<LiveAuditTabProps> = ({
  events,
  tenants,
  wsConnected,
  streamPaused,
  pausedQueueCount,
  onTogglePause,
  selectedEvent,
  onSelectEvent,
}) => {
  const { lang, t } = useI18n();

  const [actionFilter, setActionFilter] = useState<string>('');
  const [tenantFilter, setTenantFilter] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [copiedReqId, setCopiedReqId] = useState(false);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((ev) => {
      if (actionFilter && ev.action !== actionFilter) return false;
      if (tenantFilter && ev.tenant_id !== tenantFilter) return false;
      if (q) {
        const hay = [
          ev.request_id,
          ev.user_id,
          ev.tenant_id,
          ev.role,
          ev.path,
          ev.method,
          ev.model,
          ev.upstream,
          ev.block_reason,
          ev.original_preview,
          ev.redacted_preview,
          ...(ev.dlp_findings ?? []).map((f) => `${f.rule_id} ${f.rule_name}`),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [events, actionFilter, tenantFilter, searchQuery]);

  const handleExport = (format: 'csv' | 'json') => {
    const url = api.getAuditExportUrl(format, {
      action: actionFilter || undefined,
      tenant_id: tenantFilter || undefined,
      search: searchQuery.trim() || undefined,
    });
    const a = document.createElement('a');
    a.href = url;
    a.download = `gatekeep-audit.${format}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleCopyReqId = async (reqId: string) => {
    try {
      await navigator.clipboard.writeText(reqId);
      setCopiedReqId(true);
      setTimeout(() => setCopiedReqId(false), 2000);
    } catch {
      setCopiedReqId(false);
    }
  };

  return (
    <div className="space-y-4 relative">
      {/* Toolbar: Live Stream Controls, Search, Tenant Filter, Export */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onTogglePause}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer ${
                streamPaused
                  ? 'bg-amber-500/20 text-amber-200 border-amber-500/40 hover:bg-amber-500/30'
                  : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35 hover:bg-emerald-500/25'
              }`}
            >
              {streamPaused ? (
                <>
                  <Play className="w-3.5 h-3.5 fill-current" />
                  {t('Resume Live Stream', 'ライブ配信を再開')}
                  {pausedQueueCount > 0 && (
                    <span className="ml-1 px-1.5 py-0.2 rounded bg-amber-400 text-slate-950 font-mono text-[10px] font-bold">
                      +{pausedQueueCount}
                    </span>
                  )}
                </>
              ) : (
                <>
                  <Pause className="w-3.5 h-3.5" />
                  {t('Pause Live Stream', '一時停止')}
                </>
              )}
            </button>

            <span className="text-xs font-mono text-slate-400">
              {wsConnected
                ? t('WS /admin/ws/events: LIVE', 'WS /admin/ws/events: リアルタイム接続中')
                : t('WS: Reconnecting...', 'WS: 再接続中...')}
              {' · '}
              <strong className="text-slate-200">{filteredEvents.length}</strong>{' '}
              {t('events shown', '件表示')}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href={api.getAuditExportUrl('csv', {
                action: actionFilter || undefined,
                tenant_id: tenantFilter || undefined,
                search: searchQuery.trim() || undefined,
              })}
              onClick={(e) => {
                e.preventDefault();
                handleExport('csv');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-medium transition cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
              Export CSV
            </a>

            <a
              href={api.getAuditExportUrl('json', {
                action: actionFilter || undefined,
                tenant_id: tenantFilter || undefined,
                search: searchQuery.trim() || undefined,
              })}
              onClick={(e) => {
                e.preventDefault();
                handleExport('json');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-medium transition cursor-pointer"
            >
              <FileJson className="w-3.5 h-3.5 text-cyan-400" />
              Export JSON
            </a>
          </div>
        </div>

        {/* Search + Tenant Dropdown */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-8 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t(
                'Search request ID, user, path, model, DLP rule (OPENAI_KEY, CREDIT_CARD...), or sanitized preview...',
                'リクエストID・ユーザー・パス・モデル・DLPルール (OPENAI_KEY等)・ペイロードで検索...'
              )}
              className="w-full pl-9 pr-8 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="md:col-span-4 flex items-center gap-2">
            <Filter className="w-4 h-4 text-slate-400 shrink-0" />
            <select
              value={tenantFilter}
              onChange={(e) => setTenantFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
            >
              <option value="">{t('All Tenants', 'すべてのテナント')}</option>
              {(tenants.length > 0
                ? tenants.map((tn) => tn.id)
                : ['engineering', 'ops-automation', 'sandbox-tight', 'audit-viewers']
              ).map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Status / Action Filter Pills */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {ACTION_FILTERS.map((f) => {
            const active = actionFilter === f.value;
            return (
              <button
                key={f.value || 'all'}
                type="button"
                onClick={() => setActionFilter(f.value)}
                className={`px-3 py-1 rounded-full text-xs font-medium border transition cursor-pointer ${
                  active
                    ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50 font-semibold'
                    : 'bg-slate-950/70 text-slate-400 border-slate-800 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                {lang === 'ja' ? f.ja : f.en}
              </button>
            );
          })}
        </div>
      </div>

      {/* Audit Log Streaming Table */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl overflow-hidden">
        {filteredEvents.length === 0 ? (
          <div className="py-12 px-4 text-center text-xs text-slate-400">
            {t(
              'No audit events match the active filters. Run traffic in the Interactive Playground to inspect live requests & DLP diffs!',
              '条件に一致する監査イベントがありません。Interactive Playground からトラフィックを送信するとリアルタイムに表示されます。'
            )}
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[580px] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-950/90 sticky top-0 z-10 border-b border-slate-800">
                <tr className="text-left text-slate-400 font-mono text-[11px]">
                  <th className="py-3 px-3">{t('Timestamp', '時刻')}</th>
                  <th className="py-3 px-3">{t('Status & Action', 'ステータス / 判定')}</th>
                  <th className="py-3 px-3">{t('Tenant & Principal', 'テナント / ユーザー')}</th>
                  <th className="py-3 px-3">{t('Request & Upstream', 'リクエスト / 上流')}</th>
                  <th className="py-3 px-3">{t('Model & DLP', 'モデル / DLP検出')}</th>
                  <th className="py-3 px-3 text-right">{t('Tokens & Cost', 'トークン / コスト')}</th>
                  <th className="py-3 px-3 text-right">{t('Latency', 'レイテンシ')}</th>
                  <th className="py-3 px-3 text-center">{t('Inspect', '詳細')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono">
                {filteredEvents.map((ev) => {
                  const badge = getActionBadge(ev.action);
                  const isSelected =
                    selectedEvent &&
                    (selectedEvent.id === ev.id ||
                      selectedEvent.request_id === ev.request_id);
                  const findings = ev.dlp_findings ?? [];

                  return (
                    <tr
                      key={ev.id || ev.request_id}
                      onClick={() => onSelectEvent(ev)}
                      className={`cursor-pointer transition ${
                        isSelected
                          ? 'bg-cyan-500/15'
                          : 'hover:bg-slate-800/50'
                      }`}
                    >
                      <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">
                        {formatTimeShort(ev.timestamp)}
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] font-semibold ${badge.classes}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${badge.dotClass}`} />
                          {ev.status_code} · {lang === 'ja' ? badge.jaLabel : badge.label}
                        </span>
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div className="text-slate-100">{ev.user_id || 'anonymous'}</div>
                        <div className="text-[10px] text-slate-400">
                          <span className="text-cyan-300">{ev.tenant_id || '—'}</span> ·{' '}
                          <span>{ev.role || '—'}</span> ({ev.auth_method || 'api_key'})
                        </div>
                      </td>

                      <td className="py-2.5 px-3 max-w-[270px]">
                        <div className="truncate">
                          <span className="text-cyan-300 font-semibold mr-1.5">{ev.method}</span>
                          <span className="text-slate-200">{ev.path}</span>
                        </div>
                        <div className="text-[10px] text-slate-400 truncate">
                          upstream: {ev.upstream || '—'}
                          {ev.is_streaming && (
                            <span className="ml-1.5 text-emerald-400">[SSE]</span>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-3">
                        <div className="text-slate-200">{ev.model || '—'}</div>
                        {findings.length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-1">
                            {findings.map((f) => (
                              <span
                                key={f.rule_id}
                                className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px]"
                              >
                                <ShieldAlert className="w-2.5 h-2.5" />
                                {f.rule_id}×{f.count}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>

                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="text-slate-100">
                          {formatNumber(ev.total_tokens)} tok
                        </div>
                        <div className="text-[10px] text-cyan-300">
                          {formatUSD(ev.cost_usd)} / {formatJPY(ev.cost_jpy)}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 text-right text-emerald-300 whitespace-nowrap">
                        {formatLatency(ev.latency_ms)}
                      </td>

                      <td className="py-2.5 px-3 text-center">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectEvent(ev);
                          }}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 cursor-pointer"
                          title="Inspect DLP & Request Telemetry"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Slide-Over DLP & Request Inspector Drawer */}
      {selectedEvent && (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex justify-end">
          <div className="bg-slate-900 border-l border-slate-700 w-full max-w-3xl h-full overflow-y-auto p-6 shadow-2xl space-y-5">
            {/* Drawer Header */}
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded border font-mono text-xs font-semibold ${
                      getActionBadge(selectedEvent.action).classes
                    }`}
                  >
                    HTTP {selectedEvent.status_code} ·{' '}
                    {getActionBadge(selectedEvent.action).label}
                  </span>
                  {selectedEvent.is_streaming && (
                    <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono text-[11px]">
                      SSE Stream
                    </span>
                  )}
                </div>

                <div className="mt-2 flex items-center gap-2 font-mono text-xs text-slate-300">
                  <span>Request ID:</span>
                  <code className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-cyan-300">
                    {selectedEvent.request_id}
                  </code>
                  <button
                    type="button"
                    onClick={() => handleCopyReqId(selectedEvent.request_id)}
                    className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                    title="Copy Request ID"
                  >
                    {copiedReqId ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
                <div className="mt-1 text-[11px] font-mono text-slate-400">
                  {formatDateTime(selectedEvent.timestamp)} · Client IP:{' '}
                  {selectedEvent.client_ip || '127.0.0.1'}
                </div>
              </div>

              <button
                type="button"
                onClick={() => onSelectEvent(null)}
                className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Block Reason Alert if Blocked */}
            {selectedEvent.block_reason && (
              <div className="rounded-xl bg-rose-950/60 border border-rose-500/40 p-3.5 text-xs font-mono text-rose-200">
                <strong className="text-rose-300">
                  {t('Guardrail Block Reason:', 'ガードレール遮断理由:')}
                </strong>{' '}
                {selectedEvent.block_reason}
              </div>
            )}

            {/* Metadata Grid: Principal & Upstream/Token Accounting */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Principal Card */}
              <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-4 space-y-2 text-xs font-mono">
                <div className="text-slate-400 font-sans font-semibold text-xs mb-1">
                  {t('Authenticated Principal', '認証済みプリンシパル情報')}
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">User ID:</span>
                  <span className="text-slate-100">{selectedEvent.user_id || 'anonymous'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Tenant ID:</span>
                  <span className="text-cyan-300">{selectedEvent.tenant_id || '—'}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-400">RBAC Role:</span>
                  <span
                    className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${getRoleBadgeClass(
                      selectedEvent.role
                    )}`}
                  >
                    {selectedEvent.role || '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Auth Method:</span>
                  <span className="text-emerald-300">{selectedEvent.auth_method || 'api_key'}</span>
                </div>
              </div>

              {/* Upstream, Model & Cost Accounting Card */}
              <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-4 space-y-2 text-xs font-mono">
                <div className="text-slate-400 font-sans font-semibold text-xs mb-1">
                  {t('Upstream, Tokens & Cost Ledger', '上流・トークン・コスト会計')}
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Route:</span>
                  <span className="text-slate-100 truncate">
                    <strong className="text-cyan-300">{selectedEvent.method}</strong>{' '}
                    {selectedEvent.path}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Upstream / Model:</span>
                  <span className="text-slate-200">
                    {selectedEvent.upstream || '—'} /{' '}
                    <strong className="text-indigo-300">{selectedEvent.model || '—'}</strong>
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Tokens (In/Out/Total):</span>
                  <span className="text-slate-100">
                    {formatNumber(selectedEvent.prompt_tokens)} +{' '}
                    {formatNumber(selectedEvent.completion_tokens)} ={' '}
                    <strong>{formatNumber(selectedEvent.total_tokens)}</strong>
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Cost & Latency:</span>
                  <span>
                    <strong className="text-cyan-300">{formatUSD(selectedEvent.cost_usd)}</strong> (
                    {formatJPY(selectedEvent.cost_jpy)}) ·{' '}
                    <strong className="text-emerald-300">
                      {formatLatency(selectedEvent.latency_ms)}
                    </strong>
                  </span>
                </div>
              </div>
            </div>

            {/* Matched DLP Findings */}
            <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-amber-400" />
                  {t(
                    'Matched DLP Secret & PII Detectors',
                    '検出された DLP 機密・個人情報ルール'
                  )}
                </h4>
                <span className="text-[11px] font-mono text-slate-400">
                  {(selectedEvent.dlp_findings ?? []).length} rules matched
                </span>
              </div>

              {(selectedEvent.dlp_findings ?? []).length === 0 ? (
                <div className="text-xs text-slate-500 font-mono">
                  {t(
                    'No sensitive secrets or PII patterns detected in this request payload.',
                    'このリクエストでは機密キーや個人情報パターンは検出されませんでした。'
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {(selectedEvent.dlp_findings ?? []).map((f) => (
                    <div
                      key={f.rule_id}
                      className="rounded-lg bg-slate-900 border border-amber-500/30 p-3 text-xs font-mono space-y-1"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-amber-300">{f.rule_id}</span>
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-200 text-[10px]">
                          ×{f.count} ({f.category})
                        </span>
                      </div>
                      <div className="text-slate-300 font-sans text-[11px]">{f.rule_name}</div>
                      <div className="text-[11px] text-slate-400 break-all">
                        {f.masked_sample} →{' '}
                        <span className="text-emerald-300">{f.replacement}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Side-by-Side Pre-Redaction Obfuscated Preview vs. Upstream Sanitized Payload */}
            <div className="space-y-2.5">
              <h4 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                <Download className="w-3.5 h-3.5 text-cyan-400" />
                {t(
                  'Side-by-Side Payload Diff: Pre-Redaction (Obfuscated Safe Preview) vs. Upstream Sanitized Payload',
                  'ペイロード比較: マスク前プレビュー (安全難読化済) vs. 上流LLMへ転送されたサニタイズ済ペイロード'
                )}
              </h4>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {/* Pre-Redaction Obfuscated Preview */}
                <div className="rounded-xl bg-slate-950 border border-rose-500/30 p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-mono">
                    <span className="text-rose-300 font-semibold">
                      {t('1. Pre-Redaction Obfuscated Preview', '1. マスク前 (安全部分難読化プレビュー)')}
                    </span>
                    <span className="text-slate-500">Zero Raw Secrets Stored</span>
                  </div>
                  <pre className="text-xs font-mono text-slate-300 whitespace-pre-wrap break-all leading-relaxed max-h-64 overflow-y-auto">
                    {selectedEvent.original_preview ||
                      t('(No request body preview recorded)', '(プレビューなし)')}
                  </pre>
                </div>

                {/* Upstream Sanitized Payload */}
                <div className="rounded-xl bg-slate-950 border border-emerald-500/30 p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-mono">
                    <span className="text-emerald-300 font-semibold">
                      {t(
                        '2. Upstream Sanitized Payload ([REDACTED:...])',
                        '2. 上流受信サニタイズ済ペイロード ([REDACTED:...])'
                      )}
                    </span>
                    <span className="text-emerald-400">Forwarded Safely</span>
                  </div>
                  <div className="text-xs font-mono text-slate-200 whitespace-pre-wrap break-all leading-relaxed max-h-64 overflow-y-auto">
                    {renderHighlightedRedactions(
                      selectedEvent.redacted_preview || selectedEvent.original_preview
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
