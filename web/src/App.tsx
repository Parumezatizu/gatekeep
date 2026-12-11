import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  FlaskConical,
  Hash,
  Info,
  Languages,
  LayoutDashboard,
  Lock,
  Radio,
  RefreshCw,
  ScrollText,
  Shield,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import { ApiError, api, connectAuditWebSocket } from './api';
import { I18nContext, type Lang } from './i18n';
import type {
  APIKeyRecord,
  AuditEvent,
  DashboardStats,
  HealthResponse,
  PoliciesResponse,
  TabId,
  TenantRecord,
  ToastMessage,
} from './types';
import { formatUptime } from './utils/format';
import { OverviewTab } from './components/OverviewTab';
import { TenantsQuotasTab } from './components/TenantsQuotasTab';
import { PoliciesGuardrailsTab } from './components/PoliciesGuardrailsTab';
import { LiveAuditTab } from './components/LiveAuditTab';
import { PlaygroundTab } from './components/PlaygroundTab';

const TABS: Array<{
  id: TabId;
  canonicalName: string;
  jaSub: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'overview',
    canonicalName: 'Overview',
    jaSub: 'リアルタイム概要',
    icon: <LayoutDashboard className="w-4 h-4" />,
  },
  {
    id: 'tenants',
    canonicalName: 'Tenants & Quotas',
    jaSub: 'テナント予算 & APIキー',
    icon: <Users className="w-4 h-4" />,
  },
  {
    id: 'policies',
    canonicalName: 'Policies & Guardrails',
    jaSub: 'ポリシー & YAML',
    icon: <SlidersHorizontal className="w-4 h-4" />,
  },
  {
    id: 'audit',
    canonicalName: 'Live Audit & DLP Inspector',
    jaSub: 'ライブ監査 & DLP',
    icon: <ScrollText className="w-4 h-4" />,
  },
  {
    id: 'playground',
    canonicalName: 'Interactive Playground',
    jaSub: '検証ラボ',
    icon: <FlaskConical className="w-4 h-4" />,
  },
];

