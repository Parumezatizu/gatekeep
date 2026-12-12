import React, { useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import { EChart } from '../components/EChart';
import type { ActionStatus, AuditEvent, TabId } from '../types';
import type { ProposalViewProps } from './proposalTypes';
import {
  formatCompactTokens,
  formatJPY,
  formatLatency,
  formatNumber,
  formatTimeShort,
  formatUSD,
} from '../utils/format';

interface NavItemDef {
  id: TabId;
  labelEn: string;
  labelJa: string;
  icon: React.ReactNode;
}

const NAV_ITEMS: NavItemDef[] = [
  {
    id: 'overview',
    labelEn: 'Overview',
    labelJa: '概要',
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.5" />
        <rect x="9" y="2" width="5" height="3.5" rx="1" stroke="currentColor" strokeWidth="1.5" />
        <rect x="9" y="7.5" width="5" height="6.5" rx="1" stroke="currentColor" strokeWidth="1.5" />
        <rect x="2" y="9" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    ),
  },
  {
    id: 'tenants',
    labelEn: 'Tenants & Quotas',
    labelJa: 'テナント・予算上限',
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="6" cy="5.5" r="2.25" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M2.25 13C2.25 10.9289 3.92893 9.25 6 9.25C8.07107 9.25 9.75 10.9289 9.75 13"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <circle cx="11.25" cy="6" r="1.75" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M11.5 9.5C12.8807 9.65 13.95 10.82 13.95 12.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    id: 'policies',
    labelEn: 'Policies & Guardrails',
    labelJa: 'ポリシー・防御設定',
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 1.75L13.25 3.75V7.75C13.25 11.15 10.95 13.45 8 14.35C5.05 13.45 2.75 11.15 2.75 7.75V3.75L8 1.75Z"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        <path
          d="M5.75 8L7.25 9.5L10.25 6.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    id: 'audit',
    labelEn: 'Live Audit & DLP',
    labelJa: 'ライブ監査・DLP',
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="2.5" y="2.25" width="11" height="11.5" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
        <path d="M5 5.5H11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M5 8H11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M5 10.5H8.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    id: 'playground',
    labelEn: 'Playground',
    labelJa: '検証ラボ',
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M6.25 2.25H9.75M7 2.25V5.75L3.4 11.65C2.95 12.38 3.48 13.3 4.33 13.3H11.67C12.52 13.3 13.05 12.38 12.6 11.65L9 5.75V2.25"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M4.6 9.75H11.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    ),
  },
];

interface VerdictDisplay {
  dotClass: string;
  textColor: string;
  weight: 400 | 500;
  textEn: string;
  textJa: string;
}

function getVerdictDisplay(action: ActionStatus | string, statusCode: number): VerdictDisplay {
  const code = statusCode || 200;
  switch (action) {
    case 'allowed':
      return {
        dotClass: 'ui-dot-success',
        textColor: 'var(--fg-primary)',
        weight: 400,
        textEn: `${code} Allowed`,
        textJa: `${code} 許可`,
      };
    case 'dlp_redacted':
      return {
        dotClass: 'ui-dot-warning',
        textColor: 'var(--warning-fg)',
        weight: 500,
        textEn: `${code} DLP Redacted`,
        textJa: `${code} DLP マスク`,
      };
    case 'dlp_blocked':
      return {
        dotClass: 'ui-dot-danger',
        textColor: 'var(--danger-fg)',
        weight: 500,
        textEn: `${code} DLP Blocked`,
        textJa: `${code} DLP 遮断`,
      };
    case 'quota_exceeded':
      return {
        dotClass: 'ui-dot-warning',
        textColor: 'var(--warning-fg)',
        weight: 500,
        textEn: `${code} Quota`,
        textJa: `${code} 予算上限`,
      };
    case 'breaker_tripped':
      return {
        dotClass: 'ui-dot-danger',
        textColor: 'var(--danger-fg)',
        weight: 500,
        textEn: `${code} Loop Blocked`,
        textJa: `${code} ループ遮断`,
      };
    case 'rbac_denied':
      return {
        dotClass: 'ui-dot-danger',
        textColor: 'var(--danger-fg)',
        weight: 500,
        textEn: `${code} RBAC Denied`,
        textJa: `${code} 権限拒否`,
      };
    case 'auth_failed':
      return {
        dotClass: 'ui-dot-danger',
        textColor: 'var(--danger-fg)',
        weight: 500,
        textEn: `${code} Auth Failed`,
        textJa: `${code} 認証失敗`,
      };
    case 'upstream_error':
      return {
        dotClass: 'ui-dot-danger',
        textColor: 'var(--danger-fg)',
        weight: 500,
        textEn: `${code} Upstream Error`,
        textJa: `${code} 上流エラー`,
      };
    default:
      return {
        dotClass: code >= 400 ? 'ui-dot-danger' : 'ui-dot-neutral',
        textColor: code >= 400 ? 'var(--danger-fg)' : 'var(--fg-secondary)',
        weight: code >= 400 ? 500 : 400,
        textEn: `${code} ${String(action || 'Unknown')}`,
        textJa: `${code} ${String(action || '不明')}`,
      };
  }
}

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

