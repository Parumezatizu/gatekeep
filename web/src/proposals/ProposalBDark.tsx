import React, { useMemo, useState } from 'react';
import type { EChartsOption } from 'echarts';
import {
  ChevronRight,
  FlaskConical,
  LayoutDashboard,
  Play,
  RefreshCw,
  ScrollText,
  Shield,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import type { ProposalViewProps } from './proposalTypes';
import type { ActionStatus, AuditEvent, TabId } from '../types';
import { EChart } from '../components/EChart';
import {
  formatCompactTokens,
  formatJPY,
  formatLatency,
  formatNumber,
  formatTimeShort,
  formatUSD,
} from '../utils/format';

type ViewState = 'loading' | 'error' | 'empty' | 'content';
type AuditFilter = 'all' | 'interventions' | 'blocked';

const PURE_NEUTRAL_DARK_VARS: React.CSSProperties = {
  '--neutral-0': 'oklch(0.125 0.002 255)',
  '--neutral-50': 'oklch(0.158 0.002 255)',
  '--neutral-100': 'oklch(0.194 0.002 255)',
  '--neutral-150': 'oklch(0.230 0.003 255)',
  '--neutral-200': 'oklch(0.265 0.003 255)',
  '--neutral-300': 'oklch(0.335 0.004 255)',
  '--neutral-400': 'oklch(0.465 0.004 255)',
  '--neutral-500': 'oklch(0.630 0.004 255)',
  '--neutral-600': 'oklch(0.740 0.003 255)',
  '--neutral-800': 'oklch(0.888 0.002 255)',
  '--neutral-900': 'oklch(0.955 0.002 255)',
  '--bg-inset': 'var(--neutral-0)',
  '--bg-canvas': 'var(--neutral-50)',
  '--bg-sidebar': 'oklch(0.175 0.002 255)',
  '--bg-surface': 'var(--neutral-100)',
  '--bg-subtle': 'var(--neutral-150)',
  '--bg-elevated': 'var(--neutral-200)',
  '--bg-control': 'oklch(0.180 0.002 255)',
  '--bg-control-hover': 'var(--neutral-150)',
  '--bg-control-active': 'var(--neutral-200)',
  '--border-subtle': 'rgba(255, 255, 255, 0.065)',
  '--border-default': 'rgba(255, 255, 255, 0.105)',
  '--border-control': 'rgba(255, 255, 255, 0.165)',
} as React.CSSProperties;

const PROPOSAL_B_CSS = `
.gk-ops-b {
  min-height: 100vh;
  width: 100%;
  max-width: 100%;
  overflow-x: clip;
  display: flex;
  background-color: var(--bg-canvas);
  color: var(--fg-primary);
  font-family: var(--font-sans);
  font-size: var(--text-dense);
  line-height: var(--leading-dense);
  letter-spacing: var(--tracking-dense);
  font-weight: var(--weight-regular);
}

.gk-ops-b-sidebar {
  width: 224px;
  flex-shrink: 0;
  background-color: var(--bg-sidebar);
  border-right: 1px solid var(--border-default);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.gk-ops-b-brand {
  height: 48px;
  padding: 0 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--border-default);
}

.gk-ops-b-brand-main {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.gk-ops-b-brand-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--fg-primary);
  letter-spacing: -0.01em;
}

.gk-ops-b-brand-ver {
  font-size: 11px;
  font-weight: 500;
  color: var(--fg-muted);
}

.gk-ops-b-nav {
  padding: 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.gk-ops-b-nav-btn {
  width: 100%;
  height: 32px;
  padding: 0 10px;
  display: flex;
  align-items: center;
  gap: 8px;
  background-color: transparent;
  border: none;
  border-left: 2px solid transparent;
  border-radius: 0 6px 6px 0;
  color: var(--fg-secondary);
  font-family: var(--font-sans);
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  text-align: left;
  cursor: pointer;
  transition: none;
}

.gk-ops-b-nav-btn:hover {
  background-color: var(--bg-control-hover);
  color: var(--fg-primary);
}

.gk-ops-b-nav-btn[data-active="true"] {
  border-left-color: var(--accent-solid);
  background-color: var(--bg-control-active);
  color: var(--fg-primary);
}

.gk-ops-b-sys {
  padding: 12px 16px 16px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.gk-ops-b-sys-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  line-height: 16px;
}

.gk-ops-b-sys-label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--fg-muted);
  min-width: 0;
}

.gk-ops-b-sys-val {
  color: var(--fg-secondary);
  font-weight: 500;
  white-space: nowrap;
}

.gk-ops-b-main-col {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background-color: var(--bg-canvas);
}

.gk-ops-b-header {
  min-height: 48px;
  padding: 0 24px;
  background-color: var(--bg-canvas);
  border-bottom: 1px solid var(--border-default);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.gk-ops-b-header-left {
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
  flex-wrap: wrap;
}

.gk-ops-b-title {
  margin: 0;
  font-size: 18px;
  line-height: 24px;
  font-weight: 600;
  letter-spacing: -0.015em;
  color: var(--fg-primary);
}

.gk-ops-b-runtime-summary {
  font-size: 12px;
  line-height: 16px;
  color: var(--fg-muted);
  font-weight: 400;
}

.gk-ops-b-header-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.gk-ops-b-seg {
  display: inline-flex;
  align-items: center;
  height: 32px;
  padding: 2px;
  background-color: var(--bg-inset);
  border: 1px solid var(--border-control);
  border-radius: 6px;
  gap: 2px;
}

.gk-ops-b-seg-btn {
  height: 26px;
  padding: 0 9px;
  border: none;
  border-radius: 4px;
  background-color: transparent;
  color: var(--fg-muted);
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  transition: none;
}

.gk-ops-b-seg-btn:hover {
  color: var(--fg-primary);
}

.gk-ops-b-seg-btn[data-active="true"] {
  background-color: var(--bg-control-active);
  color: var(--fg-primary);
}

.gk-ops-b-workspace {
  padding: 20px 24px 60px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.gk-ops-b-kpi-strip {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: 8px;
  box-shadow: none;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
}

.gk-ops-b-kpi-cell {
  padding: 14px 18px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.gk-ops-b-kpi-cell + .gk-ops-b-kpi-cell {
  border-left: 1px solid var(--border-default);
}

.gk-ops-b-kpi-label {
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  color: var(--fg-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.gk-ops-b-kpi-value {
  font-size: 24px;
  line-height: 30px;
  font-weight: 600;
  letter-spacing: -0.022em;
  color: var(--fg-primary);
}

.gk-ops-b-kpi-sub {
  font-size: 12px;
  line-height: 16px;
  color: var(--fg-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.gk-ops-b-main-grid {
  display: grid;
  grid-template-columns: minmax(0, 8fr) minmax(0, 4fr);
  gap: 16px;
  align-items: stretch;
}

.gk-ops-b-panel {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: 8px;
  padding: 16px 20px;
  box-shadow: none;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.gk-ops-b-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.gk-ops-b-panel-title {
  margin: 0;
  font-size: 15px;
  line-height: 20px;
  font-weight: 600;
  letter-spacing: -0.012em;
  color: var(--fg-primary);
}

.gk-ops-b-legend {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--fg-muted);
}

.gk-ops-b-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.gk-ops-b-chart-inset {
  background-color: var(--bg-inset);
  border-radius: 6px;
  padding: 10px 12px 6px 8px;
  margin-top: 12px;
  flex: 1;
  min-height: 284px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.gk-ops-b-model-list {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  flex: 1;
}

.gk-ops-b-model-row {
  padding: 10px 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.gk-ops-b-model-row + .gk-ops-b-model-row {
  border-top: 1px solid var(--border-subtle);
}

.gk-ops-b-model-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.gk-ops-b-model-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--fg-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.gk-ops-b-model-cost {
  font-size: 13px;
  font-weight: 500;
  color: var(--fg-primary);
  text-align: right;
  white-space: nowrap;
}

.gk-ops-b-bar-track {
  width: 100%;
  height: 4px;
  background-color: var(--bg-inset);
  border-radius: 2px;
  overflow: hidden;
}

.gk-ops-b-bar-fill {
  height: 100%;
  background-color: #4c8df6;
  border-radius: 2px;
}

.gk-ops-b-model-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--fg-muted);
}

.gk-ops-b-table-head-bar {
  padding: 12px 18px;
  border-bottom: 1px solid var(--border-default);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.gk-ops-b-table-head-left {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.gk-ops-b-table-head-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.gk-ops-b-table-wrap {
  width: 100%;
  overflow-x: auto;
}

.gk-ops-b-table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
}

.gk-ops-b-table thead th {
  height: 32px;
  padding: 0 14px;
  background-color: var(--bg-inset);
  border-bottom: 1px solid var(--border-default);
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 500;
  color: var(--fg-muted);
  white-space: nowrap;
}

.gk-ops-b-table thead th.is-num,
.gk-ops-b-table tbody td.is-num {
  text-align: right;
}

.gk-ops-b-table tbody tr {
  height: 36px;
  border-bottom: 1px solid var(--border-subtle);
}

.gk-ops-b-table tbody tr:last-child {
  border-bottom: none;
}

.gk-ops-b-table tbody tr:hover {
  background-color: var(--bg-row-hover);
}

.gk-ops-b-table tbody td {
  height: 36px;
  padding: 0 14px;
  font-size: 13px;
  color: var(--fg-secondary);
  white-space: nowrap;
  vertical-align: middle;
}

.gk-ops-b-row-link-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 2px 4px;
  margin: -2px -4px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--fg-primary);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: none;
}

.gk-ops-b-row-link-btn:hover {
  background-color: var(--bg-control-hover);
}

.gk-ops-b-status-inline {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-family: var(--font-sans);
  font-size: 13px;
  font-weight: 500;
}

.gk-ops-b-state-box {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: 8px;
  padding: 24px 28px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.gk-ops-b-state-inline {
  padding: 24px 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  text-align: center;
  color: var(--fg-muted);
  font-size: 13px;
}

.gk-ops-b-skel-bar {
  height: 12px;
  border-radius: 4px;
  background-color: var(--bg-subtle);
}

@media (max-width: 1080px) {
  .gk-ops-b-main-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 768px) {
  .gk-ops-b {
    flex-direction: column;
  }

  .gk-ops-b-sidebar {
    width: 100%;
    border-right: none;
    border-bottom: 1px solid var(--border-default);
  }

  .gk-ops-b-brand {
    height: 44px;
    padding: 0 16px;
    border-bottom: 1px solid var(--border-subtle);
  }

  .gk-ops-b-nav {
    flex-direction: row;
    flex-wrap: wrap;
    padding: 6px 12px;
    gap: 4px;
  }

  .gk-ops-b-nav-btn {
    width: auto;
    height: 28px;
    padding: 0 10px;
    border-left: none;
    border-bottom: 2px solid transparent;
    border-radius: 4px 4px 0 0;
    font-size: 12px;
  }

  .gk-ops-b-nav-btn[data-active="true"] {
    border-left-color: transparent;
    border-bottom-color: var(--accent-solid);
  }

  .gk-ops-b-sys {
    flex-direction: row;
    flex-wrap: wrap;
    gap: 6px 16px;
    padding: 8px 16px;
  }

  .gk-ops-b-header {
    padding: 10px 16px;
    flex-wrap: wrap;
  }

  .gk-ops-b-header-right {
    flex-wrap: wrap;
  }

  .gk-ops-b-workspace {
    padding: 16px 16px 64px;
  }

  .gk-ops-b-kpi-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .gk-ops-b-kpi-cell + .gk-ops-b-kpi-cell {
    border-left: none;
  }

  .gk-ops-b-kpi-cell:nth-child(even) {
    border-left: 1px solid var(--border-default);
  }

  .gk-ops-b-kpi-cell:nth-child(n + 3) {
    border-top: 1px solid var(--border-default);
  }

  .gk-ops-b-kpi-cell:nth-child(5) {
    grid-column: 1 / -1;
    border-left: none;
  }
}
`;

interface StatusDisplay {
  dotClass: string;
  color: string;
  en: string;
  ja: string;
}

function resolveActionDisplay(action: ActionStatus | string): StatusDisplay {
  switch (action) {
    case 'allowed':
      return {
        dotClass: 'ui-dot ui-dot-success',
        color: 'var(--fg-secondary)',
        en: 'Allowed',
        ja: '許可',
      };
    case 'dlp_redacted':
      return {
        dotClass: 'ui-dot ui-dot-warning',
        color: 'var(--warning-fg)',
        en: 'DLP Redacted',
        ja: 'DLPマスク',
      };
    case 'dlp_blocked':
      return {
        dotClass: 'ui-dot ui-dot-danger',
        color: 'var(--danger-fg)',
        en: 'DLP Blocked',
        ja: 'DLP遮断',
      };
    case 'breaker_tripped':
      return {
        dotClass: 'ui-dot ui-dot-danger',
        color: 'var(--danger-fg)',
        en: 'Loop Stopped',
        ja: 'ループ遮断',
      };
    case 'quota_exceeded':
      return {
        dotClass: 'ui-dot ui-dot-warning',
        color: 'var(--warning-fg)',
        en: 'Quota Stop',
        ja: '予算超過',
      };
    case 'rbac_denied':
      return {
        dotClass: 'ui-dot ui-dot-danger',
        color: 'var(--danger-fg)',
        en: 'RBAC Denied',
        ja: '権限拒否',
      };
    case 'auth_failed':
      return {
        dotClass: 'ui-dot ui-dot-danger',
        color: 'var(--danger-fg)',
        en: 'Auth Failed',
        ja: '認証失敗',
      };
    default:
      return {
        dotClass: 'ui-dot ui-dot-danger',
        color: 'var(--danger-fg)',
        en: 'Upstream Error',
        ja: '上流エラー',
      };
  }
}

function extractPortSuffix(listenAddr: string | undefined): string {
  const addr = listenAddr || '0.0.0.0:8110';
  const idx = addr.lastIndexOf(':');
  return idx >= 0 ? addr.slice(idx) : ':8110';
}

export const ProposalBDark: React.FC<ProposalViewProps> = ({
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
  const [auditFilter, setAuditFilter] = useState<AuditFilter>('all');
  const isJa = lang === 'ja';
  const t = (en: string, ja: string) => (isJa ? ja : en);

  const navItems: Array<{
    id: TabId;
    en: string;
    ja: string;
    icon: React.ReactNode;
  }> = [
    {
      id: 'overview',
      en: 'Overview',
      ja: '概要',
      icon: <LayoutDashboard size={15} strokeWidth={1.6} />,
    },
    {
      id: 'tenants',
      en: 'Tenants & Quotas',
      ja: 'テナント・予算',
      icon: <Users size={15} strokeWidth={1.6} />,
    },
    {
      id: 'policies',
      en: 'Policies & Guardrails',
      ja: 'ポリシー・防衛ルール',
      icon: <SlidersHorizontal size={15} strokeWidth={1.6} />,
    },
    {
      id: 'audit',
      en: 'Live Audit',
      ja: 'リアルタイム監査',
      icon: <ScrollText size={15} strokeWidth={1.6} />,
    },
    {
      id: 'playground',
      en: 'Playground',
      ja: '検証プレイグラウンド',
      icon: <FlaskConical size={15} strokeWidth={1.6} />,
    },
  ];

  // Explicit 4-state resolution for workspace and data sub-regions
  const workspaceState: ViewState = useMemo(() => {
    if (loading && !stats) return 'loading';
    if (error && !stats) return 'error';
    if (!stats) return 'empty';
    return 'content';
  }, [loading, error, stats]);

  const chartState: ViewState = useMemo(() => {
    if (loading && !stats) return 'loading';
    if (error && !stats) return 'error';
    if (!stats || !stats.timeseries || stats.timeseries.length === 0) return 'empty';
    return 'content';
  }, [loading, error, stats]);

  const modelsSorted = useMemo(() => {
    const list = stats?.model_breakdown ?? [];
    return [...list].sort((a, b) => b.tokens - a.tokens || b.requests - a.requests);
  }, [stats]);

  const modelState: ViewState = useMemo(() => {
    if (loading && !stats) return 'loading';
    if (error && !stats) return 'error';
    if (modelsSorted.length === 0) return 'empty';
    return 'content';
  }, [loading, error, stats, modelsSorted.length]);

  const filteredEvents = useMemo(() => {
    const base = recentEvents ?? [];
    if (auditFilter === 'interventions') {
      return base.filter((ev) => ev.action !== 'allowed');
    }
    if (auditFilter === 'blocked') {
      return base.filter(
        (ev) => ev.action !== 'allowed' && ev.action !== 'dlp_redacted'
      );
    }
    return base;
  }, [recentEvents, auditFilter]);

  const auditState: ViewState = useMemo(() => {
    if (loading && !stats && recentEvents.length === 0) return 'loading';
    if (error && !stats && recentEvents.length === 0) return 'error';
    if (filteredEvents.length === 0) return 'empty';
    return 'content';
  }, [loading, error, stats, recentEvents.length, filteredEvents.length]);

  // Derived metrics
  const totalRequests = stats?.total_requests ?? 0;
  const allowedRequests = stats?.allowed_requests ?? 0;
  const allowRate =
    totalRequests > 0 ? ((allowedRequests / totalRequests) * 100).toFixed(1) : '100.0';
  const totalTokens = stats?.total_tokens ?? 0;
  const totalCostUsd = stats?.total_cost_usd ?? 0;
  const effectiveFx = usdToJpy || stats?.usd_to_jpy || 152.0;
  const totalCostJpy = stats?.total_cost_jpy ?? totalCostUsd * effectiveFx;

  const dlpRedactedCount = stats?.dlp_redacted_count ?? 0;
  const dlpBlockedCount = stats?.dlp_blocked_count ?? 0;
  const dlpInterventions = dlpRedactedCount + dlpBlockedCount;

  const breakerTrippedCount = stats?.breaker_tripped_count ?? 0;
  const quotaExceededCount = stats?.quota_exceeded_count ?? 0;
  const rbacDeniedCount = stats?.rbac_denied_count ?? 0;
  const authFailedCount = stats?.auth_failed_count ?? 0;
  const loopAndQuotaStops =
    breakerTrippedCount + quotaExceededCount + rbacDeniedCount + authFailedCount;

  const avgLatencyMs = stats?.avg_latency_ms ?? 0;
  const p95LatencyMs = stats?.p95_latency_ms ?? 0;

  const dlpValueColor =
    dlpBlockedCount > 0
      ? 'var(--danger-fg)'
      : dlpRedactedCount > 0
        ? 'var(--warning-fg)'
        : 'var(--fg-primary)';

  const stopsValueColor =
    breakerTrippedCount > 0 || rbacDeniedCount > 0 || authFailedCount > 0
      ? 'var(--danger-fg)'
      : quotaExceededCount > 0
        ? 'var(--warning-fg)'
        : 'var(--fg-primary)';

  const latencyValueColor =
    p95LatencyMs > 2500 ? 'var(--warning-fg)' : 'var(--fg-primary)';

  const dlpModeText = health?.dlp_mode || 'redact';
  const breakerText =
    health?.breaker_enabled === false
      ? t('off', '無効')
      : t('armed', 'armed');
  const proxyPort = extractPortSuffix(health?.proxy_listen);
  const configHashShort = health?.config_hash
    ? `#${health.config_hash.slice(0, 8)}`
    : '#--------';
  const versionLabel = health?.version ? `v${health.version}` : 'v1.1';

  const chartOption = useMemo<EChartsOption>(() => {
    const points = stats?.timeseries ?? [];
    const buckets = points.map((p) => p.bucket);
    const allowedSeries = points.map((p) =>
      Math.max(0, (p.requests ?? 0) - (p.blocked_requests ?? 0))
    );
    const dlpSeries = points.map((p) => p.dlp_redacted ?? 0);
    const blockedSeries = points.map((p) => p.blocked_requests ?? 0);
    const tokenSeries = points.map((p) => p.tokens ?? 0);

    return {
      backgroundColor: 'transparent',
      animation: false,
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#1f2125',
        borderColor: 'rgba(255, 255, 255, 0.14)',
        borderWidth: 1,
        textStyle: {
          color: '#f2f4f7',
          fontSize: 12,
          fontFamily: 'Inter, Geist, -apple-system, BlinkMacSystemFont, sans-serif',
        },
      },
      grid: {
        top: 18,
        left: 42,
        right: 48,
        bottom: 24,
      },
      xAxis: {
        type: 'category',
        data: buckets,
        axisLine: {
          lineStyle: { color: 'rgba(255, 255, 255, 0.105)', width: 1 },
        },
        axisTick: { show: false },
        axisLabel: {
          color: '#828b99',
          fontSize: 11,
          fontFamily: 'Inter, Geist, -apple-system, BlinkMacSystemFont, sans-serif',
        },
      },
      yAxis: [
        {
          type: 'value',
          minInterval: 1,
          splitLine: {
            lineStyle: { color: 'rgba(255, 255, 255, 0.06)', width: 1 },
          },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: '#828b99',
            fontSize: 11,
            fontFamily: 'Inter, Geist, -apple-system, BlinkMacSystemFont, sans-serif',
          },
        },
        {
          type: 'value',
          minInterval: 1,
          splitLine: { show: false },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: '#828b99',
            fontSize: 11,
            fontFamily: 'Inter, Geist, -apple-system, BlinkMacSystemFont, sans-serif',
            formatter: (val: number) => formatCompactTokens(val),
          },
        },
      ],
      series: [
        {
          name: isJa ? '許可通過' : 'Allowed',
          type: 'line',
          data: allowedSeries,
          showSymbol: false,
          symbol: 'circle',
          symbolSize: 5,
          lineStyle: {
            color: '#4c8df6',
            width: 2,
          },
          itemStyle: {
            color: '#4c8df6',
          },
        },
        {
          name: isJa ? 'DLPマスク' : 'DLP Redacted',
          type: 'bar',
          stack: 'guardrails',
          barMaxWidth: 11,
          data: dlpSeries,
          itemStyle: {
            color: '#e5a00d',
            borderRadius: [2, 2, 0, 0],
          },
        },
        {
          name: isJa ? '遮断' : 'Blocked',
          type: 'bar',
          stack: 'guardrails',
          barMaxWidth: 11,
          data: blockedSeries,
          itemStyle: {
            color: '#e5484d',
            borderRadius: [2, 2, 0, 0],
          },
        },
        {
          name: isJa ? 'トークン数' : 'Tokens',
          type: 'line',
          yAxisIndex: 1,
          data: tokenSeries,
          showSymbol: false,
          symbol: 'none',
          lineStyle: {
            color: '#7d8590',
            width: 1.5,
            type: 'dashed',
          },
          itemStyle: {
            color: '#7d8590',
          },
        },
      ],
    };
  }, [stats, isJa]);

  const maxModelTokens = useMemo(() => {
    const sum = modelsSorted.reduce((acc, m) => acc + (m.tokens || 0), 0);
    return sum > 0 ? sum : 1;
  }, [modelsSorted]);

  const handleInspectRow = (ev: AuditEvent) => {
    onInspectEvent(ev);
    onNavigate('audit');
  };

  return (
    <div
      className="gk-ops-b"
      data-theme="dark"
      style={PURE_NEUTRAL_DARK_VARS}
    >
      <style>{PROPOSAL_B_CSS}</style>

      {/* Left Sidebar (224px, --bg-sidebar, right 1px hairline) */}
      <aside
        className="gk-ops-b-sidebar"
        aria-label={t('Primary navigation', 'メインナビゲーション')}
      >
        <div>
          <div className="gk-ops-b-brand">
            <span className="gk-ops-b-brand-main">
              <Shield size={16} strokeWidth={1.75} style={{ color: 'var(--fg-primary)' }} />
              <span className="gk-ops-b-brand-title">GateKeep</span>
            </span>
            <span className="gk-ops-b-brand-ver tabular-nums">{versionLabel}</span>
          </div>

          <nav className="gk-ops-b-nav" aria-label={t('Console sections', 'コンソール画面切替')}>
            {navItems.map((item) => {
              const selected = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-active={selected ? 'true' : 'false'}
                  aria-current={selected ? 'page' : undefined}
                  onClick={() => onNavigate(item.id)}
                  className="gk-ops-b-nav-btn"
                >
                  {item.icon}
                  <span>{isJa ? item.ja : item.en}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Quiet Inline System Status (No enclosing card box) */}
        <div className="gk-ops-b-sys" aria-label={t('System status', 'システム稼働状態')}>
          <div className="gk-ops-b-sys-row">
            <span className="gk-ops-b-sys-label">
              <span
                className={`ui-dot ${
                  health ? 'ui-dot-success' : 'ui-dot-neutral'
                }`}
              />
              <span>Proxy</span>
            </span>
            <span className="gk-ops-b-sys-val font-code">{proxyPort}</span>
          </div>

          <div className="gk-ops-b-sys-row">
            <span className="gk-ops-b-sys-label">
              <span
                className={`ui-dot ${
                  wsConnected ? 'ui-dot-success' : 'ui-dot-warning'
                }`}
              />
              <span>WS Stream</span>
            </span>
            <span className="gk-ops-b-sys-val">
              {wsConnected ? t('Live', '接続中') : t('Polling', '待機')}
            </span>
          </div>

          <div className="gk-ops-b-sys-row">
            <span className="gk-ops-b-sys-label">
              <span>Config</span>
            </span>
            <span className="gk-ops-b-sys-val font-code">{configHashShort}</span>
          </div>

          <div className="gk-ops-b-sys-row">
            <span className="gk-ops-b-sys-label">
              <span>USD/JPY</span>
            </span>
            <span className="gk-ops-b-sys-val tabular-nums">
              ¥{effectiveFx.toFixed(2)}
            </span>
          </div>
        </div>
      </aside>

      {/* Main Column */}
      <div className="gk-ops-b-main-col">
        {/* Top 48px Header (--bg-canvas + bottom 1px hairline) */}
        <header className="gk-ops-b-header">
          <div className="gk-ops-b-header-left">
            <h1 className="gk-ops-b-title">{t('Overview', '概要')}</h1>
            <span className="gk-ops-b-runtime-summary">
              {`DLP: ${dlpModeText} · Breaker: ${breakerText}`}
            </span>
          </div>

          <div className="gk-ops-b-header-right">
            <div
              className="gk-ops-b-seg"
              role="group"
              aria-label={t('Language switch', '表示言語切替')}
            >
              <button
                type="button"
                className="gk-ops-b-seg-btn"
                data-active={lang === 'en' ? 'true' : 'false'}
                aria-pressed={lang === 'en'}
                onClick={() => onSetLang('en')}
              >
                EN
              </button>
              <button
                type="button"
                className="gk-ops-b-seg-btn"
                data-active={lang === 'ja' ? 'true' : 'false'}
                aria-pressed={lang === 'ja'}
                onClick={() => onSetLang('ja')}
              >
                JA
              </button>
            </div>

            <button
              type="button"
              className="ui-btn ui-btn-secondary"
              onClick={onRefresh}
              disabled={refreshing}
            >
              <RefreshCw size={14} strokeWidth={1.75} />
              <span>
                {refreshing ? t('Refreshing', '更新中') : t('Refresh', '更新')}
              </span>
            </button>

            {/* Sole Accent-Filled Primary CTA on Screen */}
            <button
              type="button"
              className="ui-btn ui-btn-primary"
              onClick={() => onNavigate('playground')}
            >
              <Play size={13} strokeWidth={2} />
              <span>{t('Run Verification', '検証を実行')}</span>
            </button>
          </div>
        </header>

        {/* Main Workspace */}
        <main className="gk-ops-b-workspace">
          {/* Non-blocking Error Banner when stale data exists alongside a refresh failure */}
          {error && workspaceState === 'content' && (
            <div
              className="gk-ops-b-state-box"
              role="alert"
              style={{
                padding: '12px 16px',
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="ui-dot ui-dot-danger" />
                <span style={{ color: 'var(--danger-fg)', fontWeight: 500 }}>
                  {t('Telemetry sync failed:', 'テレメトリ同期エラー:')}
                </span>
                <span style={{ color: 'var(--fg-secondary)' }}>{error}</span>
              </div>
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-secondary"
                onClick={onRefresh}
              >
                {t('Retry', '再試行')}
              </button>
            </div>
          )}

          {workspaceState === 'loading' && (
            <section
              className="gk-ops-b-state-box"
              aria-busy="true"
              aria-live="polite"
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="ui-dot ui-dot-neutral" />
                <span style={{ fontWeight: 500, color: 'var(--fg-primary)' }}>
                  {t(
                    'Loading gateway telemetry…',
                    'ゲートウェイ計測データを読み込み中…'
                  )}
                </span>
              </div>
              <div className="gk-ops-b-skel-bar" style={{ width: '42%' }} />
              <div className="gk-ops-b-skel-bar" style={{ width: '68%' }} />
              <div className="gk-ops-b-skel-bar" style={{ width: '54%' }} />
            </section>
          )}

          {workspaceState === 'error' && (
            <section className="gk-ops-b-state-box" role="alert">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="ui-dot ui-dot-danger" />
                <span style={{ fontWeight: 600, color: 'var(--danger-fg)' }}>
                  {t(
                    'Unable to load gateway telemetry',
                    'ゲートウェイ計測データの取得に失敗しました'
                  )}
                </span>
              </div>
              <p style={{ margin: 0, color: 'var(--fg-secondary)' }}>{error}</p>
              <div>
                <button
                  type="button"
                  className="ui-btn ui-btn-secondary"
                  onClick={onRefresh}
                >
                  {t('Retry connection', '接続を再試行')}
                </button>
              </div>
            </section>
          )}

          {workspaceState === 'empty' && (
            <section className="gk-ops-b-state-box">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="ui-dot ui-dot-neutral" />
                <span style={{ fontWeight: 600, color: 'var(--fg-primary)' }}>
                  {t(
                    'No gateway telemetry available',
                    '表示可能な計測データがありません'
                  )}
                </span>
              </div>
              <p style={{ margin: 0, color: 'var(--fg-muted)' }}>
                {t(
                  'Send verification traffic from Playground to populate metrics and audit records.',
                  '検証プレイグラウンドからテストリクエストを送信すると、メトリクスと監査ログが記録されます。'
                )}
              </p>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="ui-btn ui-btn-secondary"
                  onClick={() => onNavigate('playground')}
                >
                  {t('Open Playground', 'プレイグラウンドを開く')}
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-ghost"
                  onClick={onRefresh}
                >
                  {t('Refresh', '更新')}
                </button>
              </div>
            </section>
          )}

          {workspaceState === 'content' && (
            <>
              {/* 1. KPI Metrics Strip (Single outer border + 1px internal vertical dividers) */}
              <section
                className="gk-ops-b-kpi-strip"
                aria-label={t('Key operational metrics', '主要運用メトリクス')}
              >
                <div className="gk-ops-b-kpi-cell">
                  <span className="gk-ops-b-kpi-label">
                    {t('Total Requests', '総リクエスト数')}
                  </span>
                  <span className="gk-ops-b-kpi-value tabular-nums">
                    {formatNumber(totalRequests)}
                  </span>
                  <span className="gk-ops-b-kpi-sub tabular-nums">
                    {t(
                      `${allowRate}% allowed · ${formatNumber(allowedRequests)} pass`,
                      `許可率 ${allowRate}% · ${formatNumber(allowedRequests)} 件通過`
                    )}
                  </span>
                </div>

                <div className="gk-ops-b-kpi-cell">
                  <span className="gk-ops-b-kpi-label">
                    {t('Cost & Tokens', '累計コスト・トークン')}
                  </span>
                  <span className="gk-ops-b-kpi-value tabular-nums">
                    {isJa ? formatJPY(totalCostJpy) : formatUSD(totalCostUsd)}
                  </span>
                  <span className="gk-ops-b-kpi-sub tabular-nums">
                    {isJa
                      ? `${formatUSD(totalCostUsd)} · ${formatCompactTokens(totalTokens)} tok`
                      : `${formatJPY(totalCostJpy)} · ${formatCompactTokens(totalTokens)} tok`}
                  </span>
                </div>

                <div className="gk-ops-b-kpi-cell">
                  <span className="gk-ops-b-kpi-label">
                    {t('DLP Interventions', 'DLP 介入件数')}
                  </span>
                  <span
                    className="gk-ops-b-kpi-value tabular-nums"
                    style={{ color: dlpValueColor }}
                  >
                    {formatNumber(dlpInterventions)}
                  </span>
                  <span className="gk-ops-b-kpi-sub tabular-nums">
                    {t(
                      `${formatNumber(dlpRedactedCount)} mask · ${formatNumber(dlpBlockedCount)} block`,
                      `マスク ${formatNumber(dlpRedactedCount)} · 遮断 ${formatNumber(dlpBlockedCount)}`
                    )}
                  </span>
                </div>

                <div className="gk-ops-b-kpi-cell">
                  <span className="gk-ops-b-kpi-label">
                    {t('Loop & Quota Stops', 'ループ・予算遮断')}
                  </span>
                  <span
                    className="gk-ops-b-kpi-value tabular-nums"
                    style={{ color: stopsValueColor }}
                  >
                    {formatNumber(loopAndQuotaStops)}
                  </span>
                  <span className="gk-ops-b-kpi-sub tabular-nums">
                    {t(
                      `${formatNumber(breakerTrippedCount)} loop · ${formatNumber(quotaExceededCount)} quota`,
                      `ループ ${formatNumber(breakerTrippedCount)} · 予算 ${formatNumber(quotaExceededCount)}`
                    )}
                  </span>
                </div>

                <div className="gk-ops-b-kpi-cell">
                  <span className="gk-ops-b-kpi-label">
                    {t('Latency Avg & P95', '応答遅延 Avg / P95')}
                  </span>
                  <span
                    className="gk-ops-b-kpi-value tabular-nums"
                    style={{ color: latencyValueColor }}
                  >
                    {formatLatency(avgLatencyMs)}
                  </span>
                  <span className="gk-ops-b-kpi-sub tabular-nums">
                    {`P95 ${formatLatency(p95LatencyMs)}`}
                  </span>
                </div>
              </section>

              {/* 2. Primary 2-Pane Split (Left 8-col Timeseries + Right 4-col Model Share) */}
              <section
                className="gk-ops-b-main-grid"
                aria-label={t(
                  'Traffic telemetry and model breakdown',
                  '時系列推移とモデル別内訳'
                )}
              >
                {/* Left 8-col Main Timeseries Chart */}
                <div className="gk-ops-b-panel">
                  <div className="gk-ops-b-panel-head">
                    <h2 className="gk-ops-b-panel-title">
                      {t('Traffic & Guardrail Timeline', 'トラフィック・防衛介入推移')}
                    </h2>
                    <div className="gk-ops-b-legend">
                      <span className="gk-ops-b-legend-item">
                        <span
                          style={{
                            display: 'inline-block',
                            width: 10,
                            height: 2,
                            backgroundColor: '#4c8df6',
                          }}
                        />
                        <span>{t('Allowed', '許可通過')}</span>
                      </span>
                      <span className="gk-ops-b-legend-item">
                        <span
                          style={{
                            display: 'inline-block',
                            width: 6,
                            height: 6,
                            borderRadius: 2,
                            backgroundColor: '#e5a00d',
                          }}
                        />
                        <span>{t('DLP Redacted', 'DLPマスク')}</span>
                      </span>
                      <span className="gk-ops-b-legend-item">
                        <span
                          style={{
                            display: 'inline-block',
                            width: 6,
                            height: 6,
                            borderRadius: 2,
                            backgroundColor: '#e5484d',
                          }}
                        />
                        <span>{t('Blocked', '遮断')}</span>
                      </span>
                      <span className="gk-ops-b-legend-item">
                        <span
                          style={{
                            display: 'inline-block',
                            width: 10,
                            height: 0,
                            borderTop: '2px dashed #7d8590',
                          }}
                        />
                        <span>{t('Tokens', 'トークン数')}</span>
                      </span>
                    </div>
                  </div>

                  {/* Recessed --bg-inset Plot Region (luminance step only, zero double border) */}
                  <div className="gk-ops-b-chart-inset">
                    {chartState === 'loading' && (
                      <div className="gk-ops-b-state-inline">
                        <span>{t('Loading timeline…', '時系列データを読み込み中…')}</span>
                      </div>
                    )}
                    {chartState === 'error' && (
                      <div className="gk-ops-b-state-inline">
                        <span style={{ color: 'var(--danger-fg)' }}>
                          {t('Timeline unavailable', '時系列データの取得に失敗')}
                        </span>
                      </div>
                    )}
                    {chartState === 'empty' && (
                      <div className="gk-ops-b-state-inline">
                        <span>
                          {t(
                            'No time-bucketed traffic recorded yet.',
                            '集計期間内のトラフィック記録はまだありません。'
                          )}
                        </span>
                      </div>
                    )}
                    {chartState === 'content' && (
                      <EChart option={chartOption} height={268} />
                    )}
                  </div>
                </div>

                {/* Right 4-col Model Token & Cost Breakdown */}
                <div className="gk-ops-b-panel">
                  <div className="gk-ops-b-panel-head">
                    <h2 className="gk-ops-b-panel-title">
                      {t('Model Token & Cost Share', 'モデル別トークン・コスト比率')}
                    </h2>
                    <span
                      className="tabular-nums"
                      style={{ fontSize: 12, color: 'var(--fg-muted)' }}
                    >
                      {t(
                        `${modelsSorted.length} models`,
                        `${modelsSorted.length} モデル`
                      )}
                    </span>
                  </div>

                  {modelState === 'loading' && (
                    <div className="gk-ops-b-state-inline" style={{ flex: 1 }}>
                      <span>{t('Loading models…', 'モデル内訳を読み込み中…')}</span>
                    </div>
                  )}

                  {modelState === 'error' && (
                    <div className="gk-ops-b-state-inline" style={{ flex: 1 }}>
                      <span style={{ color: 'var(--danger-fg)' }}>
                        {t('Model usage unavailable', 'モデル内訳の取得に失敗')}
                      </span>
                    </div>
                  )}

                  {modelState === 'empty' && (
                    <div className="gk-ops-b-state-inline" style={{ flex: 1 }}>
                      <span>
                        {t(
                          'No model token usage recorded yet.',
                          'モデル別のトークン消費記録はまだありません。'
                        )}
                      </span>
                    </div>
                  )}

                  {modelState === 'content' && (
                    <div className="gk-ops-b-model-list">
                      {modelsSorted.map((m) => {
                        const shareRatio = Math.min(
                          100,
                          Math.max(0, ((m.tokens || 0) / maxModelTokens) * 100)
                        );
                        const modelJpy =
                          m.cost_jpy ?? (m.cost_usd || 0) * effectiveFx;
                        return (
                          <div key={m.model} className="gk-ops-b-model-row">
                            <div className="gk-ops-b-model-top">
                              <span className="gk-ops-b-model-name" title={m.model}>
                                {m.model}
                              </span>
                              <span className="gk-ops-b-model-cost tabular-nums">
                                {isJa
                                  ? `${formatJPY(modelJpy)} · ${formatUSD(m.cost_usd)}`
                                  : `${formatUSD(m.cost_usd)} · ${formatJPY(modelJpy)}`}
                              </span>
                            </div>

                            <div className="gk-ops-b-bar-track">
                              <div
                                className="gk-ops-b-bar-fill"
                                style={{
                                  width: `${shareRatio > 0 ? Math.max(shareRatio, 2) : 0}%`,
                                }}
                              />
                            </div>

                            <div className="gk-ops-b-model-meta tabular-nums">
                              <span>
                                {t(
                                  `${formatNumber(m.requests)} reqs`,
                                  `${formatNumber(m.requests)} リクエスト`
                                )}
                              </span>
                              <span>
                                {`${formatCompactTokens(m.tokens)} tok (${shareRatio.toFixed(1)}%)`}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>

              {/* 3. Live Security Audit Stream Table (.ui-table-card) */}
              <section
                className="ui-table-card"
                aria-label={t(
                  'Live Security Audit Stream',
                  'ライブセキュリティ監査ストリーム'
                )}
              >
                <div className="gk-ops-b-table-head-bar">
                  <div className="gk-ops-b-table-head-left">
                    <h2 className="gk-ops-b-panel-title">
                      {t('Live Security Audit Stream', 'ライブセキュリティ監査ストリーム')}
                    </h2>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12,
                        color: 'var(--fg-muted)',
                      }}
                    >
                      <span
                        className={`ui-dot ${
                          wsConnected ? 'ui-dot-success' : 'ui-dot-neutral'
                        }`}
                      />
                      <span className="tabular-nums">
                        {wsConnected
                          ? t(
                              `Live · ${filteredEvents.length} events`,
                              `リアルタイム · ${filteredEvents.length} 件`
                            )
                          : t(
                              `Snapshot · ${filteredEvents.length} events`,
                              `スナップショット · ${filteredEvents.length} 件`
                            )}
                      </span>
                    </span>
                  </div>

                  <div className="gk-ops-b-table-head-right">
                    <div
                      className="gk-ops-b-seg"
                      role="group"
                      aria-label={t('Filter audit rows', '監査ログ絞り込み')}
                    >
                      {(
                        [
                          { id: 'all' as const, en: 'All', ja: 'すべて' },
                          {
                            id: 'interventions' as const,
                            en: 'Interventions',
                            ja: '介入のみ',
                          },
                          { id: 'blocked' as const, en: 'Blocked', ja: '遮断のみ' },
                        ]
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          className="gk-ops-b-seg-btn"
                          data-active={auditFilter === f.id ? 'true' : 'false'}
                          aria-pressed={auditFilter === f.id}
                          onClick={() => setAuditFilter(f.id)}
                        >
                          {isJa ? f.ja : f.en}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-ghost"
                      onClick={() => onNavigate('audit')}
                    >
                      <span>{t('Open Full Audit', '監査ログ一覧へ')}</span>
                      <ChevronRight size={14} strokeWidth={1.75} />
                    </button>
                  </div>
                </div>

                {auditState === 'loading' && (
                  <div className="gk-ops-b-state-inline">
                    <span>
                      {t('Loading audit stream…', '監査ストリームを読み込み中…')}
                    </span>
                  </div>
                )}

                {auditState === 'error' && (
                  <div className="gk-ops-b-state-inline" role="alert">
                    <span style={{ color: 'var(--danger-fg)' }}>
                      {t('Audit stream unavailable', '監査ストリームの取得に失敗')}
                    </span>
                  </div>
                )}

                {auditState === 'empty' && (
                  <div className="gk-ops-b-state-inline">
                    <span>
                      {auditFilter === 'all'
                        ? t(
                            'No audit events recorded yet. Run a verification scenario in Playground.',
                            '監査イベントはまだ記録されていません。検証プレイグラウンドからシナリオを実行してください。'
                          )
                        : t(
                            'No events match the selected filter.',
                            '選択中のフィルタに一致する監査イベントはありません。'
                          )}
                    </span>
                    {auditFilter !== 'all' ? (
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-secondary"
                        onClick={() => setAuditFilter('all')}
                      >
                        {t('Reset Filter', 'フィルタを解除')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm ui-btn-secondary"
                        onClick={() => onNavigate('playground')}
                      >
                        {t('Run Verification', '検証を実行')}
                      </button>
                    )}
                  </div>
                )}

                {auditState === 'content' && (
                  <div className="gk-ops-b-table-wrap">
                    <table className="gk-ops-b-table">
                      <thead>
                        <tr>
                          <th scope="col">{t('Time / ID', '時刻 / ID')}</th>
                          <th scope="col">{t('Status', '状態')}</th>
                          <th scope="col">{t('Tenant / Role', 'テナント / ロール')}</th>
                          <th scope="col">{t('Path & Model', 'パス / モデル')}</th>
                          <th scope="col" className="is-num">
                            HTTP
                          </th>
                          <th scope="col" className="is-num">
                            {t('Tokens', 'トークン')}
                          </th>
                          <th scope="col" className="is-num">
                            {t('Cost', 'コスト')}
                          </th>
                          <th scope="col" className="is-num">
                            {t('Latency', '遅延')}
                          </th>
                          <th scope="col" className="is-num">
                            {t('Inspect', '詳細')}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredEvents.slice(0, 14).map((ev) => {
                          const st = resolveActionDisplay(ev.action);
                          const shortReqId = (ev.request_id || ev.id || '')
                            .replace(/^req[-_]?/i, '')
                            .slice(0, 8);
                          const evJpy =
                            ev.cost_jpy ?? (ev.cost_usd || 0) * effectiveFx;

                          return (
                            <tr key={ev.id || `${ev.request_id}-${ev.timestamp}`}>
                              <td>
                                <button
                                  type="button"
                                  className="gk-ops-b-row-link-btn"
                                  onClick={() => handleInspectRow(ev)}
                                  aria-label={t(
                                    `Inspect request ${ev.request_id || ev.id}`,
                                    `リクエスト ${ev.request_id || ev.id} の詳細を検査`
                                  )}
                                >
                                  <span
                                    className="font-code"
                                    style={{ color: 'var(--fg-primary)' }}
                                  >
                                    {formatTimeShort(ev.timestamp)}
                                  </span>
                                  {shortReqId && (
                                    <span
                                      className="font-code"
                                      style={{
                                        fontSize: 11,
                                        color: 'var(--fg-muted)',
                                      }}
                                    >
                                      #{shortReqId}
                                    </span>
                                  )}
                                </button>
                              </td>

                              <td>
                                <span
                                  className="gk-ops-b-status-inline"
                                  style={{ color: st.color }}
                                >
                                  <span className={st.dotClass} />
                                  <span>{isJa ? st.ja : st.en}</span>
                                </span>
                              </td>

                              <td>
                                <span
                                  className="font-code"
                                  style={{
                                    fontSize: 12,
                                    color: 'var(--fg-primary)',
                                  }}
                                >
                                  {ev.tenant_id || 'default'}
                                </span>
                                <span style={{ color: 'var(--fg-muted)' }}>
                                  {` · ${ev.role || 'viewer'}`}
                                </span>
                              </td>

                              <td>
                                <span
                                  className="font-code"
                                  style={{
                                    fontSize: 12,
                                    color: 'var(--fg-primary)',
                                  }}
                                >
                                  {`${ev.method || 'POST'} ${ev.path || '/v1/chat/completions'}`}
                                </span>
                                {ev.model && (
                                  <span
                                    style={{
                                      marginLeft: 8,
                                      fontSize: 12,
                                      color: 'var(--fg-muted)',
                                    }}
                                  >
                                    {ev.model}
                                  </span>
                                )}
                              </td>

                              <td
                                className="is-num tabular-nums"
                                style={{
                                  color:
                                    ev.status_code >= 400
                                      ? 'var(--danger-fg)'
                                      : 'var(--fg-secondary)',
                                  fontWeight: ev.status_code >= 400 ? 500 : 400,
                                }}
                              >
                                {ev.status_code}
                              </td>

                              <td className="is-num tabular-nums">
                                {formatNumber(ev.total_tokens)}
                              </td>

                              <td
                                className="is-num tabular-nums"
                                style={{ color: 'var(--fg-primary)' }}
                              >
                                {isJa ? formatJPY(evJpy) : formatUSD(ev.cost_usd)}
                              </td>

                              <td className="is-num tabular-nums">
                                {formatLatency(ev.latency_ms)}
                              </td>

                              <td className="is-num">
                                <button
                                  type="button"
                                  className="ui-btn ui-btn-sm ui-btn-ghost"
                                  onClick={() => handleInspectRow(ev)}
                                >
                                  <span>{t('Inspect', '詳細')}</span>
                                  <ChevronRight size={13} strokeWidth={1.75} />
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
