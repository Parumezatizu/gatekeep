import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, ExternalLink, Play, RefreshCw, Search, X } from 'lucide-react';
import type { EChartsOption } from 'echarts';
import { EChart } from '../components/EChart';
import type { ActionStatus, AuditEvent, TabId, TimeseriesPoint } from '../types';
import {
  formatCompactTokens,
  formatJPY,
  formatNumber,
  formatTimeShort,
  formatUSD,
} from '../utils/format';
import type { ProposalViewProps } from './proposalTypes';

type DataPaneState = 'loading' | 'error' | 'empty' | 'content';
type AuditFilterId = 'all' | 'anomaly' | 'dlp' | 'blocked';

const CHART_SANS_FONT =
  'Inter, Geist, -apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif';

const NAV_TABS: ReadonlyArray<{
  id: TabId;
  en: string;
  ja: string;
}> = [
  { id: 'overview', en: 'Overview', ja: '概要' },
  { id: 'tenants', en: 'Tenants', ja: 'テナント' },
  { id: 'policies', en: 'Policies', ja: 'ポリシー' },
  { id: 'audit', en: 'Live Audit', ja: 'ライブ監査' },
  { id: 'playground', en: 'Playground', ja: '検証ラボ' },
];

function extractPortLabel(listen: string | undefined): string {
  if (!listen) return ':8110';
  const idx = listen.lastIndexOf(':');
  if (idx >= 0) return listen.slice(idx);
  return `:${listen}`;
}

function formatShortMs(ms: number | undefined | null): string {
  const val = ms ?? 0;
  if (val >= 100) return `${Math.round(val)} ms`;
  if (val >= 10) return `${val.toFixed(1)} ms`;
  return `${val.toFixed(2)} ms`;
}

function formatBucketClock(bucket: string): string {
  if (!bucket) return '--:--';
  const d = new Date(bucket);
  if (!Number.isNaN(d.getTime())) {
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  }
  const match = bucket.match(/(\d{2}:\d{2})/);
  return match ? match[1] : bucket.slice(-5);
}

function computeNiceCeiling(maxValue: number, stepUnit: number, floorValue: number): number {
  if (maxValue <= 0) return floorValue;
  return Math.max(floorValue, Math.ceil((maxValue * 1.12) / stepUnit) * stepUnit);
}

interface VerdictMeta {
  dotVariant: 'ui-dot-success' | 'ui-dot-warning' | 'ui-dot-danger' | 'ui-dot-neutral';
  enLabel: string;
  jaLabel: string;
  tone: 'normal' | 'warning' | 'danger';
}

function resolveVerdictMeta(action: ActionStatus, statusCode: number): VerdictMeta {
  const code = statusCode || 200;
  switch (action) {
    case 'allowed':
      return {
        dotVariant: 'ui-dot-success',
        enLabel: `${code} Allowed`,
        jaLabel: `${code} 許可`,
        tone: 'normal',
      };
    case 'dlp_redacted':
      return {
        dotVariant: 'ui-dot-warning',
        enLabel: `${code} Redacted`,
        jaLabel: `${code} マスク`,
        tone: 'warning',
      };
    case 'quota_exceeded':
      return {
        dotVariant: 'ui-dot-warning',
        enLabel: `${code} Quota 429`,
        jaLabel: `${code} 上限超過`,
        tone: 'warning',
      };
    case 'breaker_tripped':
      return {
        dotVariant: 'ui-dot-danger',
        enLabel: `${code} Breaker`,
        jaLabel: `${code} ループ遮断`,
        tone: 'danger',
      };
    case 'dlp_blocked':
      return {
        dotVariant: 'ui-dot-danger',
        enLabel: `${code} DLP Block`,
        jaLabel: `${code} DLP遮断`,
        tone: 'danger',
      };
    case 'rbac_denied':
      return {
        dotVariant: 'ui-dot-danger',
        enLabel: `${code} RBAC 403`,
        jaLabel: `${code} 権限拒否`,
        tone: 'danger',
      };
    case 'auth_failed':
      return {
        dotVariant: 'ui-dot-danger',
        enLabel: `${code} Auth 401`,
        jaLabel: `${code} 認証失敗`,
        tone: 'danger',
      };
    case 'upstream_error':
    default:
      return {
        dotVariant: 'ui-dot-danger',
        enLabel: `${code} Upstream`,
        jaLabel: `${code} 上流異常`,
        tone: 'danger',
      };
  }
}