const SCOPED_STYLES = `
.pa-root {
  min-height: 100vh;
  width: 100%;
  max-width: 100vw;
  overflow-x: hidden;
  display: flex;
  background-color: var(--bg-canvas);
  color: var(--fg-primary);
  font-family: var(--font-sans);
  font-size: var(--text-dense);
  line-height: var(--leading-dense);
}

.pa-sidebar {
  width: var(--sidebar-w);
  flex-shrink: 0;
  background-color: var(--bg-sidebar);
  border-right: var(--border-width) solid var(--border-default);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.pa-brand-bar {
  height: var(--topbar-h);
  padding: 0 var(--space-4);
  border-bottom: var(--border-width) solid var(--border-default);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.pa-brand-left {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.pa-nav-list {
  display: flex;
  flex-direction: column;
  padding: var(--space-2) 0;
  gap: var(--space-0-5);
}

.pa-nav-btn {
  width: 100%;
  height: var(--control-h-md);
  padding: 0 var(--space-4) 0 14px;
  border: none;
  border-left: 2px solid transparent;
  background-color: transparent;
  color: var(--fg-secondary);
  font-family: var(--font-sans);
  font-size: var(--text-dense);
  font-weight: var(--weight-regular);
  display: flex;
  align-items: center;
  gap: var(--space-2-5);
  cursor: pointer;
  text-align: left;
  white-space: nowrap;
  transition: none;
}

.pa-nav-btn:hover {
  background-color: var(--bg-control-hover);
  color: var(--fg-primary);
}

.pa-nav-btn[aria-current="page"] {
  border-left-color: var(--accent-solid);
  background-color: var(--bg-control-active);
  color: var(--fg-primary);
  font-weight: var(--weight-medium);
}

.pa-sidebar-footer {
  padding: var(--space-3) var(--space-4);
  border-top: var(--border-width) solid var(--border-default);
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
  font-size: var(--text-sm);
  color: var(--fg-muted);
}

.pa-status-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.pa-workspace {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background-color: var(--bg-canvas);
}

.pa-topbar {
  height: var(--topbar-h);
  padding: 0 var(--space-6);
  border-bottom: var(--border-width) solid var(--border-default);
  background-color: var(--bg-surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.pa-page-title {
  margin: 0;
  font-size: var(--text-xl);
  line-height: var(--leading-xl);
  letter-spacing: var(--tracking-xl);
  font-weight: var(--weight-semibold);
  color: var(--fg-primary);
  white-space: nowrap;
}

.pa-topbar-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.pa-lang-switch {
  display: inline-flex;
  align-items: center;
  height: var(--control-h-md);
  padding: 2px;
  border-radius: var(--radius-sm);
  border: var(--border-width) solid var(--border-control);
  background-color: var(--bg-subtle);
  gap: 2px;
}

.pa-lang-btn {
  height: 26px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-xs);
  border: var(--border-width) solid transparent;
  background-color: transparent;
  color: var(--fg-muted);
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  cursor: pointer;
  transition: none;
}

.pa-lang-btn:hover {
  color: var(--fg-primary);
}

.pa-lang-btn[aria-pressed="true"] {
  background-color: var(--bg-surface);
  color: var(--fg-primary);
  border-color: var(--border-default);
}

.pa-main {
  padding: var(--space-5) var(--space-6);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.pa-kpi-strip {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 1px;
  background-color: var(--border-default);
  border: var(--border-width) solid var(--border-default);
  border-radius: var(--radius-sm);
  overflow: hidden;
}

.pa-kpi-cell {
  background-color: var(--bg-surface);
  padding: 14px 18px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.pa-kpi-label {
  font-size: var(--text-sm);
  line-height: var(--leading-sm);
  color: var(--fg-muted);
  font-weight: var(--weight-medium);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pa-kpi-value {
  font-size: var(--text-kpi);
  line-height: var(--leading-kpi);
  letter-spacing: var(--tracking-kpi);
  font-weight: var(--weight-semibold);
  color: var(--fg-primary);
}

.pa-kpi-meta {
  font-size: var(--text-sm);
  line-height: var(--leading-sm);
  color: var(--fg-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pa-mid-grid {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: var(--space-4);
  align-items: stretch;
}

.pa-col-8 {
  grid-column: span 8;
  min-width: 0;
}

.pa-col-4 {
  grid-column: span 4;
  min-width: 0;
}

.pa-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
  margin-bottom: var(--space-3);
}

.pa-section-title {
  margin: 0;
  font-size: var(--text-base);
  line-height: var(--leading-base);
  font-weight: var(--weight-semibold);
  color: var(--fg-primary);
}

.pa-legend {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-3);
  font-size: var(--text-sm);
  color: var(--fg-secondary);
}

.pa-legend-item {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
}

.pa-model-table {
  width: 100%;
  border-collapse: collapse;
}

.pa-model-table th {
  text-align: left;
  padding: 0 0 var(--space-2) 0;
  border-bottom: var(--border-width) solid var(--border-subtle);
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--fg-muted);
}

.pa-model-table th.is-right,
.pa-model-table td.is-right {
  text-align: right;
}

.pa-model-table td {
  padding: var(--space-2-5) 0;
  border-bottom: var(--border-width) solid var(--border-subtle);
  vertical-align: top;
}

.pa-model-table tr:last-child td {
  border-bottom: none;
}

.pa-share-track {
  margin-top: var(--space-1-5);
  width: 100%;
  height: 4px;
  border-radius: var(--radius-xs);
  background-color: var(--neutral-200);
  overflow: hidden;
}

.pa-audit-head {
  padding: var(--space-3) 18px;
  border-bottom: var(--border-width) solid var(--border-default);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.pa-table-scroll {
  width: 100%;
  overflow-x: auto;
}

.pa-audit-table {
  width: 100%;
  border-collapse: collapse;
}

.pa-audit-table th {
  height: 32px;
  padding: 0 14px;
  background-color: var(--bg-inset);
  border-bottom: var(--border-width) solid var(--border-default);
  text-align: left;
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--fg-muted);
  white-space: nowrap;
}

.pa-audit-table th.is-right,
.pa-audit-table td.is-right {
  text-align: right;
}

.pa-audit-table tbody tr {
  height: 36px;
  border-bottom: var(--border-width) solid var(--border-subtle);
  cursor: pointer;
}

.pa-audit-table tbody tr:last-child {
  border-bottom: none;
}

.pa-audit-table tbody tr:hover,
.pa-audit-table tbody tr:focus-within {
  background-color: var(--bg-row-hover);
}

.pa-audit-table td {
  height: 36px;
  padding: 0 14px;
  font-size: var(--text-dense);
  color: var(--fg-primary);
  white-space: nowrap;
  vertical-align: middle;
}

.pa-mobile-status {
  display: none;
}

@media (max-width: 1120px) {
  .pa-kpi-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .pa-kpi-cell:last-child {
    grid-column: span 2;
  }
  .pa-col-8,
  .pa-col-4 {
    grid-column: span 12;
  }
}

@media (max-width: 768px) {
  .pa-root {
    flex-direction: column;
  }
  .pa-sidebar {
    width: 100%;
    border-right: none;
    border-bottom: var(--border-width) solid var(--border-default);
  }
  .pa-brand-bar {
    height: 44px;
    padding: 0 var(--space-4);
  }
  .pa-mobile-status {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-xs);
    color: var(--fg-muted);
  }
  .pa-nav-list {
    flex-direction: row;
    overflow-x: auto;
    padding: 0 var(--space-3);
    gap: var(--space-1);
    scrollbar-width: none;
  }
  .pa-nav-list::-webkit-scrollbar {
    display: none;
  }
  .pa-nav-btn {
    width: auto;
    flex-shrink: 0;
    height: 36px;
    padding: 0 var(--space-2-5);
    border-left: none;
    border-bottom: 2px solid transparent;
  }
  .pa-nav-btn[aria-current="page"] {
    border-left-color: transparent;
    border-bottom-color: var(--accent-solid);
  }
  .pa-sidebar-footer {
    display: none;
  }
  .pa-topbar {
    height: auto;
    min-height: var(--topbar-h);
    padding: var(--space-2) var(--space-4);
    flex-wrap: wrap;
  }
  .pa-main {
    padding: var(--space-4);
  }
}

@media (max-width: 560px) {
  .pa-kpi-strip {
    grid-template-columns: minmax(0, 1fr);
  }
  .pa-kpi-cell:last-child {
    grid-column: span 1;
  }
}
`;

