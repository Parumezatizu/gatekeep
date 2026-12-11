import React, { useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import {
  Activity,
  AlertOctagon,
  ArrowUpRight,
  Coins,
  EyeOff,
  Gauge,
  Layers,
  Lock,
  Play,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import type { AuditEvent, DashboardStats, HealthResponse, TabId } from '../types';
import { EChart } from './EChart';
import { useI18n } from '../i18n';
import {
  formatCompactTokens,
  formatJPY,
  formatLatency,
  formatNumber,
  formatTimeShort,
  formatUSD,
  getActionBadge,
} from '../utils/format';

interface OverviewTabProps {
  stats: DashboardStats | null;
  health: HealthResponse | null;
  recentEvents: AuditEvent[];
  wsConnected: boolean;
  onNavigate: (tab: TabId) => void;
  onInspectEvent: (ev: AuditEvent) => void;
}

const MODEL_COLORS = [
  '#10b981',
  '#06b6d4',
  '#6366f1',
  '#f59e0b',
  '#ec4899',
  '#8b5cf6',
  '#14b8a6',
];

export const OverviewTab: React.FC<OverviewTabProps> = ({
  stats,
  health,
  recentEvents,
  wsConnected,
  onNavigate,
  onInspectEvent,
}) => {
  const { lang, t } = useI18n();

  const totalReqs = stats?.total_requests ?? 0;
  const allowedReqs = stats?.allowed_requests ?? 0;
  const blockedReqs = stats?.blocked_requests ?? 0;
  const dlpRedacted = stats?.dlp_redacted_count ?? 0;
  const dlpBlocked = stats?.dlp_blocked_count ?? 0;
  const dlpTotal = dlpRedacted + dlpBlocked;
  const breakerStops = stats?.breaker_tripped_count ?? 0;
  const rbacDenied = stats?.rbac_denied_count ?? 0;
  const quotaExceeded = stats?.quota_exceeded_count ?? 0;
  const authFailed = stats?.auth_failed_count ?? 0;
  const rbacQuotaTotal = rbacDenied + quotaExceeded;
  const allowRate = totalReqs > 0 ? ((allowedReqs / totalReqs) * 100).toFixed(1) : '100.0';

  const timelineOption = useMemo<EChartsOption>(() => {
    const rawSeries = stats?.timeseries ?? [];
    const fallbackBuckets = () => {
      const now = new Date();
      return Array.from({ length: 8 }, (_, idx) => {
        const d = new Date(now.getTime() - (7 - idx) * 60_000);
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        return {
          bucket: `${hh}:${mm}`,
          requests: 0,
          blocked_requests: 0,
          dlp_redacted: 0,
          tokens: 0,
          cost_usd: 0,
          cost_jpy: 0,
          avg_latency_ms: 0,
        };
      });
    };

    const points = rawSeries.length > 0 ? rawSeries : fallbackBuckets();
    const buckets = points.map((p) => p.bucket);
    const allowedData = points.map((p) =>
      Math.max(0, (p.requests ?? 0) - (p.blocked_requests ?? 0))
    );
    const dlpData = points.map((p) => p.dlp_redacted ?? 0);
    const blockedData = points.map((p) => p.blocked_requests ?? 0);
    const tokenData = points.map((p) => p.tokens ?? 0);

    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        renderMode: 'richText',
        backgroundColor: '#0f172a',
        borderColor: '#334155',
        borderWidth: 1,
        textStyle: { color: '#f1f5f9', fontSize: 12 },
      },
      legend: {
        top: 0,
        right: 8,
        itemWidth: 12,
        itemHeight: 8,
        textStyle: { color: '#94a3b8', fontSize: 11 },
      },
      grid: {
        top: 38,
        left: 44,
        right: 54,
        bottom: 26,
      },
      xAxis: {
        type: 'category',
        data: buckets,
        axisLine: { lineStyle: { color: '#1e293b' } },
        axisLabel: { color: '#94a3b8', fontSize: 11, fontFamily: 'monospace' },
        axisTick: { show: false },
      },
      yAxis: [
        {
          type: 'value',
          name: t('Reqs', 'リクエスト'),
          nameTextStyle: { color: '#64748b', fontSize: 11 },
          minInterval: 1,
          splitLine: { lineStyle: { color: '#1e293b', type: 'dashed' } },
          axisLabel: { color: '#94a3b8', fontSize: 11, fontFamily: 'monospace' },
        },
        {
          type: 'value',
          name: t('Tokens', 'トークン'),
          nameTextStyle: { color: '#06b6d4', fontSize: 11 },
          splitLine: { show: false },
          axisLabel: { color: '#22d3ee', fontSize: 11, fontFamily: 'monospace' },
        },
      ],
      series: [
        {
          name: t('Allowed Requests', '許可リクエスト'),
          type: 'line',
          smooth: 0.35,
          symbol: 'circle',
          symbolSize: 6,
          yAxisIndex: 0,
          itemStyle: { color: '#10b981' },
          lineStyle: { width: 2.5, color: '#10b981' },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(16, 185, 129, 0.28)' },
                { offset: 1, color: 'rgba(16, 185, 129, 0.01)' },
              ],
            },
          },
          data: allowedData,
        },
        {
          name: t('DLP Redacted', 'DLP 自動マスク'),
          type: 'bar',
          barMaxWidth: 16,
          yAxisIndex: 0,
          itemStyle: {
            color: '#f59e0b',
            borderRadius: [3, 3, 0, 0],
          },
          data: dlpData,
        },
        {
          name: t('Blocked (4xx/429)', '遮断 (4xx/429)'),
          type: 'bar',
          barMaxWidth: 16,
          yAxisIndex: 0,
          itemStyle: {
            color: '#f43f5e',
            borderRadius: [3, 3, 0, 0],
          },
          data: blockedData,
        },
        {
          name: t('Consumed Tokens', '消費トークン'),
          type: 'line',
          smooth: 0.35,
          symbol: 'diamond',
          symbolSize: 5,
          yAxisIndex: 1,
          itemStyle: { color: '#06b6d4' },
          lineStyle: { width: 2, type: 'dashed', color: '#06b6d4' },
          data: tokenData,
        },
      ],
    };
  }, [stats?.timeseries, t]);

  const modelDonutOption = useMemo<EChartsOption>(() => {
    const breakdown = stats?.model_breakdown ?? [];
    const hasData = breakdown.length > 0 && breakdown.some((m) => m.tokens > 0 || m.requests > 0);

    const pieData = hasData
      ? breakdown.map((m, idx) => ({
          name: m.model || 'unknown',
          value: m.tokens > 0 ? m.tokens : m.requests,
          itemStyle: { color: MODEL_COLORS[idx % MODEL_COLORS.length] },
        }))
      : [
          {
            name: t('Awaiting Traffic', 'トラフィック待機中'),
            value: 1,
            itemStyle: { color: '#1e293b' },
          },
        ];

    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'item',
        renderMode: 'richText',
        backgroundColor: '#0f172a',
        borderColor: '#334155',
        borderWidth: 1,
        textStyle: { color: '#f1f5f9', fontSize: 12 },
      },
      legend: {
        bottom: 0,
        left: 'center',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: '#94a3b8', fontSize: 11, fontFamily: 'monospace' },
      },
      series: [
        {
          name: t('Model Share', 'モデル配分'),
          type: 'pie',
          radius: ['52%', '76%'],
          center: ['50%', '44%'],
          avoidLabelOverlap: true,
          itemStyle: {
            borderColor: '#0f172a',
            borderWidth: 2,
            borderRadius: 4,
          },
          label: {
            show: hasData,
            color: '#cbd5e1',
            fontSize: 11,
            fontFamily: 'monospace',
            formatter: '{b}\n{d}%',
          },
          data: pieData,
        },
      ],
    };
  }, [stats?.model_breakdown, t]);

  return (
    <div className="space-y-5">
      {/* Defense-in-Depth Pipeline Operational Banner */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-lg shadow-black/20">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" />
            {t('8-Stage Guardrail Pipeline Active', '8段階ガードレール・パイプライン稼働中')}
          </span>
          <div className="hidden xl:flex items-center gap-1.5 text-slate-400 font-mono text-[11px]">
            <span className="px-2 py-0.5 rounded bg-slate-800/90 text-slate-300 border border-slate-700/70">
              1.HeaderSanitize
            </span>
            <span>→</span>
            <span className="px-2 py-0.5 rounded bg-slate-800/90 text-slate-300 border border-slate-700/70">
              2.Auth(SHA256/OIDC)
            </span>
            <span>→</span>
            <span className="px-2 py-0.5 rounded bg-slate-800/90 text-cyan-300 border border-cyan-500/30">
              3.RBAC+RPM
            </span>
            <span>→</span>
            <span className="px-2 py-0.5 rounded bg-slate-800/90 text-rose-300 border border-rose-500/30">
              4.LoopBreaker
            </span>
            <span>→</span>
            <span className="px-2 py-0.5 rounded bg-slate-800/90 text-amber-300 border border-amber-500/30">
              5.DLP:{health?.dlp_mode ?? 'redact'}
            </span>
            <span>→</span>
            <span className="px-2 py-0.5 rounded bg-slate-800/90 text-indigo-300 border border-indigo-500/30">
              6.Quota(USD/JPY)
            </span>
            <span>→</span>
            <span className="px-2 py-0.5 rounded bg-slate-800/90 text-emerald-300 border border-emerald-500/30">
              7.Proxy(SSE/WS)
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('playground')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-500/40 text-xs font-semibold transition cursor-pointer"
        >
          <Play className="w-3.5 h-3.5 fill-current" />
          {t('Launch Live Proxy Verification Lab', 'ライブ検証ラボ (Playground) を実行')}
          <ArrowUpRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 6 High-Impact KPI Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-6 gap-3.5">
        {/* KPI 1: Total Proxied Requests */}
        <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 flex flex-col justify-between hover:border-slate-700 transition">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">
              {t('Total Proxied Requests', '総プロキシ処理リクエスト')}
            </span>
            <span className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
              <Activity className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-2.5">
            <div className="text-2xl font-bold font-mono text-slate-50 tracking-tight">
              {formatNumber(totalReqs)}
            </div>
            <div className="mt-2 w-full h-1.5 bg-slate-800 rounded-full overflow-hidden flex">
              <div
                className="bg-emerald-400 h-full transition-all duration-300"
                style={{ width: `${totalReqs > 0 ? (allowedReqs / totalReqs) * 100 : 100}%` }}
              />
              <div
                className="bg-rose-500 h-full transition-all duration-300"
                style={{ width: `${totalReqs > 0 ? (blockedReqs / totalReqs) * 100 : 0}%` }}
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[11px] font-mono">
              <span className="text-emerald-400">
                {formatNumber(allowedReqs)} {t('Allowed', '許可')} ({allowRate}%)
              </span>
              <span className="text-rose-400">
                {formatNumber(blockedReqs)} {t('Blocked', '遮断')}
              </span>
            </div>
          </div>
        </div>

        {/* KPI 2: Consumed Tokens & Estimated Cost */}
        <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 flex flex-col justify-between hover:border-slate-700 transition">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">
              {t('Consumed Tokens & Cost', '消費トークン・推定コスト')}
            </span>
            <span className="p-1.5 rounded-lg bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">
              <Coins className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-2.5">
            <div className="text-xl font-bold font-mono text-cyan-300 tracking-tight">
              {formatUSD(stats?.total_cost_usd)} <span className="text-xs text-slate-400">USD</span>
            </div>
            <div className="mt-0.5 text-sm font-mono font-semibold text-slate-200">
              {formatJPY(stats?.total_cost_jpy)} <span className="text-[11px] text-slate-400">JPY</span>
            </div>
            <div className="mt-1.5 text-[11px] font-mono text-slate-400 flex items-center justify-between">
              <span>{t('Tokens', '総トークン')}:</span>
              <span className="text-slate-200 font-semibold">
                {formatNumber(stats?.total_tokens)} ({formatCompactTokens(stats?.total_tokens)})
              </span>
            </div>
          </div>
        </div>

        {/* KPI 3: DLP Auto-Masked Secrets & PII */}
        <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 flex flex-col justify-between hover:border-slate-700 transition">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">
              {t('DLP Secrets & PII Guard', 'DLP 機密・個人情報保護')}
            </span>
            <span className="p-1.5 rounded-lg bg-amber-500/10 text-amber-400 border border-amber-500/20">
              <EyeOff className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-2.5">
            <div className="text-2xl font-bold font-mono text-amber-300 tracking-tight">
              {formatNumber(dlpTotal)}
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px] font-mono">
              <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                {t('Masked', 'マスク')}: {formatNumber(dlpRedacted)}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
                {t('Blocked', '遮断')}: {formatNumber(dlpBlocked)}
              </span>
            </div>
          </div>
        </div>

        {/* KPI 4: Runaway Agent Stops */}
        <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 flex flex-col justify-between hover:border-slate-700 transition">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">
              {t('Runaway Agent Stops', 'AI暴走ループ遮断回数')}
            </span>
            <span className="p-1.5 rounded-lg bg-rose-500/10 text-rose-400 border border-rose-500/20">
              <AlertOctagon className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-2.5">
            <div className="text-2xl font-bold font-mono text-rose-300 tracking-tight">
              {formatNumber(breakerStops)}
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px] font-mono text-slate-400">
              <span>{t('Circuit Breaker', 'サーキットブレーカー')}</span>
              <span className="text-emerald-400 font-semibold">
                {health?.breaker_enabled !== false ? 'ARMED' : 'OFF'}
              </span>
            </div>
          </div>
        </div>

        {/* KPI 5: RBAC & Quota Blocks */}
        <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 flex flex-col justify-between hover:border-slate-700 transition">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">
              {t('RBAC & Quota Blocks', 'RBAC権限・予算超過遮断')}
            </span>
            <span className="p-1.5 rounded-lg bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">
              <Lock className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-2.5">
            <div className="text-2xl font-bold font-mono text-indigo-300 tracking-tight">
              {formatNumber(rbacQuotaTotal)}
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px] font-mono">
              <span className="text-purple-300">403 RBAC: {formatNumber(rbacDenied)}</span>
              <span className="text-orange-300">429 Quota: {formatNumber(quotaExceeded)}</span>
            </div>
            {authFailed > 0 && (
              <div className="mt-1 text-[10px] font-mono text-red-400">
                401 Auth Failed: {formatNumber(authFailed)}
              </div>
            )}
          </div>
        </div>

        {/* KPI 6: Proxy Latency */}
        <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 flex flex-col justify-between hover:border-slate-700 transition">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">
              {t('Proxy Overhead & Latency', 'プロキシ応答レイテンシ')}
            </span>
            <span className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
              <Gauge className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-2.5">
            <div className="text-2xl font-bold font-mono text-emerald-300 tracking-tight">
              {formatLatency(stats?.avg_latency_ms)}
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px] font-mono text-slate-400">
              <span>AVG</span>
              <span className="text-slate-200">
                P95: <strong className="text-cyan-300">{formatLatency(stats?.p95_latency_ms)}</strong>
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ECharts Row: Traffic/Guardrails Timeline + Model Token/Cost Distribution */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Chart 1: Traffic, Guardrail Interventions & Cost Timeline */}
        <div className="xl:col-span-7 bg-slate-900/80 border border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Zap className="w-4 h-4 text-emerald-400" />
                {t(
                  'Traffic, Guardrail Interventions & Token Timeline',
                  'トラフィック・ガードレール介入・消費トークン推移'
                )}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {t(
                  'Real-time dual-axis telemetry across allowed requests, in-flight DLP redactions, and 4xx/429 blocks',
                  '許可リクエスト・DLP自動マスク・4xx/429遮断およびトークン消費量のリアルタイム二軸推移'
                )}
              </p>
            </div>
            <span className="px-2 py-1 rounded bg-slate-800 text-[11px] font-mono text-slate-300 border border-slate-700">
              FX ¥{(stats?.usd_to_jpy ?? 152).toFixed(1)}/$
            </span>
          </div>
          <EChart option={timelineOption} height={285} />
        </div>

        {/* Chart 2: LLM Model Token & Cost Distribution */}
        <div className="xl:col-span-5 bg-slate-900/80 border border-slate-800 rounded-xl p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between mb-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Layers className="w-4 h-4 text-cyan-400" />
                {t(
                  'LLM Model Token & Cost Distribution',
                  'LLMモデル別トークン・コスト配分'
                )}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {t(
                  'Per-model token consumption and dual-currency USD/JPY attribution',
                  'モデル別のリクエスト数・トークン量・USD/JPYコスト内訳'
                )}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
            <div className="md:col-span-6">
              <EChart option={modelDonutOption} height={215} />
            </div>
            <div className="md:col-span-6 max-h-[215px] overflow-y-auto pr-1">
              {(stats?.model_breakdown ?? []).length === 0 ? (
                <div className="text-xs text-slate-500 border border-dashed border-slate-800 rounded-lg p-4 text-center">
                  {t(
                    'No model usage recorded yet. Run a Playground scenario to populate live telemetry.',
                    'まだモデル利用履歴がありません。Playgroundでシナリオを実行すると即座に反映されます。'
                  )}
                </div>
              ) : (
                <table className="w-full text-xs font-mono">
                  <thead>
                    <tr className="text-slate-400 border-b border-slate-800 text-left">
                      <th className="pb-1.5 font-medium">{t('Model', 'モデル')}</th>
                      <th className="pb-1.5 font-medium text-right">{t('Tokens', 'トークン')}</th>
                      <th className="pb-1.5 font-medium text-right">{t('Cost', 'コスト')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {(stats?.model_breakdown ?? []).map((m, idx) => (
                      <tr key={m.model || idx} className="text-slate-200">
                        <td className="py-1.5 pr-2 flex items-center gap-1.5 truncate max-w-[130px]">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: MODEL_COLORS[idx % MODEL_COLORS.length] }}
                          />
                          <span className="truncate">{m.model || 'n/a'}</span>
                        </td>
                        <td className="py-1.5 text-right text-slate-300">
                          {formatCompactTokens(m.tokens)}
                        </td>
                        <td className="py-1.5 text-right">
                          <div className="text-cyan-300">{formatUSD(m.cost_usd)}</div>
                          <div className="text-[10px] text-slate-400">{formatJPY(m.cost_jpy)}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Live Mini Ticker (Most Recent 6 WebSocket Audit Events) */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2.5">
            <span className="relative flex h-2.5 w-2.5">
              <span
                className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                  wsConnected ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              <span
                className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
                  wsConnected ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
            </span>
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-1.5">
              <Radio className="w-4 h-4 text-emerald-400" />
              {t(
                'Live WebSocket Security Event Ticker (Latest 6)',
                'ライブ WebSocket セキュリティ監査ティッカー (最新6件)'
              )}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('audit')}
            className="text-xs text-cyan-300 hover:text-cyan-200 font-medium inline-flex items-center gap-1 cursor-pointer"
          >
            {t('Open Full Live Audit & DLP Inspector', '監査ログ & DLPインスペクターを開く')}
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {recentEvents.length === 0 ? (
          <div className="border border-dashed border-slate-800 rounded-lg py-6 px-4 text-center text-xs text-slate-400">
            {t(
              'Listening on /admin/ws/events — fire live traffic in the Interactive Playground to watch events stream in <1ms!',
              '/admin/ws/events 接続完了 — Interactive Playground から実際のトラフィックを送信すると <1ms でここにリアルタイム表示されます。'
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-400 border-b border-slate-800 font-mono text-[11px]">
                  <th className="pb-2 pr-3">{t('Time', '時刻')}</th>
                  <th className="pb-2 pr-3">{t('Verdict', '判定')}</th>
                  <th className="pb-2 pr-3">{t('Tenant / Principal', 'テナント / ユーザー')}</th>
                  <th className="pb-2 pr-3">{t('Request', 'リクエスト')}</th>
                  <th className="pb-2 pr-3">{t('Model', 'モデル')}</th>
                  <th className="pb-2 pr-3 text-right">{t('Tokens / Cost', 'トークン / コスト')}</th>
                  <th className="pb-2 text-right">{t('Latency', '遅延')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono">
                {recentEvents.slice(0, 6).map((ev) => {
                  const badge = getActionBadge(ev.action);
                  const findingsCount = ev.dlp_findings?.reduce((acc, f) => acc + f.count, 0) ?? 0;
                  return (
                    <tr
                      key={ev.id || ev.request_id}
                      onClick={() => {
                        onInspectEvent(ev);
                        onNavigate('audit');
                      }}
                      className="hover:bg-slate-800/60 cursor-pointer transition text-slate-200"
                    >
                      <td className="py-2 pr-3 text-slate-400 whitespace-nowrap">
                        {formatTimeShort(ev.timestamp)}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] font-semibold ${badge.classes}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${badge.dotClass}`} />
                          {ev.status_code} · {lang === 'ja' ? badge.jaLabel : badge.label}
                        </span>
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        <span className="text-slate-100">{ev.tenant_id || '—'}</span>
                        <span className="text-slate-500 mx-1">/</span>
                        <span className="text-slate-400">{ev.user_id || 'anon'}</span>
                      </td>
                      <td className="py-2 pr-3 max-w-[260px] truncate">
                        <span className="text-cyan-300 font-semibold mr-1.5">{ev.method}</span>
                        <span className="text-slate-300">{ev.path}</span>
                        {findingsCount > 0 && (
                          <span className="ml-2 inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px]">
                            <ShieldAlert className="w-3 h-3" />
                            {findingsCount} DLP
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-3 text-slate-300 whitespace-nowrap">
                        {ev.model || '—'}
                      </td>
                      <td className="py-2 pr-3 text-right whitespace-nowrap">
                        <span className="text-slate-200">{formatNumber(ev.total_tokens)}</span>
                        <span className="text-slate-500 mx-1">·</span>
                        <span className="text-cyan-300">{formatUSD(ev.cost_usd)}</span>
                      </td>
                      <td className="py-2 text-right text-emerald-300 whitespace-nowrap">
                        {formatLatency(ev.latency_ms)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