function renderInstrumentPayload(
  text: string | undefined | null,
  emptyText: string,
): React.ReactNode {
  if (!text) {
    return <span style={{ color: 'var(--fg-disabled)' }}>{emptyText}</span>;
  }
  const parts = text.split(/(\[REDACTED:[A-Z0-9_]+\])/g);
  return parts.map((part, idx) => {
    if (/^\[REDACTED:[A-Z0-9_]+\]$/.test(part)) {
      return (
        <span
          key={idx}
          className="font-code px-1 mx-0.5"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            color: 'var(--warning-fg)',
            fontWeight: 500,
          }}
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const ProposalCInstrument: React.FC<ProposalViewProps> = (props) => {
  const {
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
  } = props;

  const isJa = lang === 'ja';
  const tx = useCallback((en: string, ja: string) => (isJa ? ja : en), [isJa]);

  const [auditFilter, setAuditFilter] = useState<AuditFilterId>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [dockOpen, setDockOpen] = useState<boolean>(false);

  const rowButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Close collapsible bottom inspector dock on Escape key
  useEffect(() => {
    if (!dockOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDockOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [dockOpen]);

  const effectiveRate = stats?.usd_to_jpy || usdToJpy || 152.0;
  const portLabel = extractPortLabel(health?.proxy_listen);
  const shortHash = (health?.config_hash || 'default').slice(0, 7);
  const versionLabel = health?.version ? `v${health.version}` : 'v1.1';

  const healthOk = health?.status === 'ok';
  const statusDotVariant =
    healthOk && wsConnected
      ? 'ui-dot-success'
      : healthOk || wsConnected
        ? 'ui-dot-warning'
        : 'ui-dot-danger';

  // Explicit 4-state separation for Metrics, Waveform Trace, Model Matrix, and Audit Ledger
  const metricsState: DataPaneState = useMemo(() => {
    if (loading && !stats) return 'loading';
    if (error && !stats) return 'error';
    if (!stats) return 'empty';
    return 'content';
  }, [loading, error, stats]);

  const traceState: DataPaneState = useMemo(() => {
    if (loading && !stats) return 'loading';
    if (error && !stats) return 'error';
    const ts = stats?.timeseries ?? [];
    const hasActivity = ts.some(
      (pt) => pt.requests > 0 || pt.blocked_requests > 0 || pt.dlp_redacted > 0 || pt.tokens > 0,
    );
    if (ts.length === 0 || !hasActivity) return 'empty';
    return 'content';
  }, [loading, error, stats]);

  const models = useMemo(() => stats?.model_breakdown ?? [], [stats?.model_breakdown]);

  const modelPaneState: DataPaneState = useMemo(() => {
    if (loading && !stats) return 'loading';
    if (error && !stats) return 'error';
    if (models.length === 0) return 'empty';
    return 'content';
  }, [loading, error, stats, models.length]);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return recentEvents.filter((ev) => {
      if (auditFilter === 'anomaly' && ev.action === 'allowed') return false;
      if (
        auditFilter === 'dlp' &&
        ev.action !== 'dlp_redacted' &&
        ev.action !== 'dlp_blocked' &&
        (ev.dlp_findings?.length ?? 0) === 0
      ) {
        return false;
      }
      if (
        auditFilter === 'blocked' &&
        (ev.action === 'allowed' || ev.action === 'dlp_redacted')
      ) {
        return false;
      }
      if (!q) return true;
      return (
        (ev.request_id || '').toLowerCase().includes(q) ||
        (ev.tenant_id || '').toLowerCase().includes(q) ||
        (ev.user_id || '').toLowerCase().includes(q) ||
        (ev.role || '').toLowerCase().includes(q) ||
        (ev.model || '').toLowerCase().includes(q) ||
        (ev.path || '').toLowerCase().includes(q)
      );
    });
  }, [recentEvents, auditFilter, searchQuery]);

  const auditPaneState: DataPaneState = useMemo(() => {
    if (loading && recentEvents.length === 0 && !stats) return 'loading';
    if (error && recentEvents.length === 0 && !stats) return 'error';
    if (filteredEvents.length === 0) return 'empty';
    return 'content';
  }, [loading, error, recentEvents.length, stats, filteredEvents.length]);

  const selectedEvent: AuditEvent | null = useMemo(() => {
    if (recentEvents.length === 0) return null;
    if (selectedEventId) {
      const found = recentEvents.find((ev) => ev.id === selectedEventId);
      if (found) return found;
    }
    return recentEvents[0];
  }, [recentEvents, selectedEventId]);

  const handleRowToggle = useCallback(
    (ev: AuditEvent) => {
      if (selectedEventId === ev.id && dockOpen) {
        setDockOpen(false);
      } else {
        setSelectedEventId(ev.id);
        setDockOpen(true);
      }
    },
    [selectedEventId, dockOpen],
  );

  const handleRowKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIdx = Math.min(filteredEvents.length - 1, index + 1);
        const nextEv = filteredEvents[nextIdx];
        if (nextEv) {
          setSelectedEventId(nextEv.id);
          rowButtonRefs.current[nextIdx]?.focus();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prevIdx = Math.max(0, index - 1);
        const prevEv = filteredEvents[prevIdx];
        if (prevEv) {
          setSelectedEventId(prevEv.id);
          rowButtonRefs.current[prevIdx]?.focus();
        }
      }
    },
    [filteredEvents],
  );

  // Derived KPI metrics
  const totalRequests = stats?.total_requests ?? 0;
  const allowedRequests = stats?.allowed_requests ?? 0;
  const blockedRequests = stats?.blocked_requests ?? 0;
  const allowRatioPct =
    totalRequests > 0 ? Math.min(100, Math.max(0, (allowedRequests / totalRequests) * 100)) : 100;
  const blockRatioPct =
    totalRequests > 0 ? Math.min(100, Math.max(0, (blockedRequests / totalRequests) * 100)) : 0;

  const totalUsd = stats?.total_cost_usd ?? 0;
  const totalJpy = stats?.total_cost_jpy ?? totalUsd * effectiveRate;
  const totalTokens = stats?.total_tokens ?? 0;
  const avgTokensPerReq = totalRequests > 0 ? Math.round(totalTokens / totalRequests) : 0;

  const dlpRedactedCount = stats?.dlp_redacted_count ?? 0;
  const dlpBlockedCount = stats?.dlp_blocked_count ?? 0;

  const breakerCount = stats?.breaker_tripped_count ?? 0;
  const deny403Count =
    (stats?.rbac_denied_count ?? 0) + (stats?.auth_failed_count ?? 0) + dlpBlockedCount;
  const limit429Count = (stats?.quota_exceeded_count ?? 0) + breakerCount;

  const breakerEnabled = health?.breaker_enabled ?? true;
  const breakerDotVariant =
    breakerCount > 0
      ? 'ui-dot-danger'
      : breakerEnabled
        ? 'ui-dot-success'
        : 'ui-dot-neutral';
  const breakerStateText =
    breakerCount > 0
      ? tx('Tripped', '遮断作動')
      : breakerEnabled
        ? tx('Armed', '監視中')
        : tx('Off', '無効');

  const avgLatency = stats?.avg_latency_ms ?? 0;
  const p95Latency = stats?.p95_latency_ms ?? 0;

  const maxModelTokens = useMemo(() => {
    if (models.length === 0) return 1;
    return Math.max(1, ...models.map((m) => m.tokens || m.requests || 1));
  }, [models]);

  // ECharts oscilloscope trace option (zero color stops, crisp lines & stems)
  const traceOption = useMemo<EChartsOption>(() => {
    const seriesPoints: TimeseriesPoint[] = stats?.timeseries ?? [];
    const labels = seriesPoints.map((pt) => formatBucketClock(pt.bucket));
    const reqData = seriesPoints.map((pt) => pt.requests);
    const dlpData = seriesPoints.map((pt) => pt.dlp_redacted);
    const blkData = seriesPoints.map((pt) => pt.blocked_requests);
    const tokData = seriesPoints.map((pt) => pt.tokens);

    const maxReq = Math.max(
      1,
      ...reqData,
      ...dlpData,
      ...blkData,
    );
    const maxTok = Math.max(100, ...tokData);

    const reqCeiling = computeNiceCeiling(maxReq, 5, 5);
    const tokCeiling = computeNiceCeiling(maxTok, 500, 1000);

    const reqName = tx('Requests', 'リクエスト');
    const dlpName = tx('DLP Redacted', 'DLPマスク');
    const blkName = tx('Blocked', '遮断');
    const tokName = tx('Tokens', 'トークン');

    return {
      animation: false,
      backgroundColor: 'transparent',
      grid: {
        top: 12,
        right: 48,
        bottom: 24,
        left: 38,
        containLabel: false,
      },
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#161a22',
        borderColor: 'rgba(255, 255, 255, 0.14)',
        borderWidth: 1,
        padding: [6, 10],
        textStyle: {
          color: '#eceff4',
          fontFamily: CHART_SANS_FONT,
          fontSize: 11,
        },
        axisPointer: {
          type: 'line',
          lineStyle: {
            color: 'rgba(255, 255, 255, 0.24)',
            width: 1,
            type: 'solid',
          },
        },
        extraCssText: 'border-radius: 4px; box-shadow: none;',
      },
      xAxis: {
        type: 'category',
        data: labels,
        boundaryGap: true,
        axisLine: {
          show: true,
          lineStyle: { color: 'rgba(255,255,255,0.10)', width: 1 },
        },
        axisTick: {
          show: true,
          alignWithLabel: true,
          lineStyle: { color: 'rgba(255,255,255,0.10)', width: 1 },
        },
        splitLine: {
          show: true,
          lineStyle: { color: 'rgba(255,255,255,0.055)', width: 1, type: 'solid' },
        },
        axisLabel: {
          color: '#8b93a1',
          fontFamily: CHART_SANS_FONT,
          fontSize: 10,
          hideOverlap: true,
          margin: 6,
        },
      },
      yAxis: [
        {
          type: 'value',
          min: 0,
          max: reqCeiling,
          interval: Math.max(1, reqCeiling / 5),
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: {
            show: true,
            lineStyle: { color: 'rgba(255,255,255,0.055)', width: 1, type: 'solid' },
          },
          axisLabel: {
            color: '#8b93a1',
            fontFamily: CHART_SANS_FONT,
            fontSize: 10,
            margin: 6,
          },
        },
        {
          type: 'value',
          min: 0,
          max: tokCeiling,
          interval: Math.max(200, tokCeiling / 5),
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: {
            color: '#7d8590',
            fontFamily: CHART_SANS_FONT,
            fontSize: 10,
            margin: 6,
            formatter: (val: number) =>
              val >= 1000 ? `${(val / 1000).toFixed(val >= 10000 ? 0 : 1)}k` : `${val}`,
          },
        },
      ],
      series: [
        {
          name: reqName,
          type: 'line',
          step: 'middle',
          symbol: 'none',
          yAxisIndex: 0,
          data: reqData,
          lineStyle: {
            color: '#4c8df6',
            width: 1.75,
            type: 'solid',
          },
          itemStyle: {
            color: '#4c8df6',
          },
          z: 4,
        },
        {
          name: dlpName,
          type: 'bar',
          yAxisIndex: 0,
          barMaxWidth: 6,
          data: dlpData,
          itemStyle: {
            color: '#e5a00d',
            borderRadius: 0,
          },
          z: 3,
        },
        {
          name: blkName,
          type: 'bar',
          yAxisIndex: 0,
          barMaxWidth: 6,
          data: blkData,
          itemStyle: {
            color: '#e5484d',
            borderRadius: 0,
          },
          z: 3,
        },
        {
          name: tokName,
          type: 'line',
          symbol: 'none',
          yAxisIndex: 1,
          data: tokData,
          lineStyle: {
            color: '#7d8590',
            width: 1.25,
            type: 'dashed',
          },
          itemStyle: {
            color: '#7d8590',
          },
          z: 2,
        },
      ],
    };
  }, [stats?.timeseries, tx]);

  return (
    <div
      data-theme="dark"
      className="w-full max-w-full min-h-screen lg:h-screen lg:max-h-screen lg:overflow-hidden overflow-x-hidden flex flex-col"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        color: 'var(--fg-primary)',
        fontFamily: 'var(--font-sans)',
      }}
    >
      {/* Layer 1: 1-Row Compact Topbar (40px on Desktop, 1px hairline bottom) */}
      <header
        className="w-full shrink-0 select-none flex flex-wrap lg:flex-nowrap lg:h-[40px] items-stretch"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border-default)',
        }}
      >
        {/* Left Brand + Version + 1px Vertical Separator */}
        <div
          className="order-1 h-[40px] lg:h-full px-3 flex items-center gap-2 shrink-0"
          style={{ borderRight: '1px solid var(--border-default)' }}
        >
          <span
            className="font-semibold tracking-tight"
            style={{ fontSize: 'var(--text-base)', color: 'var(--fg-primary)' }}
          >
            GateKeep
          </span>
          <span
            className="tabular-nums"
            style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}
          >
            {versionLabel}
          </span>
        </div>

        {/* Inline 5-Tab Switcher (0px corner radius, 2px top solid accent edge when active) */}
        <nav
          aria-label={tx('Primary Navigation', 'メインナビゲーション')}
          className="order-3 lg:order-2 w-full lg:w-auto h-[34px] lg:h-full flex items-stretch overflow-x-auto border-t lg:border-t-0"
          style={{ borderColor: 'var(--border-default)' }}
        >
          {NAV_TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onNavigate(tab.id)}
                aria-current={isActive ? 'page' : undefined}
                className="px-3 h-full flex items-center whitespace-nowrap cursor-pointer font-medium hover:bg-[var(--bg-control-hover)]"
                style={{
                  borderRadius: '0px',
                  fontSize: 'var(--text-sm)',
                  borderRight: '1px solid var(--border-default)',
                  borderTop: isActive
                    ? '2px solid var(--accent-solid)'
                    : '2px solid transparent',
                  paddingBottom: '2px',
                  backgroundColor: isActive ? 'var(--bg-subtle)' : 'transparent',
                  color: isActive ? 'var(--fg-primary)' : 'var(--fg-secondary)',
                }}
              >
                {isJa ? tab.ja : tab.en}
              </button>
            );
          })}
        </nav>

        {/* Right Flat Interpunct Telemetry + EN/JA Toggle + Refresh + Sole Primary CTA */}
        <div className="order-2 lg:order-3 ml-auto h-[40px] lg:h-full px-2.5 flex items-center gap-2 shrink-0">
          {/* Flat telemetry joined by interpunct (desktop/tablet inline) */}
          <div
            className="hidden md:flex items-center gap-1.5 whitespace-nowrap pr-1"
            style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}
          >
            <span className={`ui-dot ${statusDotVariant}`} aria-hidden="true" />
            <span className="font-code" style={{ color: 'var(--fg-secondary)' }}>
              {portLabel}
            </span>
            <span aria-hidden="true">·</span>
            <span style={{ color: wsConnected ? 'var(--fg-secondary)' : 'var(--warning-fg)' }}>
              {wsConnected ? tx('WS Live', 'WS 接続') : tx('WS Offline', 'WS 切断')}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-code">#{shortHash}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">¥{effectiveRate.toFixed(1)}/$</span>
          </div>

          {/* Compact EN/JA Toggle (height 26px, radius 4px) */}
          <div
            role="group"
            aria-label={tx('Language Switch', '表示言語切替')}
            className="inline-flex items-stretch overflow-hidden shrink-0"
            style={{
              height: '26px',
              borderRadius: 'var(--radius-xs)',
              border: '1px solid var(--border-control)',
              backgroundColor: 'var(--bg-control)',
            }}
          >
            <button
              type="button"
              onClick={() => onSetLang('en')}
              aria-pressed={lang === 'en'}
              className="px-2 flex items-center justify-center cursor-pointer font-medium hover:bg-[var(--bg-control-hover)]"
              style={{
                fontSize: 'var(--text-xs)',
                backgroundColor: lang === 'en' ? 'var(--bg-elevated)' : 'transparent',
                color: lang === 'en' ? 'var(--fg-primary)' : 'var(--fg-muted)',
              }}
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => onSetLang('ja')}
              aria-pressed={lang === 'ja'}
              className="px-2 flex items-center justify-center cursor-pointer font-medium hover:bg-[var(--bg-control-hover)]"
              style={{
                fontSize: 'var(--text-xs)',
                borderLeft: '1px solid var(--border-control)',
                backgroundColor: lang === 'ja' ? 'var(--bg-elevated)' : 'transparent',
                color: lang === 'ja' ? 'var(--fg-primary)' : 'var(--fg-muted)',
              }}
            >
              JA
            </button>
          </div>

          {/* Neutral Refresh Button (height 28px, radius 4px) */}
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="px-2.5 inline-flex items-center gap-1.5 cursor-pointer font-medium hover:bg-[var(--bg-control-hover)] disabled:opacity-45 disabled:cursor-not-allowed"
            style={{
              height: 'var(--control-h-sm)',
              borderRadius: 'var(--radius-xs)',
              fontSize: 'var(--text-sm)',
              backgroundColor: 'var(--bg-control)',
              color: 'var(--fg-primary)',
              border: '1px solid var(--border-control)',
            }}
          >
            <RefreshCw className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>{refreshing ? tx('Syncing', '更新中') : tx('Refresh', '更新')}</span>
          </button>

          {/* Screen's SINGLE Primary CTA: Playground (height 28px, radius 4px, --accent-solid) */}
          <button
            type="button"
            onClick={() => onNavigate('playground')}
            className="ui-btn-primary px-2.5 inline-flex items-center gap-1.5 cursor-pointer font-medium"
            style={{
              height: 'var(--control-h-sm)',
              borderRadius: 'var(--radius-xs)',
              fontSize: 'var(--text-sm)',
              background: 'var(--accent-solid)',
            }}
          >
            <Play className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>Playground</span>
          </button>
        </div>

        {/* Mobile-only (<768px) flat telemetry sub-line so 390px has zero horizontal clip */}
        <div
          className="order-4 md:hidden w-full h-[26px] px-3 flex items-center gap-1.5 overflow-x-auto whitespace-nowrap"
          style={{
            borderTop: '1px solid var(--border-default)',
            backgroundColor: 'var(--bg-canvas)',
            fontSize: 'var(--text-xs)',
            color: 'var(--fg-muted)',
          }}
        >
          <span className={`ui-dot ${statusDotVariant}`} aria-hidden="true" />
          <span className="font-code" style={{ color: 'var(--fg-secondary)' }}>
            {portLabel}
          </span>
          <span aria-hidden="true">·</span>
          <span>{wsConnected ? tx('WS Live', 'WS 接続') : tx('WS Offline', 'WS 切断')}</span>
          <span aria-hidden="true">·</span>
          <span className="font-code">#{shortHash}</span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">¥{effectiveRate.toFixed(1)}/$</span>
        </div>
      </header>

      {/* Non-blocking inline error diagnostic strip if refresh failed while cached stats exist */}
      {error && stats && (
        <div
          role="alert"
          className="w-full px-3 py-1 flex items-center justify-between gap-2 shrink-0"
          style={{
            backgroundColor: 'var(--bg-inset)',
            borderBottom: '1px solid var(--border-default)',
            fontSize: 'var(--text-sm)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="ui-dot ui-dot-danger" aria-hidden="true" />
            <span style={{ color: 'var(--danger-fg)', fontWeight: 500 }}>
              {tx('Telemetry sync error:', 'テレメトリ同期エラー:')}
            </span>
            <span className="font-code truncate" style={{ color: 'var(--fg-secondary)' }}>
              {error}
            </span>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="px-2 cursor-pointer font-medium hover:bg-[var(--bg-control-hover)] shrink-0"
            style={{
              height: '22px',
              borderRadius: 'var(--radius-xs)',
              fontSize: 'var(--text-xs)',
              backgroundColor: 'var(--bg-control)',
              color: 'var(--fg-primary)',
              border: '1px solid var(--border-control)',
            }}
          >
            {tx('Retry', '再試行')}
          </button>
        </div>
      )}

      {/* Layer 2: Direct-Dock 6-Cell Metrics Strip (64px on Desktop, 1px orthogonal hairlines) */}
      <section
        aria-label={tx('Key Telemetry Metrics', '主要テレメトリ指標')}
        data-state={metricsState}
        className="w-full shrink-0 select-none"
        style={{
          backgroundColor: 'var(--border-default)',
          borderBottom: '1px solid var(--border-default)',
        }}
      >
        {metricsState === 'loading' && (
          <div
            className="w-full lg:h-[64px] px-3 py-3 flex items-center gap-2"
            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--fg-muted)' }}
          >
            <span className="ui-dot ui-dot-neutral" aria-hidden="true" />
            <span style={{ fontSize: 'var(--text-sm)' }}>
              {tx('Sampling proxy counters...', 'プロキシ計測カウンタを取得中...')}
            </span>
          </div>
        )}

        {metricsState === 'error' && (
          <div
            className="w-full lg:h-[64px] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
            style={{ backgroundColor: 'var(--bg-surface)' }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="ui-dot ui-dot-danger" aria-hidden="true" />
              <span style={{ fontSize: 'var(--text-sm)', color: 'var(--danger-fg)', fontWeight: 500 }}>
                {tx('Unable to read telemetry counters:', '計測カウンタの取得に失敗:')}
              </span>
              <span className="font-code truncate" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)' }}>
                {error}
              </span>
            </div>
            <button
              type="button"
              onClick={onRefresh}
              className="px-2.5 cursor-pointer font-medium hover:bg-[var(--bg-control-hover)]"
              style={{
                height: 'var(--control-h-sm)',
                borderRadius: 'var(--radius-xs)',
                fontSize: 'var(--text-sm)',
                backgroundColor: 'var(--bg-control)',
                color: 'var(--fg-primary)',
                border: '1px solid var(--border-control)',
              }}
            >
              {tx('Retry', '再試行')}
            </button>
          </div>
        )}

        {(metricsState === 'empty' || metricsState === 'content') && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-px">
            {/* Cell 1: Requests + 4px Allow/Block Load Ratio Bar */}
            <div
              className="lg:h-[64px] px-3 py-2 min-w-0 flex flex-col justify-between gap-1"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className="font-medium truncate"
                  style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
                >
                  {tx('Requests', '総リクエスト')}
                </span>
                <span
                  className="tabular-nums whitespace-nowrap"
                  style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-secondary)' }}
                >
                  {totalRequests > 0 ? `${allowRatioPct.toFixed(1)}% OK` : tx('Idle', '待機中')}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span
                  className="tabular-nums font-semibold leading-none"
                  style={{ fontSize: '1.125rem', color: 'var(--fg-primary)' }}
                >
                  {formatNumber(totalRequests)}
                </span>
                <span
                  className="tabular-nums truncate"
                  style={{
                    fontSize: 'var(--text-xs)',
                    color: blockedRequests > 0 ? 'var(--danger-fg)' : 'var(--fg-muted)',
                  }}
                >
                  {tx('Blk', '遮断')} {formatNumber(blockedRequests)}
                </span>
              </div>
              <div
                className="w-full h-[4px] flex overflow-hidden"
                style={{ backgroundColor: 'var(--bg-inset)' }}
                aria-hidden="true"
              >
                {totalRequests > 0 && (
                  <>
                    <div
                      style={{
                        width: `${allowRatioPct}%`,
                        backgroundColor: '#4c8df6',
                      }}
                    />
                    {blockRatioPct > 0 && (
                      <div
                        style={{
                          width: `${blockRatioPct}%`,
                          backgroundColor: 'var(--danger-solid)',
                        }}
                      />
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Cell 2: Net Cost (USD primary + JPY secondary) */}
            <div
              className="lg:h-[64px] px-3 py-2 min-w-0 flex flex-col justify-between"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className="font-medium truncate"
                  style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
                >
                  {tx('Net Cost', '累計コスト')}
                </span>
                <span
                  className="tabular-nums"
                  style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
                >
                  USD / JPY
                </span>
              </div>
              <div
                className="tabular-nums font-semibold leading-none truncate"
                style={{ fontSize: '1.125rem', color: 'var(--fg-primary)' }}
              >
                {formatUSD(totalUsd)}
              </div>
              <div
                className="tabular-nums truncate"
                style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-secondary)' }}
              >
                {formatJPY(totalJpy)}
              </div>
            </div>

            {/* Cell 3: Token Volume */}
            <div
              className="lg:h-[64px] px-3 py-2 min-w-0 flex flex-col justify-between"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className="font-medium truncate"
                  style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
                >
                  {tx('Token Volume', 'トークン総量')}
                </span>
                <span
                  className="tabular-nums"
                  style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
                >
                  {tx('Prompt+Comp', '入出力計')}
                </span>
              </div>
              <div
                className="tabular-nums font-semibold leading-none truncate"
                style={{ fontSize: '1.125rem', color: 'var(--fg-primary)' }}
              >
                {formatCompactTokens(totalTokens)}
              </div>
              <div
                className="tabular-nums truncate"
                style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
              >
                {tx('Avg', '平均')} {formatNumber(avgTokensPerReq)} tok/req
              </div>
            </div>

            {/* Cell 4: DLP Guard (Masked / Blocked, naked value color when > 0) */}
            <div
              className="lg:h-[64px] px-3 py-2 min-w-0 flex flex-col justify-between"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className="font-medium truncate"
                  style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
                >
                  {tx('DLP Guard', 'DLP 検査')}
                </span>
                <span style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>
                  {health?.dlp_mode || 'redact'}
                </span>
              </div>
              <div
                className="tabular-nums font-semibold leading-none flex items-baseline gap-1.5"
                style={{ fontSize: '1.125rem' }}
              >
                <span
                  style={{
                    color: dlpRedactedCount > 0 ? 'var(--warning-fg)' : 'var(--fg-primary)',
                  }}
                >
                  {formatNumber(dlpRedactedCount)}
                </span>
                <span style={{ color: 'var(--fg-muted)', fontWeight: 400 }}>/</span>
                <span
                  style={{
                    color: dlpBlockedCount > 0 ? 'var(--danger-fg)' : 'var(--fg-primary)',
                  }}
                >
                  {formatNumber(dlpBlockedCount)}
                </span>
              </div>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>
                {tx('Masked / Blocked', 'マスク数 / 遮断数')}
              </div>
            </div>

            {/* Cell 5: Loop & Policy (Breaker / 403 / 429 + 6px dot Breaker state) */}
            <div
              className="lg:h-[64px] px-3 py-2 min-w-0 flex flex-col justify-between"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className="font-medium truncate"
                  style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
                >
                  {tx('Loop & Policy', 'ループ & 権限')}
                </span>
                <span
                  className="inline-flex items-center gap-1 whitespace-nowrap"
                  style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-secondary)' }}
                >
                  <span className={`ui-dot ${breakerDotVariant}`} aria-hidden="true" />
                  <span>{breakerStateText}</span>
                </span>
              </div>
              <div
                className="tabular-nums font-semibold leading-none flex items-baseline gap-1"
                style={{ fontSize: '1.125rem' }}
              >
                <span
                  style={{
                    color: breakerCount > 0 ? 'var(--danger-fg)' : 'var(--fg-primary)',
                  }}
                >
                  {formatNumber(breakerCount)}
                </span>
                <span style={{ color: 'var(--fg-muted)', fontWeight: 400 }}>/</span>
                <span
                  style={{
                    color: deny403Count > 0 ? 'var(--danger-fg)' : 'var(--fg-primary)',
                  }}
                >
                  {formatNumber(deny403Count)}
                </span>
                <span style={{ color: 'var(--fg-muted)', fontWeight: 400 }}>/</span>
                <span
                  style={{
                    color: limit429Count > 0 ? 'var(--warning-fg)' : 'var(--fg-primary)',
                  }}
                >
                  {formatNumber(limit429Count)}
                </span>
              </div>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>
                {tx('Breaker / 403 / 429', 'Breaker / 403 / 429')}
              </div>
            </div>

            {/* Cell 6: Proxy Latency (Avg ms / P95 ms) */}
            <div
              className="lg:h-[64px] px-3 py-2 min-w-0 flex flex-col justify-between"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className="font-medium truncate"
                  style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
                >
                  {tx('Proxy Latency', 'プロキシ遅延')}
                </span>
                <span style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>
                  Avg / P95
                </span>
              </div>
              <div
                className="tabular-nums font-semibold leading-none flex items-baseline gap-1 truncate"
                style={{ fontSize: '1.0625rem' }}
              >
                <span style={{ color: 'var(--fg-primary)' }}>{formatShortMs(avgLatency)}</span>
                <span style={{ color: 'var(--fg-muted)', fontWeight: 400 }}>/</span>
                <span
                  style={{
                    color:
                      p95Latency >= 1500
                        ? 'var(--danger-fg)'
                        : p95Latency >= 600
                          ? 'var(--warning-fg)'
                          : 'var(--fg-primary)',
                  }}
                >
                  {formatShortMs(p95Latency)}
                </span>
              </div>
              <div
                className="truncate"
                style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
              >
                {tx('Upstreams:', '接続先:')} {health?.upstreams?.length ?? 0}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Layer 3: Direct-Dock Upper Instrument Deck (265px on Desktop, 8:4 Orthogonal Split) */}
      <section
        aria-label={tx('Trace and Model Attribution Deck', '波形およびモデル負荷デッキ')}
        className="w-full shrink-0 grid grid-cols-1 lg:grid-cols-12 lg:h-[265px]"
        style={{ borderBottom: '1px solid var(--border-default)' }}
      >
        {/* Left 8/12: Oscilloscope Waveform Window (Recessed --bg-inset) */}
        <div
          data-state={traceState}
          className="lg:col-span-8 min-w-0 flex flex-col"
          style={{ backgroundColor: 'var(--bg-inset)' }}
        >
          {/* 28px Minimal Header */}
          <div
            className="min-h-[28px] lg:h-[28px] px-3 py-1 lg:py-0 flex flex-wrap items-center justify-between gap-2 select-none shrink-0"
            style={{ borderBottom: '1px solid var(--border-default)' }}
          >
            <span
              className="font-medium"
              style={{ fontSize: 'var(--text-dense)', color: 'var(--fg-primary)' }}
            >
              {tx('Traffic & Guardrail Trace', 'Traffic & Guardrail Trace')}
            </span>
            <div
              className="flex flex-wrap items-center gap-3"
              style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
            >
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="ui-dot"
                  style={{ backgroundColor: '#4c8df6' }}
                  aria-hidden="true"
                />
                <span>{tx('Requests', 'リクエスト')}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="ui-dot"
                  style={{ backgroundColor: '#e5a00d' }}
                  aria-hidden="true"
                />
                <span>{tx('DLP', 'DLPマスク')}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="ui-dot"
                  style={{ backgroundColor: '#e5484d' }}
                  aria-hidden="true"
                />
                <span>{tx('Blocked', '遮断')}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block w-2.5"
                  style={{ borderTop: '1.5px dashed #7d8590' }}
                  aria-hidden="true"
                />
                <span>{tx('Tokens', 'トークン')}</span>
              </span>
            </div>
          </div>

          {/* Oscilloscope Canvas Body (height 232px) */}
          <div className="flex-1 min-h-[232px] flex items-center justify-center px-1">
            {traceState === 'loading' && (
              <div
                className="flex items-center gap-2 select-none"
                style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}
              >
                <span className="ui-dot ui-dot-neutral" aria-hidden="true" />
                <span>{tx('Sampling waveform buffer...', '波形バッファをサンプリング中...')}</span>
              </div>
            )}

            {traceState === 'error' && (
              <div className="px-4 flex flex-col items-center gap-2 text-center">
                <div className="flex items-center gap-2">
                  <span className="ui-dot ui-dot-danger" aria-hidden="true" />
                  <span style={{ fontSize: 'var(--text-sm)', color: 'var(--danger-fg)', fontWeight: 500 }}>
                    {tx('Waveform trace unavailable', '波形トレースを取得できません')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onRefresh}
                  className="px-2.5 cursor-pointer font-medium hover:bg-[var(--bg-control-hover)]"
                  style={{
                    height: 'var(--control-h-sm)',
                    borderRadius: 'var(--radius-xs)',
                    fontSize: 'var(--text-xs)',
                    backgroundColor: 'var(--bg-control)',
                    color: 'var(--fg-primary)',
                    border: '1px solid var(--border-control)',
                  }}
                >
                  {tx('Retry Trace', '再取得')}
                </button>
              </div>
            )}

            {traceState === 'empty' && (
              <div className="px-4 flex flex-col items-center gap-2 text-center select-none">
                <div
                  className="flex items-center gap-2"
                  style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}
                >
                  <span className="ui-dot ui-dot-neutral" aria-hidden="true" />
                  <span>
                    {tx(
                      'No traffic trace in the active sampling window.',
                      '現在の計測ウィンドウにトラフィック波形がありません。',
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('playground')}
                  className="px-2.5 cursor-pointer font-medium hover:bg-[var(--bg-control-hover)]"
                  style={{
                    height: 'var(--control-h-sm)',
                    borderRadius: 'var(--radius-xs)',
                    fontSize: 'var(--text-xs)',
                    backgroundColor: 'var(--bg-control)',
                    color: 'var(--fg-primary)',
                    border: '1px solid var(--border-control)',
                  }}
                >
                  {tx('Send Test Traffic in Playground', 'Playgroundでテスト通信を送信')}
                </button>
              </div>
            )}

            {traceState === 'content' && <EChart option={traceOption} height={232} />}
          </div>
        </div>

        {/* Right 4/12: Model Attribution Matrix (--bg-surface, left 1px hairline) */}
        <div
          data-state={modelPaneState}
          className="lg:col-span-4 min-w-0 flex flex-col border-t lg:border-t-0 lg:border-l"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
          }}
        >
          {/* 28px Header */}
          <div
            className="h-[28px] px-3 flex items-center justify-between select-none shrink-0"
            style={{ borderBottom: '1px solid var(--border-default)' }}
          >
            <span
              className="font-medium"
              style={{ fontSize: 'var(--text-dense)', color: 'var(--fg-primary)' }}
            >
              {tx('Model Attribution', 'Model Attribution')}
            </span>
            <span
              className="tabular-nums"
              style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
            >
              {models.length} {tx('models', 'モデル')}
            </span>
          </div>

          {/* High-Density Table (28px rows, 4px load bar, right-aligned tabular tokens & USD/JPY) */}
          <div className="flex-1 min-h-0 max-h-[236px] overflow-auto">
            {modelPaneState === 'loading' && (
              <div
                className="h-[180px] px-3 flex items-center justify-center gap-2 select-none"
                style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}
              >
                <span className="ui-dot ui-dot-neutral" aria-hidden="true" />
                <span>{tx('Loading model matrix...', 'モデル集計を読込中...')}</span>
              </div>
            )}

            {modelPaneState === 'error' && (
              <div
                className="h-[180px] px-3 flex items-center justify-center gap-2"
                style={{ fontSize: 'var(--text-sm)', color: 'var(--danger-fg)' }}
              >
                <span className="ui-dot ui-dot-danger" aria-hidden="true" />
                <span>{tx('Model attribution error', 'モデル集計エラー')}</span>
              </div>
            )}

            {modelPaneState === 'empty' && (
              <div
                className="h-[180px] px-3 flex items-center justify-center gap-2 select-none"
                style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}
              >
                <span className="ui-dot ui-dot-neutral" aria-hidden="true" />
                <span>{tx('No model calls recorded yet.', 'モデル呼び出し履歴がありません。')}</span>
              </div>
            )}

            {modelPaneState === 'content' && (
              <table className="w-full border-collapse" style={{ fontSize: 'var(--text-sm)' }}>
                <thead className="sticky top-0 z-10 select-none">
                  <tr
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderBottom: '1px solid var(--border-default)',
                      color: 'var(--fg-muted)',
                      fontSize: 'var(--text-xs)',
                    }}
                  >
                    <th className="h-[24px] px-2.5 text-left font-medium">
                      {tx('Model', 'モデル')}
                    </th>
                    <th className="h-[24px] px-2 text-left font-medium">
                      {tx('Load', '負荷')}
                    </th>
                    <th className="h-[24px] px-2 text-right font-medium">
                      {tx('Tokens', 'Tokens')}
                    </th>
                    <th className="h-[24px] px-2.5 text-right font-medium">
                      USD / JPY
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {models.map((m) => {
                    const weightMetric = m.tokens || m.requests || 0;
                    const loadPct = Math.min(
                      100,
                      Math.max(3, Math.round((weightMetric / maxModelTokens) * 100)),
                    );
                    const modelJpy = m.cost_jpy ?? m.cost_usd * effectiveRate;
                    const barColor = loadPct >= 90 ? '#e5a00d' : '#4c8df6';

                    return (
                      <tr
                        key={m.model}
                        className="h-[28px] hover:bg-[var(--bg-row-hover)]"
                        style={{ borderBottom: '1px solid var(--border-subtle)' }}
                      >
                        <td className="px-2.5 max-w-[132px] truncate" style={{ color: 'var(--fg-primary)' }}>
                          {m.model || 'unknown'}
                        </td>
                        <td className="px-2 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <div
                              className="w-[44px] h-[4px] overflow-hidden shrink-0"
                              style={{ backgroundColor: 'var(--bg-inset)' }}
                              aria-hidden="true"
                            >
                              <div
                                style={{
                                  width: `${loadPct}%`,
                                  height: '100%',
                                  backgroundColor: barColor,
                                }}
                              />
                            </div>
                            <span
                              className="tabular-nums"
                              style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
                            >
                              {formatNumber(m.requests)}
                            </span>
                          </div>
                        </td>
                        <td
                          className="px-2 text-right tabular-nums whitespace-nowrap"
                          style={{ color: 'var(--fg-secondary)' }}
                        >
                          {formatCompactTokens(m.tokens)}
                        </td>
                        <td className="px-2.5 text-right tabular-nums whitespace-nowrap">
                          <span style={{ color: 'var(--fg-primary)' }}>
                            {formatUSD(m.cost_usd)}
                          </span>
                          <span
                            className="ml-1"
                            style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
                          >
                            {formatJPY(modelJpy)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </section>

      {/* Layer 4: Direct-Dock Lower Audit Stream Ledger + Collapsible Bottom Inspector Dock */}
      <section
        aria-label={tx('Live Audit Stream and Inspector Dock', 'ライブ監査ストリームおよび下部インスペクタ')}
        className="flex-1 min-h-0 flex flex-col"
        style={{ backgroundColor: 'var(--bg-canvas)' }}
      >
        {/* Audit Ledger Toolbar (32px on Desktop) */}
        <div
          className="min-h-[32px] lg:h-[32px] px-3 py-1 lg:py-0 flex flex-wrap items-center justify-between gap-2 select-none shrink-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderBottom: '1px solid var(--border-default)',
          }}
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span
              className="font-medium whitespace-nowrap"
              style={{ fontSize: 'var(--text-dense)', color: 'var(--fg-primary)' }}
            >
              {tx('Live Audit Stream', 'ライブ監査ストリーム')}
            </span>
            <span
              className="tabular-nums whitespace-nowrap"
              style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
            >
              {formatNumber(filteredEvents.length)} / {formatNumber(recentEvents.length)}
            </span>

            {/* Filter Buttons (Zero translucent chips) */}
            <div
              role="group"
              aria-label={tx('Audit Stream Filter', '監査ストリーム絞り込み')}
              className="inline-flex items-center overflow-hidden"
              style={{
                height: '22px',
                borderRadius: 'var(--radius-xs)',
                border: '1px solid var(--border-control)',
                backgroundColor: 'var(--bg-control)',
              }}
            >
              {(
                [
                  { id: 'all' as const, en: 'All', ja: 'すべて' },
                  { id: 'anomaly' as const, en: 'Flagged', ja: '要注意' },
                  { id: 'dlp' as const, en: 'DLP', ja: 'DLP' },
                  { id: 'blocked' as const, en: 'Blocked', ja: '遮断' },
                ]
              ).map((f, idx) => {
                const active = auditFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setAuditFilter(f.id)}
                    aria-pressed={active}
                    className="px-2 h-full flex items-center cursor-pointer font-medium hover:bg-[var(--bg-control-hover)]"
                    style={{
                      fontSize: 'var(--text-xs)',
                      borderLeft: idx > 0 ? '1px solid var(--border-control)' : 'none',
                      backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                      color: active ? 'var(--fg-primary)' : 'var(--fg-muted)',
                    }}
                  >
                    {isJa ? f.ja : f.en}
                  </button>
                );
              })}
            </div>

            {/* Compact Search Input */}
            <div className="relative flex items-center">
              <Search
                className="w-3 h-3 absolute left-2 pointer-events-none"
                style={{ color: 'var(--fg-muted)' }}
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={tx('Filter req, tenant, model, path...', 'ID・テナント・モデル・パス検索...')}
                aria-label={tx('Filter audit events', '監査イベント検索')}
                className="pl-6 pr-2 w-[170px] sm:w-[210px]"
                style={{
                  height: '22px',
                  borderRadius: 'var(--radius-xs)',
                  backgroundColor: 'var(--bg-control)',
                  color: 'var(--fg-primary)',
                  border: '1px solid var(--border-control)',
                  fontSize: 'var(--text-xs)',
                }}
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span
              className="hidden xl:inline-flex items-center gap-1"
              style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
            >
              <kbd className="ui-kbd">↑↓</kbd>
              <span>{tx('Select', '行移動')}</span>
              <kbd className="ui-kbd">Esc</kbd>
              <span>{tx('Close Dock', '閉じる')}</span>
            </span>

            {/* Bottom Inspector Dock Toggle Button */}
            <button
              type="button"
              disabled={!selectedEvent}
              onClick={() => setDockOpen((prev) => !prev)}
              aria-expanded={dockOpen}
              className="px-2 inline-flex items-center gap-1 cursor-pointer font-medium hover:bg-[var(--bg-control-hover)] disabled:opacity-45 disabled:cursor-not-allowed"
              style={{
                height: '24px',
                borderRadius: 'var(--radius-xs)',
                fontSize: 'var(--text-xs)',
                backgroundColor: dockOpen ? 'var(--bg-subtle)' : 'var(--bg-control)',
                color: 'var(--fg-primary)',
                border: '1px solid var(--border-control)',
              }}
            >
              {dockOpen ? (
                <ChevronDown className="w-3 h-3 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronUp className="w-3 h-3 shrink-0" aria-hidden="true" />
              )}
              <span>{tx('Inspector Dock', '下部インスペクタ')}</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('audit')}
              className="px-2 inline-flex items-center gap-1 cursor-pointer font-medium hover:bg-[var(--bg-control-hover)]"
              style={{
                height: '24px',
                borderRadius: 'var(--radius-xs)',
                fontSize: 'var(--text-xs)',
                backgroundColor: 'var(--bg-control)',
                color: 'var(--fg-secondary)',
                border: '1px solid var(--border-control)',
              }}
            >
              <span>{tx('Full Ledger', '全件監査')}</span>
              <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Independent Vertical-Scroll Audit Stream Table */}
        <div
          data-state={auditPaneState}
          className="flex-1 min-h-[180px] lg:min-h-0 overflow-auto"
          style={{ backgroundColor: 'var(--bg-canvas)' }}
        >
          {auditPaneState === 'loading' && (
            <div
              className="h-full min-h-[160px] px-4 flex items-center justify-center gap-2 select-none"
              style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}
            >
              <span className="ui-dot ui-dot-neutral" aria-hidden="true" />
              <span>{tx('Loading live audit stream...', '監査ストリームを読込中...')}</span>
            </div>
          )}

          {auditPaneState === 'error' && (
            <div className="h-full min-h-[160px] px-4 flex flex-col items-center justify-center gap-2 text-center">
              <div className="flex items-center gap-2">
                <span className="ui-dot ui-dot-danger" aria-hidden="true" />
                <span style={{ fontSize: 'var(--text-sm)', color: 'var(--danger-fg)', fontWeight: 500 }}>
                  {tx('Audit stream failed to load:', '監査ストリームの取得に失敗:')}
                </span>
                <span className="font-code" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)' }}>
                  {error}
                </span>
              </div>
              <button
                type="button"
                onClick={onRefresh}
                className="px-2.5 cursor-pointer font-medium hover:bg-[var(--bg-control-hover)]"
                style={{
                  height: 'var(--control-h-sm)',
                  borderRadius: 'var(--radius-xs)',
                  fontSize: 'var(--text-xs)',
                  backgroundColor: 'var(--bg-control)',
                  color: 'var(--fg-primary)',
                  border: '1px solid var(--border-control)',
                }}
              >
                {tx('Retry', '再試行')}
              </button>
            </div>
          )}

          {auditPaneState === 'empty' && (
            <div className="h-full min-h-[160px] px-4 flex flex-col items-center justify-center gap-2 text-center select-none">
              <div
                className="flex items-center gap-2"
                style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}
              >
                <span className="ui-dot ui-dot-neutral" aria-hidden="true" />
                <span>
                  {recentEvents.length === 0
                    ? tx(
                        'No audit events captured yet. Run a scenario in Playground to inspect live traffic.',
                        '監査イベントがまだ記録されていません。Playgroundでシナリオを実行してください。',
                      )
                    : tx(
                        'No events match the active filter criteria.',
                        '現在の絞り込み条件に一致するイベントがありません。',
                      )}
                </span>
              </div>
              {recentEvents.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setAuditFilter('all');
                    setSearchQuery('');
                  }}
                  className="px-2.5 cursor-pointer font-medium hover:bg-[var(--bg-control-hover)]"
                  style={{
                    height: 'var(--control-h-sm)',
                    borderRadius: 'var(--radius-xs)',
                    fontSize: 'var(--text-xs)',
                    backgroundColor: 'var(--bg-control)',
                    color: 'var(--fg-primary)',
                    border: '1px solid var(--border-control)',
                  }}
                >
                  {tx('Reset Filters', 'フィルタを解除')}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onNavigate('playground')}
                  className="px-2.5 cursor-pointer font-medium hover:bg-[var(--bg-control-hover)]"
                  style={{
                    height: 'var(--control-h-sm)',
                    borderRadius: 'var(--radius-xs)',
                    fontSize: 'var(--text-xs)',
                    backgroundColor: 'var(--bg-control)',
                    color: 'var(--fg-primary)',
                    border: '1px solid var(--border-control)',
                  }}
                >
                  {tx('Open Playground', 'Playgroundを開く')}
                </button>
              )}
            </div>
          )}

          {auditPaneState === 'content' && (
            <table className="w-full border-collapse" style={{ fontSize: 'var(--text-sm)' }}>
              <thead className="sticky top-0 z-10 select-none">
                <tr
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderBottom: '1px solid var(--border-default)',
                    color: 'var(--fg-muted)',
                    fontSize: 'var(--text-xs)',
                  }}
                >
                  <th className="h-[26px] px-3 text-left font-medium whitespace-nowrap">
                    {tx('Time', '時刻')}
                  </th>
                  <th className="h-[26px] px-2.5 text-left font-medium whitespace-nowrap">
                    {tx('Status', '判定')}
                  </th>
                  <th className="h-[26px] px-2.5 text-left font-medium whitespace-nowrap">
                    Request ID
                  </th>
                  <th className="h-[26px] px-2.5 text-left font-medium whitespace-nowrap">
                    {tx('Principal', 'テナント / ロール')}
                  </th>
                  <th className="h-[26px] px-2.5 text-left font-medium whitespace-nowrap">
                    {tx('Endpoint', 'エンドポイント')}
                  </th>
                  <th className="h-[26px] px-2.5 text-left font-medium whitespace-nowrap">
                    {tx('Model', 'モデル')}
                  </th>
                  <th className="h-[26px] px-2 text-right font-medium whitespace-nowrap">
                    DLP
                  </th>
                  <th className="h-[26px] px-2.5 text-right font-medium whitespace-nowrap">
                    {tx('Tokens', 'Tokens')}
                  </th>
                  <th className="h-[26px] px-2.5 text-right font-medium whitespace-nowrap">
                    {tx('Cost', 'コスト')}
                  </th>
                  <th className="h-[26px] px-3 text-right font-medium whitespace-nowrap">
                    {tx('Latency', '遅延')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredEvents.map((ev, idx) => {
                  const isSelected = Boolean(selectedEvent && selectedEvent.id === ev.id && dockOpen);
                  const verdict = resolveVerdictMeta(ev.action, ev.status_code);
                  const dlpHits =
                    ev.dlp_findings?.reduce((sum, item) => sum + item.count, 0) ?? 0;
                  const evJpy = ev.cost_jpy ?? ev.cost_usd * effectiveRate;
                  const reqDisplay = (ev.request_id || ev.id).slice(0, 14);

                  return (
                    <tr
                      key={ev.id}
                      className="relative h-[30px] hover:bg-[var(--bg-row-hover)]"
                      style={{
                        backgroundColor: isSelected ? 'var(--bg-row-selected)' : undefined,
                        borderBottom: '1px solid var(--border-subtle)',
                      }}
                    >
                      <td
                        className="px-3 whitespace-nowrap"
                        style={{
                          borderLeft: isSelected
                            ? '2px solid var(--accent-solid)'
                            : '2px solid transparent',
                        }}
                      >
                        <button
                          ref={(el) => {
                            rowButtonRefs.current[idx] = el;
                          }}
                          type="button"
                          onClick={() => handleRowToggle(ev)}
                          onKeyDown={(e) => handleRowKeyDown(e, idx)}
                          aria-expanded={isSelected}
                          aria-label={`${tx('Inspect request', 'リクエストを検査')} ${ev.request_id || ev.id}`}
                          className="font-code text-left cursor-pointer after:content-[''] after:absolute after:inset-0"
                          style={{ color: 'var(--fg-muted)' }}
                        >
                          {formatTimeShort(ev.timestamp)}
                        </button>
                      </td>

                      <td className="px-2.5 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5">
                          <span className={`ui-dot ${verdict.dotVariant}`} aria-hidden="true" />
                          <span
                            className="tabular-nums"
                            style={{
                              color:
                                verdict.tone === 'danger'
                                  ? 'var(--danger-fg)'
                                  : verdict.tone === 'warning'
                                    ? 'var(--warning-fg)'
                                    : 'var(--fg-primary)',
                            }}
                          >
                            {isJa ? verdict.jaLabel : verdict.enLabel}
                          </span>
                        </span>
                      </td>

                      <td
                        className="px-2.5 font-code whitespace-nowrap"
                        style={{ color: 'var(--fg-secondary)' }}
                      >
                        {reqDisplay}
                      </td>

                      <td className="px-2.5 whitespace-nowrap max-w-[180px] truncate">
                        <span style={{ color: 'var(--fg-primary)' }}>
                          {ev.tenant_id || 'default'}
                        </span>
                        <span className="mx-1" style={{ color: 'var(--fg-muted)' }}>
                          ·
                        </span>
                        <span style={{ color: 'var(--fg-muted)' }}>{ev.role || 'user'}</span>
                      </td>

                      <td
                        className="px-2.5 font-code max-w-[230px] truncate"
                        style={{ color: 'var(--fg-primary)' }}
                      >
                        <span className="mr-1.5" style={{ color: 'var(--fg-muted)' }}>
                          {ev.method}
                        </span>
                        <span>{ev.path}</span>
                      </td>

                      <td
                        className="px-2.5 max-w-[140px] truncate"
                        style={{ color: 'var(--fg-secondary)' }}
                      >
                        {ev.model || '—'}
                      </td>

                      <td className="px-2 text-right tabular-nums whitespace-nowrap">
                        <span
                          style={{
                            color:
                              ev.action === 'dlp_blocked'
                                ? 'var(--danger-fg)'
                                : dlpHits > 0
                                  ? 'var(--warning-fg)'
                                  : 'var(--fg-disabled)',
                            fontWeight: dlpHits > 0 || ev.action === 'dlp_blocked' ? 500 : 400,
                          }}
                        >
                          {formatNumber(dlpHits)}
                        </span>
                      </td>

                      <td
                        className="px-2.5 text-right tabular-nums whitespace-nowrap"
                        style={{ color: 'var(--fg-primary)' }}
                      >
                        {formatNumber(ev.total_tokens)}
                      </td>

                      <td className="px-2.5 text-right tabular-nums whitespace-nowrap">
                        <span style={{ color: 'var(--fg-primary)' }}>
                          {formatUSD(ev.cost_usd)}
                        </span>
                        <span
                          className="ml-1"
                          style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
                        >
                          {formatJPY(evJpy)}
                        </span>
                      </td>

                      <td
                        className="px-3 text-right tabular-nums whitespace-nowrap"
                        style={{
                          color:
                            ev.latency_ms >= 1500
                              ? 'var(--danger-fg)'
                              : ev.latency_ms >= 600
                                ? 'var(--warning-fg)'
                                : 'var(--fg-secondary)',
                        }}
                      >
                        {formatShortMs(ev.latency_ms)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Collapsible Bottom Inspector Dock (~110px on Desktop, --bg-inset, 1px hairline top) */}
        {dockOpen && selectedEvent && (
          <aside
            aria-label={tx('Selected Request Inspector Dock', '選択リクエスト下部インスペクタ')}
            className="w-full lg:h-[110px] shrink-0 flex flex-col"
            style={{
              backgroundColor: 'var(--bg-inset)',
              borderTop: '1px solid var(--border-default)',
            }}
          >
            {/* 28px Dock Header: Request ID, Principal, DLP Summary, and Open Full Inspector button */}
            <div
              className="min-h-[28px] lg:h-[28px] px-3 py-1 lg:py-0 flex flex-wrap items-center justify-between gap-2 shrink-0"
              style={{ borderBottom: '1px solid var(--border-default)' }}
            >
              <div
                className="flex flex-wrap items-center gap-2 min-w-0"
                style={{ fontSize: 'var(--text-sm)' }}
              >
                {(() => {
                  const v = resolveVerdictMeta(selectedEvent.action, selectedEvent.status_code);
                  const findingRules =
                    selectedEvent.dlp_findings
                      ?.map((f) => `${f.rule_name}×${f.count}`)
                      .join(', ') ?? '';

                  return (
                    <>
                      <span className="inline-flex items-center gap-1.5 select-none">
                        <span className={`ui-dot ${v.dotVariant}`} aria-hidden="true" />
                        <span className="font-medium" style={{ color: 'var(--fg-primary)' }}>
                          {isJa ? v.jaLabel : v.enLabel}
                        </span>
                      </span>
                      <span aria-hidden="true" style={{ color: 'var(--fg-muted)' }}>
                        ·
                      </span>
                      <span className="select-none" style={{ color: 'var(--fg-muted)' }}>
                        Request ID:
                      </span>
                      <span
                        className="font-code select-text"
                        style={{ color: 'var(--fg-primary)' }}
                      >
                        {selectedEvent.request_id || selectedEvent.id}
                      </span>
                      <span aria-hidden="true" style={{ color: 'var(--fg-muted)' }}>
                        ·
                      </span>
                      <span className="select-none" style={{ color: 'var(--fg-muted)' }}>
                        {tx('Principal:', '主体:')}
                      </span>
                      <span className="truncate" style={{ color: 'var(--fg-secondary)' }}>
                        {selectedEvent.tenant_id || 'default'} / {selectedEvent.user_id || 'anon'} (
                        {selectedEvent.role || 'user'} · {selectedEvent.auth_method || 'api_key'})
                      </span>
                      {findingRules && (
                        <>
                          <span aria-hidden="true" style={{ color: 'var(--fg-muted)' }}>
                            ·
                          </span>
                          <span style={{ color: 'var(--warning-fg)', fontWeight: 500 }}>
                            DLP: {findingRules}
                          </span>
                        </>
                      )}
                      {selectedEvent.block_reason && (
                        <>
                          <span aria-hidden="true" style={{ color: 'var(--fg-muted)' }}>
                            ·
                          </span>
                          <span style={{ color: 'var(--danger-fg)', fontWeight: 500 }}>
                            {selectedEvent.block_reason}
                          </span>
                        </>
                      )}
                    </>
                  );
                })()}
              </div>

              <div className="flex items-center gap-1.5 shrink-0 select-none">
                <button
                  type="button"
                  onClick={() => {
                    onInspectEvent(selectedEvent);
                    onNavigate('audit');
                  }}
                  className="px-2.5 inline-flex items-center gap-1.5 cursor-pointer font-medium hover:bg-[var(--bg-control-hover)]"
                  style={{
                    height: '22px',
                    borderRadius: 'var(--radius-xs)',
                    fontSize: 'var(--text-xs)',
                    backgroundColor: 'var(--bg-control)',
                    color: 'var(--fg-primary)',
                    border: '1px solid var(--border-control)',
                  }}
                >
                  <span>{tx('Open Full Inspector', '詳細インスペクタを開く')}</span>
                  <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  onClick={() => setDockOpen(false)}
                  aria-label={tx('Close Inspector Dock', '下部インスペクタを閉じる')}
                  className="px-1.5 inline-flex items-center justify-center cursor-pointer hover:bg-[var(--bg-control-hover)]"
                  style={{
                    height: '22px',
                    borderRadius: 'var(--radius-xs)',
                    backgroundColor: 'transparent',
                    color: 'var(--fg-muted)',
                    border: '1px solid transparent',
                  }}
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* DLP Before / After Payload Diff Split (81px on Desktop) */}
            <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-2">
              <div
                className="px-3 py-1.5 min-w-0 overflow-y-auto border-b lg:border-b-0 lg:border-r"
                style={{ borderColor: 'var(--border-default)' }}
              >
                <div
                  className="flex items-center justify-between select-none mb-0.5"
                  style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
                >
                  <span className="font-medium">
                    {tx('Original Preview (Pre-DLP)', 'DLPマスク前プレビュー')}
                  </span>
                  <span className="font-code">{selectedEvent.client_ip || '127.0.0.1'}</span>
                </div>
                <div
                  className="font-code select-text line-clamp-2 break-all"
                  style={{
                    fontSize: 'var(--text-xs)',
                    lineHeight: '1.15rem',
                    color: 'var(--fg-secondary)',
                  }}
                >
                  {renderInstrumentPayload(
                    selectedEvent.original_preview,
                    tx('(no raw preview recorded)', '(マスク前プレビューなし)'),
                  )}
                </div>
              </div>

              <div className="px-3 py-1.5 min-w-0 overflow-y-auto">
                <div
                  className="flex items-center justify-between select-none mb-0.5"
                  style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}
                >
                  <span className="font-medium">
                    {tx('Forwarded / Redacted Preview', 'DLPマスク後・転送プレビュー')}
                  </span>
                  <span className="tabular-nums">
                    {formatNumber(selectedEvent.prompt_tokens)} →{' '}
                    {formatNumber(selectedEvent.completion_tokens)} tok
                  </span>
                </div>
                <div
                  className="font-code select-text line-clamp-2 break-all"
                  style={{
                    fontSize: 'var(--text-xs)',
                    lineHeight: '1.15rem',
                    color: 'var(--fg-primary)',
                  }}
                >
                  {renderInstrumentPayload(
                    selectedEvent.redacted_preview ?? selectedEvent.original_preview,
                    tx('(no forwarded preview recorded)', '(転送プレビューなし)'),
                  )}
                </div>
              </div>
            </div>
          </aside>
        )}
      </section>
    </div>
  );
};
