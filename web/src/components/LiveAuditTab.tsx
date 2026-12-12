import React, { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Download, Pause, Play, Search, X } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { AuditEvent, TabId, TenantRecord } from '../types';
import {
  formatDateTime,
  formatJPY,
  formatLatency,
  formatNumber,
  formatTimeShort,
  formatUSD,
  getVerdictMeta,
  renderHighlightedRedactions,
} from '../utils/format';

interface LiveAuditTabProps {
  events: AuditEvent[];
  tenants: TenantRecord[];
  usdToJpy: number;
  wsConnected: boolean;
  streamPaused: boolean;
  pausedQueueCount: number;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onTogglePause: () => void;
  selectedEvent: AuditEvent | null;
  onSelectEvent: (ev: AuditEvent | null) => void;
  onNavigate: (tab: TabId) => void;
}

const ACTION_OPTIONS: Array<{ value: string; en: string; ja: string }> = [
  { value: '', en: 'All Verdicts', ja: 'すべての判定' },
  { value: 'allowed', en: 'Allowed', ja: '許可 (Allowed)' },
  { value: 'dlp_redacted', en: 'DLP Redacted', ja: 'DLP マスク' },
  { value: 'dlp_blocked', en: 'DLP Blocked', ja: 'DLP 遮断' },
  { value: 'quota_exceeded', en: 'Quota Limit (429)', ja: '予算上限 (429)' },
  { value: 'breaker_tripped', en: 'Loop Breaker (429)', ja: 'ループ遮断 (429)' },
  { value: 'rbac_denied', en: 'RBAC Denied (403)', ja: 'RBAC 拒否 (403)' },
  { value: 'auth_failed', en: 'Auth Failed (401)', ja: '認証失敗 (401)' },
];