export const ProposalALight: React.FC<ProposalViewProps> = ({
  stats,
  health,
  recentEvents,
  wsConnected,
  usdToJpy,
  lang,
  onSetLang,
  activeTab,
  onNavigate,
  onInspectEvent,
  onRefresh,
  refreshing,
  loading,
  error,
}) => {
  const isJa = lang === 'ja';
  const t = (en: string, ja: string) => (isJa ? ja : en);

  const proxyPort = useMemo(() => {
    const raw = health?.proxy_listen || '0.0.0.0:8110';
    const idx = raw.lastIndexOf(':');
    return idx >= 0 ? raw.slice(idx) : ':8110';
  }, [health?.proxy_listen]);

  const versionLabel = useMemo(() => {
    const raw = health?.version || '1.1';
    return raw.startsWith('v') ? raw : `v${raw}`;
  }, [health?.version]);

  const shortHash = useMemo(() => {
    if (!health?.config_hash) return '—';
    return health.config_hash.slice(0, 8);
  }, [health?.config_hash]);

  const fxRate = usdToJpy || stats?.usd_to_jpy || 152.0;

  const timeseries = stats?.timeseries ?? [];
  const modelBreakdown = useMemo(() => {
    const list = stats?.model_breakdown ? [...stats.model_breakdown] : [];
    return list.sort((a, b) => b.tokens - a.tokens);
  }, [stats?.model_breakdown]);

  const maxModelTokens = useMemo(() => {
    if (modelBreakdown.length === 0) return 1;
    return Math.max(1, ...modelBreakdown.map((m) => m.tokens));
  }, [modelBreakdown]);

  const chartOption = useMemo<EChartsOption>(() => {
    const buckets = timeseries.map((pt) => formatBucketLabel(pt.bucket));
    const allowedData = timeseries.map((pt) =>
      Math.max(0, (pt.requests || 0) - (pt.blocked_requests || 0) - (pt.dlp_redacted || 0))
    );
    const dlpData = timeseries.map((pt) => pt.dlp_redacted || 0);
    const blockedData = timeseries.map((pt) => pt.blocked_requests || 0);
    const tokensData = timeseries.map((pt) => pt.tokens || 0);

    const lblAllowed = isJa ? '許可リクエスト' : 'Allowed';
    const lblDlp = isJa ? 'DLP マスク' : 'DLP Redacted';
    const lblBlocked = isJa ? '遮断' : 'Blocked';
    const lblTokens = isJa ? 'トークン数' : 'Tokens';

    return {
      animation: false,
      grid: {
        top: 14,
        right: 12,
        bottom: 8,
        left: 8,
        containLabel: true,
      },
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#ffffff',
        borderColor: '#e2e6ec',
        borderWidth: 1,
        padding: [8, 10],
        textStyle: {
          color: '#111418',
          fontSize: 12,
          fontFamily:
            '"Inter", "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        },
        extraCssText:
          'box-shadow: 0 4px 12px rgba(15, 23, 42, 0.08); border-radius: 6px;',
      },
      xAxis: {
        type: 'category',
        data: buckets,
        axisLine: {
          show: true,
          lineStyle: { color: '#e2e6ec', width: 1 },
        },
        axisTick: { show: false },
        axisLabel: {
          color: '#6e7683',
          fontSize: 11,
          hideOverlap: true,
          margin: 10,
        },
        splitLine: { show: false },
      },
      yAxis: [
        {
          type: 'value',
          minInterval: 1,
          splitNumber: 4,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: '#6e7683',
            fontSize: 11,
          },
          splitLine: {
            show: true,
            lineStyle: {
              color: '#eef0f3',
              width: 1,
              type: 'solid',
            },
          },
        },
        {
          type: 'value',
          minInterval: 1,
          splitNumber: 4,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: '#6e7683',
            fontSize: 11,
            formatter: (val: number) => formatCompactTokens(val),
          },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: lblAllowed,
          type: 'line',
          yAxisIndex: 0,
          smooth: false,
          symbol: 'circle',
          symbolSize: 4,
          showSymbol: timeseries.length <= 24,
          lineStyle: {
            color: '#2563eb',
            width: 2,
          },
          itemStyle: {
            color: '#2563eb',
          },
          data: allowedData,
        },
        {
          name: lblDlp,
          type: 'bar',
          stack: 'guardrails',
          yAxisIndex: 0,
          barMaxWidth: 14,
          itemStyle: {
            color: '#d97706',
          },
          data: dlpData,
        },
        {
          name: lblBlocked,
          type: 'bar',
          stack: 'guardrails',
          yAxisIndex: 0,
          barMaxWidth: 14,
          itemStyle: {
            color: '#dc2626',
            borderRadius: [2, 2, 0, 0],
          },
          data: blockedData,
        },
        {
          name: lblTokens,
          type: 'line',
          yAxisIndex: 1,
          smooth: false,
          symbol: 'none',
          lineStyle: {
            color: '#64748b',
            width: 1.5,
            type: 'dashed',
          },
          itemStyle: {
            color: '#64748b',
          },
          data: tokensData,
        },
      ],
    };
  }, [timeseries, isJa]);

  const handleInspectRow = (ev: AuditEvent) => {
    onInspectEvent(ev);
    onNavigate('audit');
  };

  const displayedEvents = useMemo(() => recentEvents.slice(0, 14), [recentEvents]);

  const totalRequests = stats?.total_requests ?? 0;
  const allowedRequests = stats?.allowed_requests ?? 0;
  const allowRate =
    totalRequests > 0 ? ((allowedRequests / totalRequests) * 100).toFixed(1) : '100.0';

  const totalCostUsd = stats?.total_cost_usd ?? 0;
  const totalCostJpy = stats?.total_cost_jpy ?? totalCostUsd * fxRate;

  const dlpRedactedCount = stats?.dlp_redacted_count ?? 0;
  const dlpBlockedCount = stats?.dlp_blocked_count ?? 0;
  const dlpTotalCount = dlpRedactedCount + dlpBlockedCount;
  const dlpValueColor =
    dlpBlockedCount > 0
      ? 'var(--danger-fg)'
      : dlpRedactedCount > 0
        ? 'var(--warning-fg)'
        : 'var(--fg-primary)';

  const breakerCount = stats?.breaker_tripped_count ?? 0;
  const quotaCount = stats?.quota_exceeded_count ?? 0;
  const rbacAuthCount = (stats?.rbac_denied_count ?? 0) + (stats?.auth_failed_count ?? 0);
  const policyBlockTotal = breakerCount + quotaCount + rbacAuthCount;
  const policyValueColor = policyBlockTotal > 0 ? 'var(--danger-fg)' : 'var(--fg-primary)';

  const avgLatency = stats?.avg_latency_ms ?? 0;
  const p95Latency = stats?.p95_latency_ms ?? 0;
  const latencyValueColor = p95Latency > 2000 ? 'var(--warning-fg)' : 'var(--fg-primary)';

  // Explicit 4-state derivation: loading -> error -> empty -> content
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

  const proxyHealthy = !error && (health ? health.status === 'ok' : true);

  return (
    <div data-theme="light" className="pa-root">
      <style>{SCOPED_STYLES}</style>

      {/* Left Sidebar (Desktop 232px / Narrow <=768px Top Scrollable Tab Bar) */}
      <aside className="pa-sidebar" aria-label={t('Primary navigation', 'メインナビゲーション')}>
        <div>
          <div className="pa-brand-bar">
            <div className="pa-brand-left">
              <svg
                width="18"
                height="18"
                viewBox="0 0 18 18"
                fill="none"
                aria-hidden="true"
                style={{ color: 'var(--fg-primary)', flexShrink: 0 }}
              >
                <path
                  d="M9 1.75L15 4.15V8.75C15 12.65 12.35 15.25 9 16.25C5.65 15.25 3 12.65 3 8.75V4.15L9 1.75Z"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinejoin="round"
                />
                <path
                  d="M6.5 9H11.5M9 6.5V11.5"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
              <span
                style={{
                  fontSize: 'var(--text-base)',
                  fontWeight: 600,
                  color: 'var(--fg-primary)',
                  letterSpacing: '-0.01em',
                }}
              >
                GateKeep
              </span>
              <span
                className="tabular-nums"
                style={{
                  fontSize: 'var(--text-xs)',
                  color: 'var(--fg-muted)',
                  fontWeight: 400,
                }}
              >
                {versionLabel}
              </span>
            </div>

            <div className="pa-mobile-status">
              <span className={`ui-dot ${proxyHealthy ? 'ui-dot-success' : 'ui-dot-warning'}`} />
              <span className="tabular-nums">{proxyPort}</span>
              <span>·</span>
              <span className={`ui-dot ${wsConnected ? 'ui-dot-success' : 'ui-dot-warning'}`} />
              <span>{wsConnected ? 'WS' : 'WS Off'}</span>
            </div>
          </div>

          <nav className="pa-nav-list" aria-label={t('Sections', '画面セクション')}>
            {NAV_ITEMS.map((item) => {
              const isSelected = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className="pa-nav-btn"
                  aria-current={isSelected ? 'page' : undefined}
                >
                  <span style={{ display: 'inline-flex', flexShrink: 0 }}>{item.icon}</span>
                  <span>{isJa ? item.labelJa : item.labelEn}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Compact Operational Status */}
        <div className="pa-sidebar-footer">
          <div className="pa-status-row">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <span className={`ui-dot ${proxyHealthy ? 'ui-dot-success' : 'ui-dot-warning'}`} />
              <span style={{ color: 'var(--fg-secondary)' }}>{t('Proxy', 'プロキシ')}</span>
            </span>
            <span className="tabular-nums" style={{ color: 'var(--fg-primary)', fontSize: 'var(--text-sm)' }}>
              {proxyPort}
            </span>
          </div>

          <div className="pa-status-row">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <span className={`ui-dot ${wsConnected ? 'ui-dot-success' : 'ui-dot-warning'}`} />
              <span style={{ color: 'var(--fg-secondary)' }}>{t('Audit WS', '監査WS')}</span>
            </span>
            <span style={{ color: wsConnected ? 'var(--fg-primary)' : 'var(--warning-fg)' }}>
              {wsConnected ? t('Connected', '接続中') : t('Reconnecting', '再接続中')}
            </span>
          </div>

          <div className="pa-status-row">
            <span style={{ color: 'var(--fg-secondary)' }}>{t('Config', '設定ハッシュ')}</span>
            <span className="font-code" style={{ color: 'var(--fg-muted)', fontSize: 'var(--text-sm)' }}>
              {shortHash}
            </span>
          </div>

          <div className="pa-status-row">
            <span style={{ color: 'var(--fg-secondary)' }}>USD/JPY</span>
            <span className="tabular-nums" style={{ color: 'var(--fg-muted)' }}>
              ¥{fxRate.toFixed(1)}
            </span>
          </div>
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="pa-workspace">
        {/* Top 48px Context Header */}
        <header className="pa-topbar">
          <h1 className="pa-page-title">{t('Overview', '概要')}</h1>

          <div className="pa-topbar-actions">
            {/* Achromatic EN / JA Segmented Switch */}
            <div className="pa-lang-switch" role="group" aria-label={t('Language', '表示言語')}>
              <button
                type="button"
                className="pa-lang-btn"
                aria-pressed={lang === 'en'}
                onClick={() => onSetLang('en')}
              >
                EN
              </button>
              <button
                type="button"
                className="pa-lang-btn"
                aria-pressed={lang === 'ja'}
                onClick={() => onSetLang('ja')}
              >
                JA
              </button>
            </div>

            {/* Secondary Refresh Button */}
            <button
              type="button"
              className="ui-btn ui-btn-secondary"
              onClick={onRefresh}
              disabled={refreshing}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M13.5 8A5.5 5.5 0 1 1 11.9 4.1L13.75 2.25V6.25H9.75"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span>
                {refreshing
                  ? t('Refreshing…', '更新中…')
                  : t('Refresh', '更新')}
              </span>
            </button>

            {/* Single Primary CTA on the Screen */}
            <button
              type="button"
              className="ui-btn ui-btn-primary"
              onClick={() => onNavigate('playground')}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M5 3.5L12.5 8L5 12.5V3.5Z"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
              </svg>
              <span>{t('Open Playground', '検証ラボを実行')}</span>
            </button>
          </div>
        </header>

        {/* Main Content Area (padding 20px 24px) */}
        <main className="pa-main">
          {/* 1. LOADING STATE */}
          {viewState === 'loading' && (
            <section
              aria-busy="true"
              aria-label={t('Loading telemetry', '計測データを読み込み中')}
              style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}
            >
              <div className="pa-kpi-strip">
                {[0, 1, 2, 3, 4].map((idx) => (
                  <div key={idx} className="pa-kpi-cell">
                    <div
                      style={{
                        width: '72px',
                        height: '12px',
                        borderRadius: 'var(--radius-xs)',
                        backgroundColor: 'var(--bg-subtle)',
                      }}
                    />
                    <div
                      style={{
                        width: '96px',
                        height: '26px',
                        marginTop: '4px',
                        borderRadius: 'var(--radius-xs)',
                        backgroundColor: 'var(--bg-subtle)',
                      }}
                    />
                    <div
                      style={{
                        width: '120px',
                        height: '12px',
                        marginTop: '4px',
                        borderRadius: 'var(--radius-xs)',
                        backgroundColor: 'var(--bg-subtle)',
                      }}
                    />
                  </div>
                ))}
              </div>

              <div className="pa-mid-grid">
                <div className="ui-card pa-col-8" style={{ height: '332px' }}>
                  <div
                    style={{
                      width: '180px',
                      height: '14px',
                      borderRadius: 'var(--radius-xs)',
                      backgroundColor: 'var(--bg-subtle)',
                      marginBottom: '16px',
                    }}
                  />
                  <div
                    style={{
                      width: '100%',
                      height: '264px',
                      borderRadius: 'var(--radius-sm)',
                      backgroundColor: 'var(--bg-inset)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  />
                </div>
                <div className="ui-card pa-col-4" style={{ height: '332px' }}>
                  <div
                    style={{
                      width: '120px',
                      height: '14px',
                      borderRadius: 'var(--radius-xs)',
                      backgroundColor: 'var(--bg-subtle)',
                      marginBottom: '16px',
                    }}
                  />
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '12px',
                    }}
                  >
                    {[0, 1, 2, 3].map((row) => (
                      <div
                        key={row}
                        style={{
                          width: '100%',
                          height: '44px',
                          borderRadius: 'var(--radius-xs)',
                          backgroundColor: 'var(--bg-inset)',
                        }}
                      />
                    ))}
                  </div>
                </div>
              </div>

              <div
                style={{
                  fontSize: 'var(--text-sm)',
                  color: 'var(--fg-muted)',
                }}
              >
                {t('Loading gateway telemetry…', 'ゲートウェイ計測データを読み込み中…')}
              </div>
            </section>
          )}

          {/* 2. ERROR STATE */}
          {viewState === 'error' && (
            <section
              role="alert"
              className="ui-card"
              style={{
                borderColor: 'var(--danger-border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '16px',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 }}>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                  <span className="ui-dot ui-dot-danger" />
                  <span style={{ fontWeight: 600, fontSize: 'var(--text-base)', color: 'var(--fg-primary)' }}>
                    {t('Unable to load gateway telemetry', '計測データの取得に失敗しました')}
                  </span>
                </div>
                <div style={{ color: 'var(--fg-secondary)', fontSize: 'var(--text-dense)' }}>
                  {error}
                </div>
              </div>

              <button
                type="button"
                className="ui-btn ui-btn-secondary"
                onClick={onRefresh}
                disabled={refreshing}
              >
                {t('Retry', '再試行')}
              </button>
            </section>
          )}

          {/* 3. EMPTY STATE */}
          {viewState === 'empty' && (
            <section
              className="ui-card"
              style={{
                padding: '32px 24px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                gap: '8px',
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                <span className="ui-dot ui-dot-neutral" />
                <h2
                  style={{
                    margin: 0,
                    fontSize: 'var(--text-base)',
                    fontWeight: 600,
                    color: 'var(--fg-primary)',
                  }}
                >
                  {t('No proxy traffic recorded yet', 'プロキシ通過トラフィックがまだありません')}
                </h2>
              </div>
              <p
                style={{
                  margin: 0,
                  color: 'var(--fg-secondary)',
                  fontSize: 'var(--text-dense)',
                  maxWidth: '56ch',
                }}
              >
                {t(
                  'Send requests through the reverse proxy or run a verification scenario in Playground to populate live metrics and DLP audit logs.',
                  'リバースプロキシ経由でリクエストを送信するか、右上の「検証ラボを実行」からテストシナリオを実行するとリアルタイム指標と監査ログが表示されます。'
                )}
              </p>
              <div style={{ marginTop: '8px', display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  className="ui-btn ui-btn-secondary"
                  onClick={() => onNavigate('playground')}
                >
                  {t('Run Scenario in Playground', '検証ラボでシナリオを実行')}
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-ghost"
                  onClick={onRefresh}
                >
                  {t('Refresh', '再読み込み')}
                </button>
              </div>
            </section>
          )}

          {/* 4. CONTENT STATE */}
          {viewState === 'content' && stats && (
            <>
              {error && (
                <div
                  role="alert"
                  className="ui-card"
                  style={{
                    padding: '10px 16px',
                    borderColor: 'var(--warning-border)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: 'var(--fg-secondary)' }}>
                    <span className="ui-dot ui-dot-warning" />
                    <span>
                      {t('Refresh warning:', '更新警告:')} {error}
                    </span>
                  </span>
                  <button type="button" className="ui-btn ui-btn-sm ui-btn-secondary" onClick={onRefresh}>
                    {t('Retry', '再試行')}
                  </button>
                </div>
              )}

              {/* Upper KPI Summary Strip (1px outer border, 6px radius, 1px vertical dividers, 14px 18px optical padding) */}
              <section
                className="pa-kpi-strip"
                aria-label={t('Key performance indicators', '主要指標サマリ')}
              >
                {/* 1. Requests */}
                <div className="pa-kpi-cell">
                  <div className="pa-kpi-label">{t('Requests', '総リクエスト')}</div>
                  <div className="pa-kpi-value tabular-nums">
                    {formatNumber(totalRequests)}
                  </div>
                  <div className="pa-kpi-meta tabular-nums">
                    {isJa
                      ? `許可 ${formatNumber(allowedRequests)} 件 (${allowRate}%)`
                      : `${formatNumber(allowedRequests)} allowed (${allowRate}%)`}
                  </div>
                </div>

                {/* 2. Cost & Tokens */}
                <div className="pa-kpi-cell">
                  <div className="pa-kpi-label">{t('Cost & Tokens', '推定コスト & トークン')}</div>
                  <div className="pa-kpi-value tabular-nums">
                    {isJa ? formatJPY(totalCostJpy) : formatUSD(totalCostUsd)}
                  </div>
                  <div className="pa-kpi-meta tabular-nums">
                    {isJa
                      ? `${formatUSD(totalCostUsd)} · ${formatCompactTokens(stats.total_tokens)} tok`
                      : `${formatJPY(totalCostJpy)} · ${formatCompactTokens(stats.total_tokens)} tok`}
                  </div>
                </div>

                {/* 3. DLP Guard */}
                <div className="pa-kpi-cell">
                  <div className="pa-kpi-label">{t('DLP Guard', 'DLP 検出・保護')}</div>
                  <div
                    className="pa-kpi-value tabular-nums"
                    style={{ color: dlpValueColor }}
                  >
                    {formatNumber(dlpTotalCount)}
                  </div>
                  <div className="pa-kpi-meta tabular-nums">
                    {isJa
                      ? `マスク ${formatNumber(dlpRedactedCount)} · 遮断 ${formatNumber(dlpBlockedCount)}`
                      : `${formatNumber(dlpRedactedCount)} redacted · ${formatNumber(dlpBlockedCount)} blocked`}
                  </div>
                </div>

                {/* 4. Loop & Policy Blocks */}
                <div className="pa-kpi-cell">
                  <div className="pa-kpi-label">{t('Loop & Policy Blocks', 'ループ・ポリシー遮断')}</div>
                  <div
                    className="pa-kpi-value tabular-nums"
                    style={{ color: policyValueColor }}
                  >
                    {formatNumber(policyBlockTotal)}
                  </div>
                  <div className="pa-kpi-meta tabular-nums">
                    {isJa
                      ? `ループ ${formatNumber(breakerCount)} · 上限 ${formatNumber(quotaCount)} · 権限 ${formatNumber(rbacAuthCount)}`
                      : `Loop ${formatNumber(breakerCount)} · Quota ${formatNumber(quotaCount)} · RBAC ${formatNumber(rbacAuthCount)}`}
                  </div>
                </div>

                {/* 5. Proxy Latency */}
                <div className="pa-kpi-cell">
                  <div className="pa-kpi-label">{t('Proxy Latency', 'プロキシ応答遅延')}</div>
                  <div
                    className="pa-kpi-value tabular-nums"
                    style={{ color: latencyValueColor }}
                  >
                    {avgLatency.toFixed(1)}
                    <span
                      style={{
                        fontSize: 'var(--text-base)',
                        fontWeight: 400,
                        color: 'var(--fg-muted)',
                        marginLeft: '3px',
                      }}
                    >
                      ms
                    </span>
                  </div>
                  <div className="pa-kpi-meta tabular-nums">
                    p95 {formatLatency(p95Latency)}
                  </div>
                </div>
              </section>

              {/* Middle Hero Section: 12-column split (8 cols Timeline + 4 cols Model Usage) */}
              <section className="pa-mid-grid" aria-label={t('Traffic and model analytics', 'トラフィック推移とモデル内訳')}>
                {/* Left 8 Columns: Main Timeseries Chart */}
                <div className="ui-card pa-col-8">
                  <div className="pa-section-head">
                    <h2 className="pa-section-title">
                      {t('Traffic & Guardrail Timeline', 'トラフィック & ガードレール推移')}
                    </h2>
                    <div className="pa-legend" aria-label={t('Chart series legend', '凡例')}>
                      <span className="pa-legend-item">
                        <span
                          aria-hidden="true"
                          style={{
                            display: 'inline-block',
                            width: '12px',
                            height: '2px',
                            backgroundColor: '#2563eb',
                          }}
                        />
                        <span>{t('Allowed', '許可')}</span>
                      </span>
                      <span className="pa-legend-item">
                        <span
                          aria-hidden="true"
                          style={{
                            display: 'inline-block',
                            width: '8px',
                            height: '8px',
                            borderRadius: '2px',
                            backgroundColor: '#d97706',
                          }}
                        />
                        <span>{t('DLP Redacted', 'DLPマスク')}</span>
                      </span>
                      <span className="pa-legend-item">
                        <span
                          aria-hidden="true"
                          style={{
                            display: 'inline-block',
                            width: '8px',
                            height: '8px',
                            borderRadius: '2px',
                            backgroundColor: '#dc2626',
                          }}
                        />
                        <span>{t('Blocked', '遮断')}</span>
                      </span>
                      <span className="pa-legend-item">
                        <span
                          aria-hidden="true"
                          style={{
                            display: 'inline-block',
                            width: '12px',
                            height: '0px',
                            borderTop: '1.5px dashed #64748b',
                          }}
                        />
                        <span>{t('Tokens', 'トークン')}</span>
                      </span>
                    </div>
                  </div>

                  {timeseries.length === 0 ? (
                    <div
                      style={{
                        height: '272px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--fg-muted)',
                        fontSize: 'var(--text-dense)',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 'var(--radius-sm)',
                        backgroundColor: 'var(--bg-inset)',
                      }}
                    >
                      {t('No timeseries buckets recorded in current window.', '現在の集計期間に時系列データがありません。')}
                    </div>
                  ) : (
                    <EChart option={chartOption} height={272} />
                  )}
                </div>

                {/* Right 4 Columns: Model Usage Breakdown Table (No Donut Chart) */}
                <div className="ui-card pa-col-4">
                  <div className="pa-section-head">
                    <h2 className="pa-section-title">
                      {t('Model Usage', 'モデル別利用内訳')}
                    </h2>
                    <span
                      className="tabular-nums"
                      style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}
                    >
                      {isJa ? `${modelBreakdown.length} モデル` : `${modelBreakdown.length} models`}
                    </span>
                  </div>

                  {modelBreakdown.length === 0 ? (
                    <div
                      style={{
                        padding: '32px 12px',
                        textAlign: 'center',
                        color: 'var(--fg-muted)',
                        fontSize: 'var(--text-dense)',
                      }}
                    >
                      {t('No model usage recorded.', 'モデル利用履歴がありません。')}
                    </div>
                  ) : (
                    <table className="pa-model-table">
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
                            3,
                            Math.min(100, Math.round((item.tokens / maxModelTokens) * 100))
                          );
                          const itemJpy = item.cost_jpy ?? item.cost_usd * fxRate;
                          return (
                            <tr key={item.model || idx}>
                              <td style={{ paddingRight: '10px', maxWidth: '150px' }}>
                                <div
                                  style={{
                                    display: 'flex',
                                    alignItems: 'baseline',
                                    justifyContent: 'space-between',
                                    gap: '6px',
                                  }}
                                >
                                  <span
                                    style={{
                                      fontWeight: 500,
                                      color: 'var(--fg-primary)',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                    }}
                                    title={item.model}
                                  >
                                    {item.model || 'unknown'}
                                  </span>
                                  <span
                                    className="tabular-nums"
                                    style={{
                                      fontSize: 'var(--text-xs)',
                                      color: 'var(--fg-muted)',
                                      flexShrink: 0,
                                    }}
                                  >
                                    {formatNumber(item.requests)} req
                                  </span>
                                </div>
                                <div className="pa-share-track" aria-hidden="true">
                                  <div
                                    style={{
                                      width: `${sharePct}%`,
                                      height: '100%',
                                      backgroundColor:
                                        idx === 0 ? 'var(--accent-solid)' : 'var(--neutral-300)',
                                    }}
                                  />
                                </div>
                              </td>
                              <td
                                className="is-right tabular-nums"
                                style={{
                                  paddingLeft: '8px',
                                  color: 'var(--fg-secondary)',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {formatCompactTokens(item.tokens)}
                              </td>
                              <td
                                className="is-right tabular-nums"
                                style={{ paddingLeft: '10px', whiteSpace: 'nowrap' }}
                              >
                                <div style={{ color: 'var(--fg-primary)', fontWeight: 500 }}>
                                  {formatUSD(item.cost_usd)}
                                </div>
                                <div style={{ color: 'var(--fg-muted)', fontSize: 'var(--text-xs)' }}>
                                  {formatJPY(itemJpy)}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </section>

              {/* Bottom Section: Recent Audit Events (.ui-table-card, zero double border, 36px row height) */}
              <section
                className="ui-table-card"
                aria-label={t('Recent audit events', '最新の監査イベント')}
              >
                <div className="pa-audit-head">
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px' }}>
                    <h2 className="pa-section-title">
                      {t('Recent Audit Events', '最新の監査イベント')}
                    </h2>
                    <span
                      className="tabular-nums"
                      style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}
                    >
                      {isJa
                        ? `最新 ${displayedEvents.length} 件`
                        : `Latest ${displayedEvents.length} events`}
                    </span>
                  </div>

                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-ghost"
                    onClick={() => onNavigate('audit')}
                  >
                    {t('View full audit log →', '監査ログ一覧を開く →')}
                  </button>
                </div>

                {displayedEvents.length === 0 ? (
                  <div
                    style={{
                      padding: '28px 18px',
                      color: 'var(--fg-muted)',
                      fontSize: 'var(--text-dense)',
                    }}
                  >
                    {t('No recent audit events recorded.', '監査イベントはまだ記録されていません。')}
                  </div>
                ) : (
                  <div className="pa-table-scroll">
                    <table className="pa-audit-table">
                      <thead>
                        <tr>
                          <th scope="col">{t('Time', '時刻')}</th>
                          <th scope="col">{t('Verdict', '判定')}</th>
                          <th scope="col">{t('Tenant / User', 'テナント / ユーザー')}</th>
                          <th scope="col">{t('Request', 'リクエスト')}</th>
                          <th scope="col">{t('Model', 'モデル')}</th>
                          <th scope="col" className="is-right">{t('Tokens & Cost', 'トークン & コスト')}</th>
                          <th scope="col" className="is-right">{t('Latency', '遅延')}</th>
                          <th scope="col" className="is-right">{t('Detail', '詳細')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {displayedEvents.map((ev) => {
                          const verdict = getVerdictDisplay(ev.action, ev.status_code);
                          const evJpy = ev.cost_jpy ?? ev.cost_usd * fxRate;
                          return (
                            <tr
                              key={ev.id || ev.request_id}
                              onClick={() => handleInspectRow(ev)}
                            >
                              <td
                                className="font-code"
                                style={{
                                  fontSize: 'var(--text-sm)',
                                  color: 'var(--fg-muted)',
                                }}
                              >
                                {formatTimeShort(ev.timestamp)}
                              </td>
                              <td>
                                <span
                                  className="tabular-nums"
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '8px',
                                    color: verdict.textColor,
                                    fontWeight: verdict.weight,
                                  }}
                                >
                                  <span className={`ui-dot ${verdict.dotClass}`} />
                                  <span>{isJa ? verdict.textJa : verdict.textEn}</span>
                                </span>
                              </td>
                              <td>
                                <span style={{ fontWeight: 500, color: 'var(--fg-primary)' }}>
                                  {ev.tenant_id || 'default'}
                                </span>
                                <span style={{ color: 'var(--fg-muted)' }}>
                                  {' / '}
                                  {ev.user_id || 'anonymous'}
                                </span>
                              </td>
                              <td
                                className="font-code"
                                style={{
                                  fontSize: 'var(--text-sm)',
                                  maxWidth: '240px',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                }}
                                title={`${ev.method} ${ev.path}`}
                              >
                                <span style={{ color: 'var(--fg-secondary)' }}>{ev.method}</span>{' '}
                                <span style={{ color: 'var(--fg-primary)' }}>{ev.path}</span>
                              </td>
                              <td style={{ color: 'var(--fg-secondary)' }}>
                                {ev.model || '—'}
                              </td>
                              <td className="is-right tabular-nums">
                                <span style={{ color: 'var(--fg-primary)' }}>
                                  {formatCompactTokens(ev.total_tokens)}
                                </span>
                                <span
                                  style={{
                                    color: 'var(--fg-muted)',
                                    fontSize: 'var(--text-sm)',
                                    marginLeft: '6px',
                                  }}
                                >
                                  {isJa ? formatJPY(evJpy) : formatUSD(ev.cost_usd)}
                                </span>
                              </td>
                              <td
                                className="is-right tabular-nums"
                                style={{
                                  color:
                                    ev.latency_ms > 2000
                                      ? 'var(--warning-fg)'
                                      : 'var(--fg-secondary)',
                                }}
                              >
                                {formatLatency(ev.latency_ms)}
                              </td>
                              <td className="is-right">
                                <button
                                  type="button"
                                  className="ui-btn ui-btn-sm ui-btn-ghost"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleInspectRow(ev);
                                  }}
                                  aria-label={t(
                                    `Inspect request ${ev.request_id}`,
                                    `リクエスト ${ev.request_id} の詳細を表示`
                                  )}
                                >
                                  {t('Inspect', '詳細')}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
};