export const App: React.FC = () => {
  const [lang, setLang] = useState<Lang>('en');
  const [activeTab, setActiveTab] = useState<TabId>('overview');

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [tenants, setTenants] = useState<TenantRecord[]>([]);
  const [usdToJpy, setUsdToJpy] = useState<number>(152.0);
  const [keys, setKeys] = useState<APIKeyRecord[]>([]);
  const [policies, setPolicies] = useState<PoliciesResponse | null>(null);
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [selectedAuditEvent, setSelectedAuditEvent] = useState<AuditEvent | null>(null);

  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [streamPaused, setStreamPaused] = useState<boolean>(false);
  const streamPausedRef = useRef<boolean>(false);
  const [pausedQueue, setPausedQueue] = useState<AuditEvent[]>([]);

  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // Optional Login Modal if admin_console_require_login is enabled
  const [authRequired, setAuthRequired] = useState<boolean>(false);
  const [loginUser, setLoginUser] = useState('admin');
  const [loginPass, setLoginPass] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  useEffect(() => {
    streamPausedRef.current = streamPaused;
  }, [streamPaused]);

  const addToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const refreshLiveTelemetry = useCallback(async () => {
    try {
      const [h, s, tn] = await Promise.all([
        api.getHealth(),
        api.getStats(),
        api.getTenants(),
      ]);
      setHealth(h);
      setStats(s);
      setTenants(tn.tenants);
      setUsdToJpy(tn.usd_to_jpy || s.usd_to_jpy || 152.0);
      setAuthRequired(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthRequired(true);
      }
    }
  }, []);

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      const [h, s, tn, ks, pol, aud] = await Promise.all([
        api.getHealth(),
        api.getStats(),
        api.getTenants(),
        api.getKeys(),
        api.getPolicies(),
        api.getAuditEvents({ limit: 120 }),
      ]);
      setHealth(h);
      setStats(s);
      setTenants(tn.tenants);
      setUsdToJpy(tn.usd_to_jpy || s.usd_to_jpy || 152.0);
      setKeys(ks);
      setPolicies(pol);
      setAuditEvents(aud.events);
      setAuthRequired(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthRequired(true);
      }
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // Periodic background health & stats sync every 12s
  useEffect(() => {
    const timer = window.setInterval(() => {
      void refreshLiveTelemetry();
    }, 12_000);
    return () => window.clearInterval(timer);
  }, [refreshLiveTelemetry]);

  // Real-time WebSocket stream connection (/admin/ws/events)
  const debounceTimerRef = useRef<number | null>(null);
  useEffect(() => {
    const disconnect = connectAuditWebSocket({
      onStatusChange: (connected) => {
        setWsConnected(connected);
      },
      onAuditEvent: (ev) => {
        if (streamPausedRef.current) {
          setPausedQueue((prev) => [ev, ...prev].slice(0, 200));
        } else {
          setAuditEvents((prev) => {
            const exists = prev.some(
              (item) =>
                (ev.id && item.id === ev.id) ||
                (ev.request_id && item.request_id === ev.request_id)
            );
            if (exists) return prev;
            return [ev, ...prev].slice(0, 250);
          });
        }

        // Debounced live refresh of KPIs, ECharts, and Tenant gauges
        if (debounceTimerRef.current !== null) {
          window.clearTimeout(debounceTimerRef.current);
        }
        debounceTimerRef.current = window.setTimeout(() => {
          debounceTimerRef.current = null;
          void refreshLiveTelemetry();
        }, 320);
      },
    });

    return () => {
      disconnect();
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
  }, [refreshLiveTelemetry]);

  const handleTogglePause = () => {
    if (streamPaused) {
      setAuditEvents((prev) => {
        const merged = [...pausedQueue, ...prev];
        const seen = new Set<string>();
        return merged
          .filter((item) => {
            const key = item.id || item.request_id;
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
          })
          .slice(0, 250);
      });
      setPausedQueue([]);
      setStreamPaused(false);
    } else {
      setStreamPaused(true);
    }
  };

  const handleConfigReloaded = async () => {
    await refreshAll();
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoggingIn(true);
    try {
      await api.loginAdmin(loginUser, loginPass);
      setAuthRequired(false);
      await refreshAll();
    } catch (err) {
      addToast({
        kind: 'error',
        title: 'Login Failed',
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoggingIn(false);
    }
  };

  const i18nValue = useMemo(
    () => ({
      lang,
      setLang,
      t: (en: string, ja: string) => (lang === 'ja' ? ja : en),
    }),
    [lang]
  );

  const proxyPortLabel = useMemo(() => {
    const listen = health?.proxy_listen || '0.0.0.0:8110';
    const idx = listen.lastIndexOf(':');
    return idx >= 0 ? listen.slice(idx) : ':8110';
  }, [health?.proxy_listen]);

  return (
    <I18nContext.Provider value={i18nValue}>
      <div className="min-h-screen bg-slate-950 text-slate-100 mission-grid-bg flex flex-col">
        {/* Top Mission Control Header */}
        <header className="sticky top-0 z-30 bg-slate-950/90 backdrop-blur-md border-b border-slate-800/90">
          <div className="max-w-[1520px] mx-auto px-4 sm:px-6">
            {/* Upper Row: Brand + Live Telemetry Badges + EN/JA Toggle */}
            <div className="py-3 flex flex-wrap items-center justify-between gap-3">
              {/* Brand */}
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center shadow-inner shadow-emerald-500/20">
                  <Shield className="w-5 h-5 text-emerald-400" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-base font-bold tracking-tight text-slate-50">
                      GateKeep
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 font-mono text-[10px] text-emerald-300">
                      v{health?.version || '1.0.0'}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {lang === 'ja'
                      ? 'セルフホストAI・ワークフロー統合セキュリティリバースプロキシ'
                      : 'Zero-Trust Security & Cost Governance Reverse Proxy for Self-Hosted AI & Workflows'}
                  </div>
                </div>
              </div>

              {/* Telemetry Status Strip & Controls */}
              <div className="flex flex-wrap items-center gap-2">
                {/* Proxy Active Badge */}
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 border border-emerald-500/30 text-xs font-mono text-emerald-300">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                  <Activity className="w-3.5 h-3.5" />
                  Proxy {proxyPortLabel} Active
                </span>

                {/* WebSocket Stream Status Badge */}
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 border text-xs font-mono ${
                    wsConnected
                      ? 'border-cyan-500/35 text-cyan-300'
                      : 'border-amber-500/35 text-amber-300'
                  }`}
                >
                  <Radio className="w-3.5 h-3.5" />
                  {wsConnected
                    ? 'WebSocket Live Stream Connected'
                    : 'WebSocket Reconnecting...'}
                </span>

                {/* Hot-Reload Config Hash Badge */}
                <span
                  className="hidden md:inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono text-slate-300"
                  title={
                    health?.uptime_seconds
                      ? `Uptime: ${formatUptime(health.uptime_seconds)}`
                      : 'Hot-Reload Config Hash'
                  }
                >
                  <Hash className="w-3.5 h-3.5 text-indigo-400" />
                  Hot-Reload #{health?.config_hash ? health.config_hash.slice(0, 10) : 'init'}
                </span>

                {/* USD/JPY Rate Badge */}
                <span className="hidden lg:inline-flex items-center px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono text-slate-300">
                  USD/JPY <strong className="ml-1 text-cyan-300">¥{usdToJpy.toFixed(1)}</strong>
                </span>

                {/* EN / JA Bilingual Toggle */}
                <div
                  className="inline-flex items-center rounded-lg bg-slate-900 border border-slate-800 p-0.5 text-xs font-mono"
                  role="group"
                  aria-label="Language Toggle"
                >
                  <Languages className="w-3.5 h-3.5 text-slate-400 ml-2 mr-1" />
                  <button
                    type="button"
                    onClick={() => setLang('en')}
                    className={`px-2 py-1 rounded-md transition cursor-pointer ${
                      lang === 'en'
                        ? 'bg-emerald-500 text-slate-950 font-bold'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    EN
                  </button>
                  <button
                    type="button"
                    onClick={() => setLang('ja')}
                    className={`px-2 py-1 rounded-md transition cursor-pointer ${
                      lang === 'ja'
                        ? 'bg-emerald-500 text-slate-950 font-bold'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    JA
                  </button>
                </div>

                {/* Manual Refresh */}
                <button
                  type="button"
                  onClick={() => void refreshAll()}
                  disabled={refreshing}
                  title="Refresh Telemetry"
                  className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 transition cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {/* Canonical 5-Tab Navigation Bar */}
            <nav className="flex items-center gap-1 overflow-x-auto pt-1 -mb-px" aria-label="Main Tabs">
              {TABS.map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`inline-flex items-center gap-2 px-4 py-2.5 border-b-2 text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                      active
                        ? 'border-emerald-400 text-emerald-300 bg-emerald-500/8 rounded-t-lg'
                        : 'border-transparent text-slate-400 hover:text-slate-200 hover:border-slate-700'
                    }`}
                  >
                    {tab.icon}
                    <span>{tab.canonicalName}</span>
                    {lang === 'ja' && (
                      <span className="text-[10px] font-normal text-slate-400">
                        ({tab.jaSub})
                      </span>
                    )}
                    {tab.id === 'audit' && auditEvents.length > 0 && (
                      <span className="px-1.5 py-0.2 rounded-full bg-slate-800 text-slate-300 font-mono text-[10px] border border-slate-700">
                        {auditEvents.length}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>
        </header>

        {/* Main Content Area */}
        <main className="flex-1 max-w-[1520px] w-full mx-auto px-4 sm:px-6 py-5">
          {activeTab === 'overview' && (
            <OverviewTab
              stats={stats}
              health={health}
              recentEvents={auditEvents}
              wsConnected={wsConnected}
              onNavigate={(tab) => setActiveTab(tab)}
              onInspectEvent={(ev) => setSelectedAuditEvent(ev)}
            />
          )}

          {activeTab === 'tenants' && (
            <TenantsQuotasTab
              tenants={tenants}
              usdToJpy={usdToJpy}
              keys={keys}
              onRefreshAll={refreshAll}
              onToast={addToast}
            />
          )}

          {activeTab === 'policies' && (
            <PoliciesGuardrailsTab
              policies={policies}
              configHash={health?.config_hash || ''}
              onConfigReloaded={handleConfigReloaded}
              onToast={addToast}
            />
          )}

          {activeTab === 'audit' && (
            <LiveAuditTab
              events={auditEvents}
              tenants={tenants}
              wsConnected={wsConnected}
              streamPaused={streamPaused}
              pausedQueueCount={pausedQueue.length}
              onTogglePause={handleTogglePause}
              selectedEvent={selectedAuditEvent}
              onSelectEvent={setSelectedAuditEvent}
            />
          )}

          {activeTab === 'playground' && (
            <PlaygroundTab
              onScenarioComplete={refreshAll}
              onToast={addToast}
            />
          )}
        </main>

        {/* Subtle Footer */}
        <footer className="border-t border-slate-900 py-3 px-6 text-[11px] font-mono text-slate-500">
          <div className="max-w-[1520px] mx-auto flex flex-wrap items-center justify-between gap-2">
            <span>
              GateKeep Open-Source Single-Binary Security Proxy · Go ReverseProxy + Pure-Go SQLite WAL + RE2 DLP
            </span>
            <span>
              Protected Upstreams: Dify · n8n · Open WebUI · Ollama · OpenAI-Compatible APIs
            </span>
          </div>
        </footer>

        {/* Toast Stack */}
        {toasts.length > 0 && (
          <div className="fixed bottom-4 right-4 z-50 space-y-2 max-w-sm w-full pointer-events-none">
            {toasts.map((toast) => (
              <div
                key={toast.id}
                className={`pointer-events-auto rounded-xl p-3.5 border shadow-2xl flex items-start gap-2.5 backdrop-blur-md ${
                  toast.kind === 'success'
                    ? 'bg-slate-900/95 border-emerald-500/50 text-emerald-100'
                    : toast.kind === 'error'
                    ? 'bg-slate-900/95 border-rose-500/50 text-rose-100'
                    : 'bg-slate-900/95 border-cyan-500/50 text-cyan-100'
                }`}
              >
                {toast.kind === 'success' && (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                )}
                {toast.kind === 'error' && (
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                )}
                {toast.kind === 'info' && (
                  <Info className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
                )}
                <div className="flex-1 text-xs">
                  <div className="font-semibold">{toast.title}</div>
                  {toast.detail && (
                    <div className="text-[11px] opacity-85 font-mono mt-0.5 break-all">
                      {toast.detail}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  className="text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Optional Admin Login Modal (only shown if admin_console_require_login: true returns 401) */}
        {authRequired && (
          <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
            <form
              onSubmit={handleLogin}
              className="bg-slate-900 border border-slate-700 rounded-2xl max-w-sm w-full p-6 shadow-2xl space-y-4"
            >
              <div className="flex items-center gap-2.5">
                <span className="p-2 rounded-xl bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                  <Lock className="w-4 h-4" />
                </span>
                <div>
                  <h2 className="text-sm font-bold text-slate-100">GateKeep Admin Login</h2>
                  <p className="text-xs text-slate-400">Authenticate to access Admin Console</p>
                </div>
              </div>

              <div>
                <label className="block text-xs text-slate-300 mb-1">Username</label>
                <input
                  type="text"
                  required
                  value={loginUser}
                  onChange={(e) => setLoginUser(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs font-mono text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-300 mb-1">Password</label>
                <input
                  type="password"
                  required
                  value={loginPass}
                  onChange={(e) => setLoginPass(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs font-mono text-slate-100"
                />
              </div>

              <button
                type="submit"
                disabled={loggingIn}
                className="w-full py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer disabled:opacity-50"
              >
                {loggingIn ? 'Signing in...' : 'Sign In'}
              </button>
            </form>
          </div>
        )}
      </div>
    </I18nContext.Provider>
  );
};