export const LiveAuditTab: React.FC<LiveAuditTabProps> = ({
  events,
  tenants,
  usdToJpy,
  wsConnected,
  streamPaused,
  pausedQueueCount,
  loading,
  error,
  onRefresh,
  onTogglePause,
  selectedEvent,
  onSelectEvent,
  onNavigate,
}) => {
  const { lang, t } = useI18n();
  const isJa = lang === 'ja';

  const [actionFilter, setActionFilter] = useState<string>('');
  const [tenantFilter, setTenantFilter] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [copiedReqId, setCopiedReqId] = useState(false);

  useEffect(() => {
    if (!selectedEvent) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onSelectEvent(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedEvent, onSelectEvent]);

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
      const el = document.createElement('textarea');
      el.value = reqId;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      setCopiedReqId(true);
      setTimeout(() => setCopiedReqId(false), 2000);
    }
  };

  const tableState: 'loading' | 'error' | 'empty_all' | 'empty_filtered' | 'content' =
    loading && events.length === 0
      ? 'loading'
      : error && events.length === 0
        ? 'error'
        : events.length === 0
          ? 'empty_all'
          : filteredEvents.length === 0
            ? 'empty_filtered'
            : 'content';

  const fxRate = usdToJpy || 152.0;

  return (
    <div className="flex flex-col gap-4 min-w-0">
      <section className="ui-card flex flex-col gap-3" style={{ padding: '12px 16px' }} aria-label={t('Audit stream controls', '監査ストリーム操作')}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={onTogglePause} className="ui-btn ui-btn-sm ui-btn-secondary">
              {streamPaused ? (
                <>
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {t('Resume Stream', '配信を再開')}
                    {pausedQueueCount > 0 ? ` (+${pausedQueueCount})` : ''}
                  </span>
                </>
              ) : (
                <>
                  <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{t('Pause Stream', '一時停止')}</span>
                </>
              )}
            </button>

            <span className="inline-flex items-center gap-2" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)' }}>
              <span className={`ui-dot ${streamPaused ? 'ui-dot-warning' : wsConnected ? 'ui-dot-success' : 'ui-dot-warning'}`} />
              <span>
                {streamPaused
                  ? t('Stream Paused', '一時停止中')
                  : wsConnected
                    ? t('Live Stream Connected', 'リアルタイム接続中')
                    : t('Reconnecting…', '再接続中…')}
              </span>
              <span style={{ color: 'var(--fg-muted)' }}>·</span>
              <span className="tabular-nums">
                {formatNumber(filteredEvents.length)} / {formatNumber(events.length)} {t('events', '件')}
              </span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href={api.getAuditExportUrl('csv', { action: actionFilter || undefined, tenant_id: tenantFilter || undefined, search: searchQuery.trim() || undefined })}
              onClick={(e) => { e.preventDefault(); handleExport('csv'); }}
              className="ui-btn ui-btn-sm ui-btn-secondary"
              style={{ textDecoration: 'none' }}
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export CSV</span>
            </a>
            <a
              href={api.getAuditExportUrl('json', { action: actionFilter || undefined, tenant_id: tenantFilter || undefined, search: searchQuery.trim() || undefined })}
              onClick={(e) => { e.preventDefault(); handleExport('json'); }}
              className="ui-btn ui-btn-sm ui-btn-secondary"
              style={{ textDecoration: 'none' }}
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export JSON</span>
            </a>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5">
          <div className="sm:col-span-2 lg:col-span-6 relative flex items-center">
            <Search className="w-3.5 h-3.5 pointer-events-none" style={{ position: 'absolute', left: '10px', color: 'var(--fg-muted)' }} aria-hidden="true" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t(
                'Search request ID, user, path, model, DLP rule (OPENAI_KEY…), or preview…',
                'リクエストID・ユーザー・パス・モデル・DLPルール (OPENAI_KEY等) で検索…'
              )}
              aria-label={t('Search audit events', '監査イベント検索')}
              className="ui-input"
              style={{ width: '100%', paddingLeft: '30px' }}
            />
          </div>

          <div className="lg:col-span-3">
            <select value={tenantFilter} onChange={(e) => setTenantFilter(e.target.value)} aria-label={t('Filter by tenant', 'テナント絞り込み')} className="ui-select" style={{ width: '100%' }}>
              <option value="">{t('All Tenants', 'すべてのテナント')}</option>
              {(tenants.length > 0 ? tenants.map((tn) => tn.id) : ['engineering', 'ops-automation', 'sandbox-tight', 'audit-viewers']).map((id) => (
                <option key={id} value={id}>{id}</option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-3">
            <select value={actionFilter} onChange={(e) => setActionFilter(e.target.value)} aria-label={t('Filter by verdict', '判定ステータス絞り込み')} className="ui-select" style={{ width: '100%' }}>
              {ACTION_OPTIONS.map((opt) => (
                <option key={opt.value || 'all'} value={opt.value}>
                  {isJa ? opt.ja : opt.en}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      <section className="ui-table-card" aria-label={t('Audit log table', '監査ログ一覧')}>
        {tableState === 'loading' && (
          <div aria-busy="true" style={{ padding: '28px 18px', color: 'var(--fg-muted)' }}>
            {t('Loading audit ledger…', '監査ログを読み込み中…')}
          </div>
        )}

        {tableState === 'error' && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3" style={{ padding: '18px' }}>
            <div className="inline-flex items-center gap-2">
              <span className="ui-dot ui-dot-danger" />
              <span style={{ color: 'var(--danger-fg)', fontWeight: 500 }}>
                {t('Failed to load audit events:', '監査イベントの取得に失敗:')} {error}
              </span>
            </div>
            <button type="button" className="ui-btn ui-btn-sm ui-btn-secondary" onClick={onRefresh}>
              {t('Retry', '再試行')}
            </button>
          </div>
        )}

        {tableState === 'empty_all' && (
          <div className="flex flex-col items-start gap-2" style={{ padding: '28px 20px' }}>
            <div className="inline-flex items-center gap-2">
              <span className="ui-dot ui-dot-neutral" />
              <span style={{ fontWeight: 600 }}>{t('No audit events captured yet', '監査イベントがまだ記録されていません')}</span>
            </div>
            <p style={{ margin: 0, color: 'var(--fg-secondary)' }}>
              {t(
                'Run a live traffic scenario in Playground to inspect real-time requests and DLP redaction diffs.',
                '検証ラボ (Playground) でテストトラフィックを実行するとリアルタイムに監査イベントが記録されます。'
              )}
            </p>
            <button type="button" className="ui-btn ui-btn-sm ui-btn-secondary mt-1" onClick={() => onNavigate('playground')}>
              {t('Open Playground', '検証ラボを開く')}
            </button>
          </div>
        )}

        {tableState === 'empty_filtered' && (
          <div className="flex flex-wrap items-center justify-between gap-3" style={{ padding: '24px 18px' }}>
            <span style={{ color: 'var(--fg-muted)' }}>
              {t('No events match the active search or filter criteria.', '現在の検索・絞り込み条件に一致するイベントがありません。')}
            </span>
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-secondary"
              onClick={() => { setActionFilter(''); setTenantFilter(''); setSearchQuery(''); }}
            >
              {t('Reset Filters', 'フィルタを解除')}
            </button>
          </div>
        )}

        {tableState === 'content' && (
          <div className="w-full overflow-x-auto" style={{ maxHeight: '620px', overflowY: 'auto' }}>
            <table className="ui-table">
              <thead style={{ position: 'sticky', top: 0, zIndex: 10 }}>
                <tr>
                  <th scope="col">{t('Time', '時刻')}</th>
                  <th scope="col">{t('Verdict', '判定')}</th>
                  <th scope="col">{t('Tenant / Principal', 'テナント / ユーザー')}</th>
                  <th scope="col">{t('Endpoint', 'エンドポイント')}</th>
                  <th scope="col">{t('Model', 'モデル')}</th>
                  <th scope="col" className="is-right">{t('Findings', '検出数')}</th>
                  <th scope="col" className="is-right">{t('Tokens & Cost', 'トークン & コスト')}</th>
                  <th scope="col" className="is-right">{t('Latency', '遅延')}</th>
                </tr>
              </thead>
              <tbody>
                {filteredEvents.map((ev) => {
                  const verdict = getVerdictMeta(ev.action, ev.status_code);
                  const isSelected = Boolean(
                    selectedEvent && (selectedEvent.id === ev.id || selectedEvent.request_id === ev.request_id)
                  );
                  const findings = ev.dlp_findings ?? [];
                  const hitCount = findings.reduce((sum, f) => sum + f.count, 0);
                  const evJpy = ev.cost_jpy ?? ev.cost_usd * fxRate;

                  return (
                    <tr
                      key={ev.id || ev.request_id}
                      className="is-interactive"
                      data-selected={isSelected ? 'true' : undefined}
                      style={{ position: 'relative' }}
                    >
                      <td style={{ whiteSpace: 'nowrap', borderLeft: isSelected ? '2px solid var(--accent-solid)' : '2px solid transparent' }}>
                        <button
                          type="button"
                          onClick={() => onSelectEvent(ev)}
                          className="ui-row-link-btn font-code"
                          style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}
                          aria-label={t(`Inspect request ${ev.request_id || ev.id}`, `リクエスト ${ev.request_id || ev.id} の詳細を表示`)}
                        >
                          {formatTimeShort(ev.timestamp)}
                        </button>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <span className="tabular-nums" style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: verdict.textColor, fontWeight: verdict.weight }}>
                          <span className={`ui-dot ${verdict.dotClass}`} />
                          <span>{isJa ? verdict.jaLabel : verdict.enLabel}</span>
                        </span>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <span style={{ fontWeight: 500 }}>{ev.tenant_id || 'default'}</span>
                        <span style={{ color: 'var(--fg-muted)' }}>{' / '}{ev.user_id || 'anonymous'} ({ev.role || 'user'})</span>
                      </td>
                      <td className="font-code" style={{ fontSize: 'var(--text-sm)', maxWidth: '260px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`${ev.method} ${ev.path}`}>
                        <span style={{ color: 'var(--fg-secondary)' }}>{ev.method}</span>{' '}
                        <span>{ev.path}</span>
                        {ev.is_streaming && (
                          <span style={{ color: 'var(--fg-muted)', marginLeft: '6px', fontSize: 'var(--text-xs)' }}>SSE</span>
                        )}
                      </td>
                      <td style={{ color: 'var(--fg-secondary)', whiteSpace: 'nowrap' }}>{ev.model || '—'}</td>
                      <td className="is-right tabular-nums" style={{ whiteSpace: 'nowrap' }}>
                        <span
                          style={{
                            color: ev.action === 'dlp_blocked' ? 'var(--danger-fg)' : hitCount > 0 ? 'var(--warning-fg)' : 'var(--fg-disabled)',
                            fontWeight: hitCount > 0 || ev.action === 'dlp_blocked' ? 500 : 400,
                          }}
                        >
                          {formatNumber(hitCount)}
                        </span>
                      </td>
                      <td className="is-right tabular-nums" style={{ whiteSpace: 'nowrap' }}>
                        <span>{formatNumber(ev.total_tokens)}</span>
                        <span style={{ color: 'var(--fg-muted)', fontSize: 'var(--text-sm)', marginLeft: '6px' }}>
                          {isJa ? formatJPY(evJpy) : formatUSD(ev.cost_usd)}
                        </span>
                      </td>
                      <td className="is-right tabular-nums" style={{ whiteSpace: 'nowrap', color: ev.latency_ms > 2000 ? 'var(--warning-fg)' : 'var(--fg-secondary)' }}>
                        {formatLatency(ev.latency_ms)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {selectedEvent && (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          style={{ backgroundColor: 'var(--bg-backdrop)' }}
          role="dialog"
          aria-modal="true"
          aria-label={t('Request & DLP Inspector', 'リクエスト & DLP インスペクタ')}
        >
          <div
            style={{
              width: '100%',
              maxWidth: '720px',
              height: '100%',
              overflowY: 'auto',
              backgroundColor: 'var(--bg-surface)',
              borderLeft: '1px solid var(--border-default)',
              boxShadow: 'var(--shadow-modal)',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div className="flex items-start justify-between gap-3" style={{ padding: '16px 20px', borderBottom: '1px solid var(--border-default)' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                {(() => {
                  const v = getVerdictMeta(selectedEvent.action, selectedEvent.status_code);
                  return (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="tabular-nums" style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: 'var(--text-base)', fontWeight: 600, color: v.textColor }}>
                        <span className={`ui-dot ${v.dotClass}`} />
                        <span>HTTP {isJa ? v.jaLabel : v.enLabel}</span>
                      </span>
                      {selectedEvent.is_streaming && (
                        <span style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>· SSE Stream</span>
                      )}
                    </div>
                  );
                })()}

                <div className="flex flex-wrap items-center gap-2" style={{ marginTop: '8px', fontSize: 'var(--text-sm)' }}>
                  <span style={{ color: 'var(--fg-muted)' }}>Request ID:</span>
                  <code className="font-code" style={{ color: 'var(--fg-primary)', wordBreak: 'break-all' }}>
                    {selectedEvent.request_id}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyReqId(selectedEvent.request_id)}
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    style={{ height: '24px', padding: '0 6px' }}
                    aria-label={t('Copy Request ID', 'リクエストIDをコピー')}
                  >
                    {copiedReqId ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                  </button>
                </div>

                <div className="font-code" style={{ marginTop: '4px', fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>
                  {formatDateTime(selectedEvent.timestamp)} · IP {selectedEvent.client_ip || '127.0.0.1'}
                </div>
              </div>

              <button type="button" onClick={() => onSelectEvent(null)} className="ui-btn ui-btn-sm ui-btn-secondary" aria-label={t('Close inspector', 'インスペクタを閉じる')}>
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {selectedEvent.block_reason && (
              <div style={{ padding: '12px 20px', backgroundColor: 'var(--bg-inset)', borderBottom: '1px solid var(--border-default)', borderLeft: '2px solid var(--danger-solid)' }}>
                <span style={{ fontWeight: 600, color: 'var(--danger-fg)', marginRight: '8px' }}>{t('Block Reason:', '遮断理由:')}</span>
                <span style={{ color: 'var(--fg-primary)', wordBreak: 'break-word' }}>{selectedEvent.block_reason}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2.5" style={{ padding: '16px 20px', borderBottom: '1px solid var(--border-default)' }}>
              {[
                { label: t('User ID', 'ユーザーID'), value: selectedEvent.user_id || 'anonymous', mono: false },
                { label: t('Tenant & Role', 'テナント / ロール'), value: `${selectedEvent.tenant_id || '—'} · ${selectedEvent.role || '—'} (${selectedEvent.auth_method || 'api_key'})`, mono: false },
                { label: t('Endpoint', 'エンドポイント'), value: `${selectedEvent.method} ${selectedEvent.path}`, mono: true },
                { label: t('Upstream / Model', '上流 / モデル'), value: `${selectedEvent.upstream || '—'} / ${selectedEvent.model || '—'}`, mono: false },
                {
                  label: t('Tokens (In + Out)', 'トークン (入力 + 出力)'),
                  value: `${formatNumber(selectedEvent.prompt_tokens)} + ${formatNumber(selectedEvent.completion_tokens)} = ${formatNumber(selectedEvent.total_tokens)}`,
                  mono: false,
                  tabular: true,
                },
                {
                  label: t('Cost & Latency', 'コスト & 遅延'),
                  value: `${formatUSD(selectedEvent.cost_usd)} (${formatJPY(selectedEvent.cost_jpy ?? selectedEvent.cost_usd * fxRate)}) · ${formatLatency(selectedEvent.latency_ms)}`,
                  mono: false,
                  tabular: true,
                },
              ].map((item) => (
                <div key={item.label} style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>{item.label}</div>
                  <div
                    className={item.mono ? 'font-code' : item.tabular ? 'tabular-nums' : undefined}
                    style={{ fontSize: 'var(--text-dense)', color: 'var(--fg-primary)', fontWeight: 500, overflowWrap: 'anywhere' }}
                  >
                    {item.value}
                  </div>
                </div>
              ))}
            </div>

            <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border-default)' }}>
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <h3 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 600 }}>
                  {t('Matched DLP Detectors', '検出された DLP ルール')}
                </h3>
                <span className="tabular-nums" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}>
                  {(selectedEvent.dlp_findings ?? []).length} {t('rules', '件')}
                </span>
              </div>

              {(selectedEvent.dlp_findings ?? []).length === 0 ? (
                <div style={{ color: 'var(--fg-muted)' }}>
                  {t('No secret or PII patterns matched in this request.', 'このリクエストでは機密キー・個人情報パターンは検出されませんでした。')}
                </div>
              ) : (
                <table className="ui-table" style={{ border: '1px solid var(--border-default)' }}>
                  <thead>
                    <tr>
                      <th scope="col">{t('Rule ID', 'ルールID')}</th>
                      <th scope="col">{t('Detector', '検出名')}</th>
                      <th scope="col" className="is-right">{t('Hits', '件数')}</th>
                      <th scope="col">{t('Replacement', '置換トークン')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(selectedEvent.dlp_findings ?? []).map((f) => (
                      <tr key={f.rule_id}>
                        <td className="font-code" style={{ fontSize: 'var(--text-sm)', color: 'var(--warning-fg)', fontWeight: 500 }}>{f.rule_id}</td>
                        <td>{f.rule_name}</td>
                        <td className="is-right tabular-nums">{formatNumber(f.count)}</td>
                        <td className="font-code" style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-secondary)', wordBreak: 'break-all' }}>
                          {f.masked_sample} → {f.replacement}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div style={{ padding: '16px 20px', flex: 1 }}>
              <h3 style={{ margin: '0 0 10px', fontSize: 'var(--text-base)', fontWeight: 600 }}>
                {t('Before / After Payload Diff', 'DLP マスク前後ペイロード比較')}
              </h3>
              <div className="gk-diff-grid">
                <div className="gk-diff-pane">
                  <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--fg-secondary)', marginBottom: '6px' }}>
                    {t('Before — Pre-DLP Safe Preview', 'マスク前 (安全部分難読化プレビュー)')}
                  </div>
                  <pre className="font-code" style={{ margin: 0, fontSize: 'var(--text-sm)', lineHeight: '1.45', color: 'var(--fg-secondary)', whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: '260px', overflowY: 'auto' }}>
                    {selectedEvent.original_preview || t('(No request body preview recorded)', '(プレビューなし)')}
                  </pre>
                </div>
                <div className="gk-diff-pane">
                  <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--fg-primary)', marginBottom: '6px' }}>
                    {t('After — Sanitized Payload Sent Upstream', 'マスク後 (上流転送ペイロード)')}
                  </div>
                  <div className="font-code" style={{ fontSize: 'var(--text-sm)', lineHeight: '1.45', color: 'var(--fg-primary)', whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: '260px', overflowY: 'auto' }}>
                    {renderHighlightedRedactions(selectedEvent.redacted_preview || selectedEvent.original_preview)}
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
