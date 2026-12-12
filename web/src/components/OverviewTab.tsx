import React, { useMemo, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { EChart } from './EChart';
import { useI18n } from '../i18n';
import type { AuditEvent, DashboardStats, HealthResponse, TabId } from '../types';
import {
  formatCompactTokens,
  formatJPY,
  formatLatency,
  formatNumber,
  formatTimeShort,
  formatUSD,
  getVerdictMeta,
} from '../utils/format';

interface OverviewTabProps {
  stats: DashboardStats | null;
  health: HealthResponse | null;
  recentEvents: AuditEvent[];
  wsConnected: boolean;
  usdToJpy: number;
  theme: 'light' | 'dark';
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onNavigate: (tab: TabId) => void;
  onInspectEvent: (ev: AuditEvent) => void;
}

type AuditQuickFilter = 'all' | 'flagged' | 'blocked';

function formatBucketLabel(bucket: string): string {
  if (!bucket) return '';
  const d = new Date(bucket);
  if (!Number.isNaN(d.getTime())) {
    return d.toLocaleTimeString('en-GB', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return bucket;
}

const CHART_FONT =
  '"Inter", "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif';

export const OverviewTab: React.FC<OverviewTabProps> = ({
  stats,
  recentEvents,
  usdToJpy,
  theme,
  loading,
  error,
  onRefresh,
  onNavigate,
  onInspectEvent,
}) => {
  const { lang, t } = useI18n();
  const isJa = lang === 'ja';
  const [quickFilter, setQuickFilter] = useState<AuditQuickFilter>('all');

  const fxRate = usdToJpy || stats?.usd_to_jpy || 152.0;
  const timeseries = stats?.timeseries ?? [];

  const modelBreakdown = useMemo(() => {
    const list = stats?.model_breakdown ? [...stats.model_breakdown] : [];
    return list.sort((a, b) => b.tokens - a.tokens);
  }, [stats?.model_breakdown]);

  const maxModelTokens = useMemo(() => {
    if (modelBreakdown.length === 0) return 1;
    return Math.max(1, ...modelBreakdown.map((m) => m.tokens || m.requests || 1));
  }, [modelBreakdown]);

  const viewState: 'loading' | 'error' | 'empty' | 'content' = useMemo(() => {
    if (loading && !stats) return 'loading';
    if (error && !stats) return 'error';
    if (
      !stats ||
      (stats.total_requests === 0 &&
        recentEvents.length === 0 &&
        stats.timeseries.length === 0)
    ) {
      return 'empty';
    }
    return 'content';
  }, [loading, error, stats, recentEvents.length]);

  const chartOption = useMemo<EChartsOption>(() => {
    const isDark = theme === 'dark';
    const axisLineColor = isDark ? 'rgba(255, 255, 255, 0.12)' : '#e2e6ec';
    const splitLineColor = isDark ? 'rgba(255, 255, 255, 0.07)' : '#eef0f3';
    const labelColor = isDark ? '#8a919e' : '#6e7683';
    const tooltipBg = isDark ? '#1c212b' : '#ffffff';
    const tooltipBorder = isDark ? 'rgba(255, 255, 255, 0.14)' : '#e2e6ec';
    const tooltipFg = isDark ? '#eef1f6' : '#111418';
    const lineAllowedColor = isDark ? '#528bff' : '#2563eb';
    const barDlpColor = isDark ? '#e09f1f' : '#d97706';
    const barBlockedColor = isDark ? '#e5484d' : '#dc2626';
    const lineTokensColor = isDark ? '#828b99' : '#64748b';

    const buckets = timeseries.map((pt) => formatBucketLabel(pt.bucket));
    const allowedData = timeseries.map((pt) =>
      Math.max(0, (pt.requests || 0) - (pt.blocked_requests || 0) - (pt.dlp_redacted || 0))
    );
    const dlpData = timeseries.map((pt) => pt.dlp_redacted || 0);
    const blockedData = timeseries.map((pt) => pt.blocked_requests || 0);
    const tokensData = timeseries.map((pt) => pt.tokens || 0);

    return {
      animation: false,
      grid: { top: 12, right: 10, bottom: 6, left: 6, containLabel: true },
      tooltip: {
        trigger: 'axis',
        backgroundColor: tooltipBg,
        borderColor: tooltipBorder,
        borderWidth: 1,
        padding: [8, 10],
        textStyle: { color: tooltipFg, fontSize: 12, fontFamily: CHART_FONT },
        extraCssText: 'border-radius: 6px; box-shadow: none;',
      },
      xAxis: {
        type: 'category',
        data: buckets,
        axisLine: { show: true, lineStyle: { color: axisLineColor, width: 1 } },
        axisTick: { show: false },
        axisLabel: { color: labelColor, fontFamily: CHART_FONT, fontSize: 11, hideOverlap: true, margin: 8 },
        splitLine: { show: false },
      },
      yAxis: [
        {
          type: 'value',
          minInterval: 1,
          splitNumber: 4,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: labelColor, fontFamily: CHART_FONT, fontSize: 11 },
          splitLine: { show: true, lineStyle: { color: splitLineColor, width: 1, type: 'solid' } },
        },
        {
          type: 'value',
          minInterval: 1,
          splitNumber: 4,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: labelColor,
            fontFamily: CHART_FONT,
            fontSize: 11,
            formatter: (val: number) => formatCompactTokens(val),
          },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: isJa ? '許可' : 'Allowed',
          type: 'line',
          yAxisIndex: 0,
          smooth: false,
          symbol: 'circle',
          symbolSize: 4,
          showSymbol: timeseries.length <= 24,
          lineStyle: { color: lineAllowedColor, width: 2 },
          itemStyle: { color: lineAllowedColor },
          data: allowedData,
        },
        {
          name: isJa ? 'DLPマスク' : 'DLP Redacted',
          type: 'bar',
          stack: 'guardrails',
          yAxisIndex: 0,
          barMaxWidth: 12,
          itemStyle: { color: barDlpColor },
          data: dlpData,
        },
        {
          name: isJa ? '遮断' : 'Blocked',
          type: 'bar',
          stack: 'guardrails',
          yAxisIndex: 0,
          barMaxWidth: 12,
          itemStyle: { color: barBlockedColor, borderRadius: [2, 2, 0, 0] },
          data: blockedData,
        },
        {
          name: isJa ? 'トークン' : 'Tokens',
          type: 'line',
          yAxisIndex: 1,
          smooth: false,
          symbol: 'none',
          lineStyle: { color: lineTokensColor, width: 1.5, type: 'dashed' },
          itemStyle: { color: lineTokensColor },
          data: tokensData,
        },
      ],
    };
  }, [timeseries, theme, isJa]);

  const filteredRecent = useMemo(() => {
    return recentEvents
      .filter((ev) => {
        if (quickFilter === 'flagged') return ev.action !== 'allowed';
        if (quickFilter === 'blocked') {
          return ev.action !== 'allowed' && ev.action !== 'dlp_redacted';
        }
        return true;
      })
      .slice(0, 8);
  }, [recentEvents, quickFilter]);

  const handleInspectRow = (ev: AuditEvent) => {
    onInspectEvent(ev);
    onNavigate('audit');
  };

  const totalRequests = stats?.total_requests ?? 0;
  const allowedRequests = stats?.allowed_requests ?? 0;
  const allowRate =
    totalRequests > 0 ? ((allowedRequests / totalRequests) * 100).toFixed(1) : '100.0';
  const totalCostUsd = stats?.total_cost_usd ?? 0;
  const totalCostJpy = stats?.total_cost_jpy ?? totalCostUsd * fxRate;

  const dlpRedactedCount = stats?.dlp_redacted_count ?? 0;
  const dlpBlockedCount = stats?.dlp_blocked_count ?? 0;
  const dlpTotalCount = dlpRedactedCount + dlpBlockedCount;
  const dlpColor =
    dlpBlockedCount > 0
      ? 'var(--danger-fg)'
      : dlpRedactedCount > 0
        ? 'var(--warning-fg)'
        : 'var(--fg-primary)';

  const breakerCount = stats?.breaker_tripped_count ?? 0;
  const quotaCount = stats?.quota_exceeded_count ?? 0;
  const rbacAuthCount = (stats?.rbac_denied_count ?? 0) + (stats?.auth_failed_count ?? 0);
  const policyBlockTotal = breakerCount + quotaCount + rbacAuthCount;
  const policyColor = policyBlockTotal > 0 ? 'var(--danger-fg)' : 'var(--fg-primary)';

  const avgLatency = stats?.avg_latency_ms ?? 0;
  const p95Latency = stats?.p95_latency_ms ?? 0;
  const latencyColor = p95Latency > 2000 ? 'var(--warning-fg)' : 'var(--fg-primary)';

  if (viewState === 'loading') {
    return (
      <section aria-busy="true" aria-label={t('Loading telemetry', '計測データを読み込み中')} className="flex flex-col gap-4">
        <div className="gk-kpi-strip">
          {[0, 1, 2, 3, 4].map((idx) => (
            <div key={idx} className="gk-kpi-cell">
              <div style={{ width: '72px', height: '12px', borderRadius: '4px', backgroundColor: 'var(--bg-subtle)' }} />
              <div style={{ width: '96px', height: '24px', marginTop: '4px', borderRadius: '4px', backgroundColor: 'var(--bg-subtle)' }} />
              <div style={{ width: '112px', height: '12px', marginTop: '4px', borderRadius: '4px', backgroundColor: 'var(--bg-subtle)' }} />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="ui-card lg:col-span-8" style={{ height: '272px' }}>
            <div style={{ width: '100%', height: '100%', borderRadius: '6px', backgroundColor: 'var(--bg-inset)' }} />
          </div>
          <div className="ui-card lg:col-span-4" style={{ height: '272px' }}>
            <div style={{ width: '100%', height: '100%', borderRadius: '6px', backgroundColor: 'var(--bg-inset)' }} />
          </div>
        </div>
      </section>
    );
  }

  if (viewState === 'error') {
    return (
      <section role="alert" className="ui-card flex flex-wrap items-center justify-between gap-4" style={{ borderColor: 'var(--danger-border)' }}>
        <div className="flex flex-col gap-1 min-w-0">
          <div className="inline-flex items-center gap-2">
            <span className="ui-dot ui-dot-danger" />
            <span style={{ fontWeight: 600, fontSize: 'var(--text-base)' }}>
              {t('Unable to load gateway telemetry', '計測データの取得に失敗しました')}
            </span>
          </div>
          <div style={{ color: 'var(--fg-secondary)' }}>{error}</div>
        </div>
        <button type="button" className="ui-btn ui-btn-sm ui-btn-secondary" onClick={onRefresh}>
          {t('Retry', '再試行')}
        </button>
      </section>
    );
  }

  if (viewState === 'empty') {
    return (
      <section className="ui-card flex flex-col items-start gap-2" style={{ padding: '28px 24px' }}>
        <div className="inline-flex items-center gap-2">
          <span className="ui-dot ui-dot-neutral" />
          <h2 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 600 }}>
            {t('No proxy traffic recorded yet', 'プロキシ通過トラフィックがまだありません')}
          </h2>
        </div>
        <p style={{ margin: 0, color: 'var(--fg-secondary)', maxWidth: '58ch' }}>
          {t(
            'Send requests through the reverse proxy or run a scenario in Playground to populate live telemetry and DLP audit logs.',
            'リバースプロキシ経由でリクエストを送信するか、検証ラボでシナリオを実行するとリアルタイム指標と監査ログが表示されます。'
          )}
        </p>
        <div className="flex items-center gap-2 mt-2">
          <button type="button" className="ui-btn ui-btn-sm ui-btn-secondary" onClick={() => onNavigate('playground')}>
            {t('Run Scenario in Playground', '検証ラボでシナリオを実行')}
          </button>
          <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={onRefresh}>
            {t('Refresh', '再読み込み')}
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="flex flex-col gap-4 min-w-0">
      {error && (
        <div role="alert" className="ui-card flex flex-wrap items-center justify-between gap-3" style={{ padding: '10px 16px', borderColor: 'var(--warning-border)' }}>
          <span className="inline-flex items-center gap-2" style={{ color: 'var(--fg-secondary)' }}>
            <span className="ui-dot ui-dot-warning" />
            <span>{t('Sync warning:', '同期警告:')} {error}</span>
          </span>
          <button type="button" className="ui-btn ui-btn-sm ui-btn-secondary" onClick={onRefresh}>
            {t('Retry', '再試行')}
          </button>
        </div>
      )}

      <section className="gk-kpi-strip" aria-label={t('Key metrics', '主要指標')}>
        <div className="gk-kpi-cell">
          <div className="gk-kpi-label">{t('Requests', '総リクエスト')}</div>
          <div className="gk-kpi-value tabular-nums">{formatNumber(totalRequests)}</div>
          <div className="gk-kpi-meta tabular-nums">
            {isJa ? `許可 ${formatNumber(allowedRequests)} 件 (${allowRate}%)` : `${formatNumber(allowedRequests)} allowed (${allowRate}%)`}
          </div>
        </div>
        <div className="gk-kpi-cell">
          <div className="gk-kpi-label">{t('Cost & Tokens', '推定コスト & トークン')}</div>
          <div className="gk-kpi-value tabular-nums">
            {isJa ? formatJPY(totalCostJpy) : formatUSD(totalCostUsd)}
          </div>
          <div className="gk-kpi-meta tabular-nums">
            {isJa
              ? `${formatUSD(totalCostUsd)} · ${formatCompactTokens(stats?.total_tokens)} tok`
              : `${formatJPY(totalCostJpy)} · ${formatCompactTokens(stats?.total_tokens)} tok`}
          </div>
        </div>
        <div className="gk-kpi-cell">
          <div className="gk-kpi-label">{t('DLP Guard', 'DLP 検出・保護')}</div>
          <div className="gk-kpi-value tabular-nums" style={{ color: dlpColor }}>{formatNumber(dlpTotalCount)}</div>
          <div className="gk-kpi-meta tabular-nums">
            {isJa
              ? `マスク ${formatNumber(dlpRedactedCount)} · 遮断 ${formatNumber(dlpBlockedCount)}`
              : `${formatNumber(dlpRedactedCount)} redacted · ${formatNumber(dlpBlockedCount)} blocked`}
          </div>
        </div>
        <div className="gk-kpi-cell">
          <div className="gk-kpi-label">{t('Loop & Policy Blocks', 'ループ・ポリシー遮断')}</div>
          <div className="gk-kpi-value tabular-nums" style={{ color: policyColor }}>{formatNumber(policyBlockTotal)}</div>
          <div className="gk-kpi-meta tabular-nums">
            {isJa
              ? `ループ ${formatNumber(breakerCount)} · 上限 ${formatNumber(quotaCount)} · 権限 ${formatNumber(rbacAuthCount)}`
              : `Loop ${formatNumber(breakerCount)} · Quota ${formatNumber(quotaCount)} · RBAC ${formatNumber(rbacAuthCount)}`}
          </div>
        </div>
        <div className="gk-kpi-cell">
          <div className="gk-kpi-label">{t('Proxy Latency', 'プロキシ応答遅延')}</div>
          <div className="gk-kpi-value tabular-nums" style={{ color: latencyColor }}>
            {avgLatency.toFixed(1)}
            <span style={{ fontSize: 'var(--text-base)', fontWeight: 400, color: 'var(--fg-muted)', marginLeft: '3px' }}>ms</span>
          </div>
          <div className="gk-kpi-meta tabular-nums">p95 {formatLatency(p95Latency)}</div>
        </div>
      </section>

      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch" aria-label={t('Traffic and model breakdown', 'トラフィック推移とモデル内訳')}>
        <div className="ui-card lg:col-span-8 min-w-0 flex flex-col justify-between" style={{ padding: '14px 18px' }}>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
            <h2 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 600 }}>
              {t('Traffic & Guardrail Timeline', 'トラフィック & ガードレール推移')}
            </h2>
            <div className="flex flex-wrap items-center gap-3 select-none" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)' }}>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" style={{ width: '12px', height: '2px', backgroundColor: theme === 'dark' ? '#528bff' : '#2563eb', display: 'inline-block' }} />
                <span>{t('Allowed', '許可')}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" style={{ width: '8px', height: '8px', borderRadius: '2px', backgroundColor: theme === 'dark' ? '#e09f1f' : '#d97706', display: 'inline-block' }} />
                <span>{t('DLP Redacted', 'DLPマスク')}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" style={{ width: '8px', height: '8px', borderRadius: '2px', backgroundColor: theme === 'dark' ? '#e5484d' : '#dc2626', display: 'inline-block' }} />
                <span>{t('Blocked', '遮断')}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" style={{ width: '12px', height: '0px', borderTop: '1.5px dashed #64748b', display: 'inline-block' }} />
                <span>{t('Tokens', 'トークン')}</span>
              </span>
            </div>
          </div>

          <div className="flex-1 min-h-[220px] relative">
            {timeseries.length === 0 ? (
              <div
                className="w-full h-full min-h-[220px] flex items-center justify-center"
                style={{ color: 'var(--fg-muted)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--bg-inset)' }}
              >
                {t('No timeseries buckets in current window.', '集計期間内の時系列データがありません。')}
              </div>
            ) : (
              <EChart option={chartOption} height="100%" className="absolute inset-0" />
            )}
          </div>
        </div>

        <div className="ui-table-card lg:col-span-4 min-w-0 flex flex-col">
          <div className="flex items-center justify-between gap-2 select-none" style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-default)' }}>
            <h2 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 600 }}>
              {t('Model Usage', 'モデル別利用内訳')}
            </h2>
            <span className="tabular-nums" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}>
              {isJa ? `${modelBreakdown.length} モデル` : `${modelBreakdown.length} models`}
            </span>
          </div>

          {modelBreakdown.length === 0 ? (
            <div className="flex-1 flex items-center justify-center p-6" style={{ color: 'var(--fg-muted)' }}>
              {t('No model usage recorded.', 'モデル利用履歴がありません。')}
            </div>
          ) : (
            <div className="flex-1 overflow-auto" style={{ maxHeight: '236px' }}>
              <table className="ui-table">
                <thead>
                  <tr>
                    <th scope="col">{t('Model', 'モデル')}</th>
                    <th scope="col" className="is-right">{t('Tokens', 'トークン')}</th>
                    <th scope="col" className="is-right">{t('Cost', 'コスト')}</th>
                  </tr>
                </thead>
                <tbody>
                  {modelBreakdown.map((item, idx) => {
                    const sharePct = Math.max(
                      4,
                      Math.min(100, Math.round(((item.tokens || item.requests || 1) / maxModelTokens) * 100))
                    );
                    const itemJpy = item.cost_jpy ?? item.cost_usd * fxRate;
                    return (
                      <tr key={item.model || idx}>
                        <td style={{ maxWidth: '150px' }}>
                          <div className="flex items-baseline justify-between gap-2">
                            <span style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={item.model}>
                              {item.model || 'unknown'}
                            </span>
                            <span className="tabular-nums" style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', flexShrink: 0 }}>
                              {formatNumber(item.requests)}
                            </span>
                          </div>
                          <div className="ui-meter-track" style={{ marginTop: '4px' }} aria-hidden="true">
                            <div
                              className="ui-meter-fill"
                              style={{ width: `${sharePct}%`, backgroundColor: idx === 0 ? 'var(--accent-solid)' : 'var(--neutral-400)' }}
                            />
                          </div>
                        </td>
                        <td className="is-right tabular-nums" style={{ color: 'var(--fg-secondary)', whiteSpace: 'nowrap' }}>
                          {formatCompactTokens(item.tokens)}
                        </td>
                        <td className="is-right tabular-nums" style={{ whiteSpace: 'nowrap' }}>
                          <span style={{ fontWeight: 500 }}>
                            {isJa ? formatJPY(itemJpy) : formatUSD(item.cost_usd)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <section className="ui-table-card" aria-label={t('Recent audit events', '最新の監査イベント')}>
        <div className="flex flex-wrap items-center justify-between gap-3" style={{ padding: '10px 16px', borderBottom: '1px solid var(--border-default)' }}>
          <div className="flex flex-wrap items-center gap-3">
            <h2 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 600 }}>
              {t('Recent Audit Events', '最新の監査イベント')}
            </h2>
            <div className="ui-segmented ui-segmented-sm" role="group" aria-label={t('Quick event filter', 'イベント絞り込み')}>
              {(
                [
                  { id: 'all' as const, en: 'All', ja: 'すべて' },
                  { id: 'flagged' as const, en: 'Flagged', ja: '要注意' },
                  { id: 'blocked' as const, en: 'Blocked', ja: '遮断' },
                ]
              ).map((f) => (
                <button key={f.id} type="button" className="ui-segmented-btn" aria-pressed={quickFilter === f.id} onClick={() => setQuickFilter(f.id)}>
                  {isJa ? f.ja : f.en}
                </button>
              ))}
            </div>
          </div>
          <button type="button" className="ui-btn ui-btn-sm ui-btn-ghost" onClick={() => onNavigate('audit')}>
            {t('View full audit log →', '監査ログ一覧を開く →')}
          </button>
        </div>

        {filteredRecent.length === 0 ? (
          <div style={{ padding: '24px 16px', color: 'var(--fg-muted)' }}>
            {recentEvents.length === 0
              ? t('No recent audit events recorded.', '監査イベントはまだ記録されていません。')
              : t('No events match the selected filter.', '選択された条件に一致するイベントがありません。')}
          </div>
        ) : (
          <div className="w-full overflow-x-auto">
            <table className="ui-table">
              <thead>
                <tr>
                  <th scope="col">{t('Time', '時刻')}</th>
                  <th scope="col">{t('Verdict', '判定')}</th>
                  <th scope="col">{t('Tenant / User', 'テナント / ユーザー')}</th>
                  <th scope="col">{t('Request', 'リクエスト')}</th>
                  <th scope="col">{t('Model', 'モデル')}</th>
                  <th scope="col" className="is-right">{t('Tokens & Cost', 'トークン & コスト')}</th>
                  <th scope="col" className="is-right">{t('Latency', '遅延')}</th>
                </tr>
              </thead>
              <tbody>
                {filteredRecent.map((ev) => {
                  const verdict = getVerdictMeta(ev.action, ev.status_code);
                  const evJpy = ev.cost_jpy ?? ev.cost_usd * fxRate;
                  return (
                    <tr key={ev.id || ev.request_id} className="is-interactive" style={{ position: 'relative', height: '34px' }}>
                      <td style={{ height: '34px', whiteSpace: 'nowrap' }}>
                        <button
                          type="button"
                          onClick={() => handleInspectRow(ev)}
                          className="ui-row-link-btn font-code"
                          style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}
                          aria-label={t(`Inspect request ${ev.request_id || ev.id}`, `リクエスト ${ev.request_id || ev.id} の詳細を表示`)}
                        >
                          {formatTimeShort(ev.timestamp)}
                        </button>
                      </td>
                      <td style={{ height: '34px', whiteSpace: 'nowrap' }}>
                        <span className="tabular-nums" style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: verdict.textColor, fontWeight: verdict.weight }}>
                          <span className={`ui-dot ${verdict.dotClass}`} />
                          <span>{isJa ? verdict.jaLabel : verdict.enLabel}</span>
                        </span>
                      </td>
                      <td style={{ height: '34px', whiteSpace: 'nowrap' }}>
                        <span style={{ fontWeight: 500 }}>{ev.tenant_id || 'default'}</span>
                        <span style={{ color: 'var(--fg-muted)' }}>{' / '}{ev.user_id || 'anonymous'}</span>
                      </td>
                      <td className="font-code" style={{ height: '34px', fontSize: 'var(--text-sm)', maxWidth: '240px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`${ev.method} ${ev.path}`}>
                        <span style={{ color: 'var(--fg-secondary)' }}>{ev.method}</span>{' '}
                        <span>{ev.path}</span>
                      </td>
                      <td style={{ height: '34px', color: 'var(--fg-secondary)', whiteSpace: 'nowrap' }}>{ev.model || '—'}</td>
                      <td className="is-right tabular-nums" style={{ height: '34px', whiteSpace: 'nowrap' }}>
                        <span>{formatCompactTokens(ev.total_tokens)}</span>
                        <span style={{ color: 'var(--fg-muted)', fontSize: 'var(--text-sm)', marginLeft: '6px' }}>
                          {isJa ? formatJPY(evJpy) : formatUSD(ev.cost_usd)}
                        </span>
                      </td>
                      <td className="is-right tabular-nums" style={{ height: '34px', whiteSpace: 'nowrap', color: ev.latency_ms > 2000 ? 'var(--warning-fg)' : 'var(--fg-secondary)' }}>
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
    </div>
  );
};
