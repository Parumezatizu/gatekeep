import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlaskConical,
  LayoutDashboard,
  Moon,
  Play,
  RefreshCw,
  ScrollText,
  SlidersHorizontal,
  Sun,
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
import { formatNumber, formatUptime } from './utils/format';
import { OverviewTab } from './components/OverviewTab';
import { TenantsQuotasTab } from './components/TenantsQuotasTab';
import { PoliciesGuardrailsTab } from './components/PoliciesGuardrailsTab';
import { LiveAuditTab } from './components/LiveAuditTab';
import { PlaygroundTab } from './components/PlaygroundTab';
import {
  getInitialProposalFromUrl,
  ProposalsCompareShell,
  type ProposalId,
} from './proposals/ProposalsCompareShell';

export type ThemeMode = 'light' | 'dark';

interface NavTabDef {
  id: TabId;
  enLabel: string;
  jaLabel: string;
  titleEn: string;
  titleJa: string;
  icon: React.ReactNode;
}

const TABS: NavTabDef[] = [
  {
    id: 'overview',
    enLabel: 'Overview',
    jaLabel: '概要',
    titleEn: 'Overview',
    titleJa: '概要',
    icon: <LayoutDashboard className="w-4 h-4 shrink-0" aria-hidden="true" />,
  },
  {
    id: 'tenants',
    enLabel: 'Tenants & Quotas',
    jaLabel: 'テナント・予算上限',
    titleEn: 'Tenants & Quotas',
    titleJa: 'テナント・予算上限',
    icon: <Users className="w-4 h-4 shrink-0" aria-hidden="true" />,
  },
  {
    id: 'policies',
    enLabel: 'Policies & Guardrails',
    jaLabel: 'ポリシー・防御設定',
    titleEn: 'Policies & Guardrails',
    titleJa: 'ポリシー・防御設定',
    icon: <SlidersHorizontal className="w-4 h-4 shrink-0" aria-hidden="true" />,
  },
  {
    id: 'audit',
    enLabel: 'Live Audit & DLP Inspector',
    jaLabel: 'ライブ監査・DLP',
    titleEn: 'Live Audit & DLP Inspector',
    titleJa: 'ライブ監査・DLP インスペクタ',
    icon: <ScrollText className="w-4 h-4 shrink-0" aria-hidden="true" />,
  },
  {
    id: 'playground',
    enLabel: 'Interactive Playground',
    jaLabel: '検証ラボ',
    titleEn: 'Interactive Playground',
    titleJa: 'ライブ検証ラボ (Playground)',
    icon: <FlaskConical className="w-4 h-4 shrink-0" aria-hidden="true" />,
  },
];

function getInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem('gatekeep-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore storage errors
  }
  return 'light';
}

export const App: React.FC = () => {
  const [lang, setLang] = useState<Lang>('en');
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [{ proposal: activeProposal, clean: cleanProposal }, setProposalState] = useState<{
    proposal: ProposalId | null;
    clean: boolean;
  }>(() => getInitialProposalFromUrl());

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
  const [initialLoading, setInitialLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // Optional Login Modal if admin_console_require_login is enabled
  const [authRequired, setAuthRequired] = useState<boolean>(false);
  const [loginUser, setLoginUser] = useState('admin');
  const [loginPass, setLoginPass] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  useEffect(() => {
    if (!activeProposal) {
      document.documentElement.setAttribute('data-theme', theme);
    }
    try {
      window.localStorage.setItem('gatekeep-theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme, activeProposal]);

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
      setLoadError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthRequired(true);
      } else {
        setLoadError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setRefreshing(false);
      setInitialLoading(false);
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
        title: lang === 'ja' ? 'ログイン失敗' : 'Login Failed',
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoggingIn(false);
    }
  };

  const isJa = lang === 'ja';
  const t = useCallback((en: string, ja: string) => (lang === 'ja' ? ja : en), [lang]);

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

  const versionLabel = useMemo(() => {
    const raw = health?.version || '1.1';
    return raw.startsWith('v') ? raw : `v${raw}`;
  }, [health?.version]);

  const shortHash = useMemo(() => {
    if (!health?.config_hash) return '—';
    return health.config_hash.slice(0, 8);
  }, [health?.config_hash]);

  const proxyHealthy = !loadError && (health ? health.status === 'ok' : true);
  const currentTabMeta = TABS.find((item) => item.id === activeTab) ?? TABS[0];

  // Enforce single Primary CTA per screen:
  // Overview and Audit expose "Open Playground" in topbar;
  // Tenants ("Issue API Key"), Policies ("Apply Policies" / "Save & Hot-Reload"),
  // and Playground (active "Run Scenario") own their respective screen's sole Primary CTA.
  const showTopbarPlaygroundCta = activeTab === 'overview' || activeTab === 'audit';

  return (
    <I18nContext.Provider value={i18nValue}>
      {activeProposal ? (
        <ProposalsCompareShell
          initialProposal={activeProposal}
          clean={cleanProposal}
          restoreTheme={theme}
          onExitProposals={() => {
            const url = new URL(window.location.href);
            url.searchParams.delete('proposal');
            url.searchParams.delete('clean');
            window.history.replaceState({}, '', url.toString());
            setProposalState({ proposal: null, clean: false });
          }}
          stats={stats}
          health={health}
          recentEvents={auditEvents}
          wsConnected={wsConnected}
          usdToJpy={usdToJpy}
          lang={lang}
          onSetLang={setLang}
          activeTab={activeTab}
          onNavigate={(tab) => setActiveTab(tab)}
          onInspectEvent={(ev) => setSelectedAuditEvent(ev)}
          onRefresh={() => void refreshAll()}
          refreshing={refreshing}
          loading={initialLoading}
          error={loadError}
        />
      ) : (
        <div className="gk-shell">
          {/* Left Navigation Sidebar (232px Desktop / Compact Top Bar on <=860px) */}
          <aside className="gk-sidebar" aria-label={t('Primary navigation', 'メインナビゲーション')}>
            <div>
              <div className="gk-brand-bar">
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 20 20"
                    fill="none"
                    aria-hidden="true"
                    style={{ color: 'var(--fg-primary)', flexShrink: 0 }}
                  >
                    <path
                      d="M3 17V3H17V17H14V6H6V17H3Z"
                      fill="currentColor"
                    />
                    <rect x="8.75" y="9" width="2.5" height="8" fill="currentColor" />
                  </svg>
                  <span
                    style={{
                      fontSize: 'var(--text-base)',
                      fontWeight: 'var(--weight-semibold)',
                      color: 'var(--fg-primary)',
                    }}
                  >
                    GateKeep
                  </span>
                  <span
                    className="tabular-nums"
                    style={{
                      fontSize: 'var(--text-xs)',
                      color: 'var(--fg-muted)',
                    }}
                  >
                    {versionLabel}
                  </span>
                </div>

                <div className="gk-mobile-status">
                  <span className={`ui-dot ${proxyHealthy ? 'ui-dot-success' : 'ui-dot-warning'}`} />
                  <span className="font-code">{proxyPortLabel}</span>
                  <span>·</span>
                  <span className={`ui-dot ${wsConnected ? 'ui-dot-success' : 'ui-dot-warning'}`} />
                  <span>{wsConnected ? 'WS' : 'WS Off'}</span>
                </div>
              </div>

              <nav className="gk-nav-list" aria-label={t('Sections', '画面セクション')}>
                {TABS.map((tab) => {
                  const active = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveTab(tab.id)}
                      className="gk-nav-btn"
                      aria-current={active ? 'page' : undefined}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                        {tab.icon}
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {isJa ? tab.jaLabel : tab.enLabel}
                        </span>
                      </span>
                      {tab.id === 'audit' && auditEvents.length > 0 && (
                        <span
                          className="tabular-nums"
                          style={{
                            fontSize: 'var(--text-xs)',
                            color: 'var(--fg-muted)',
                            fontWeight: 'var(--weight-regular)',
                            flexShrink: 0,
                          }}
                        >
                          {formatNumber(auditEvents.length)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* Bottom Operational Status Summary (Zero border-chips, 6px solid dots + plain text) */}
            <div className="gk-sidebar-footer">
              <div className="gk-status-row">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <span className={`ui-dot ${proxyHealthy ? 'ui-dot-success' : 'ui-dot-warning'}`} />
                  <span style={{ color: 'var(--fg-secondary)' }}>{t('Proxy', 'プロキシ')}</span>
                </span>
                <span className="font-code" style={{ color: 'var(--fg-primary)', fontSize: 'var(--text-sm)' }}>
                  {proxyPortLabel}
                </span>
              </div>

              <div className="gk-status-row">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <span className={`ui-dot ${wsConnected ? 'ui-dot-success' : 'ui-dot-warning'}`} />
                  <span style={{ color: 'var(--fg-secondary)' }}>{t('Audit WS', '監査WS')}</span>
                </span>
                <span style={{ color: wsConnected ? 'var(--fg-primary)' : 'var(--warning-fg)' }}>
                  {wsConnected ? t('Connected', '接続中') : t('Reconnecting', '再接続中')}
                </span>
              </div>

              <div className="gk-status-row">
                <span style={{ color: 'var(--fg-secondary)' }}>{t('Config', '設定ハッシュ')}</span>
                <span
                  className="font-code"
                  style={{ color: 'var(--fg-muted)', fontSize: 'var(--text-sm)' }}
                  title={
                    health?.uptime_seconds
                      ? `Uptime: ${formatUptime(health.uptime_seconds)}`
                      : undefined
                  }
                >
                  {shortHash}
                </span>
              </div>

              <div className="gk-status-row">
                <span style={{ color: 'var(--fg-secondary)' }}>USD/JPY</span>
                <span className="tabular-nums" style={{ color: 'var(--fg-muted)' }}>
                  ¥{usdToJpy.toFixed(1)}
                </span>
              </div>
            </div>
          </aside>

          {/* Main Workspace */}
          <div className="gk-workspace">
            {/* Top 48px Context Header */}
            <header className="gk-topbar">
              <h1 className="gk-page-title">
                {isJa ? currentTabMeta.titleJa : currentTabMeta.titleEn}
              </h1>

              <div className="gk-topbar-actions">
                {/* Light / Dark Theme Switch (0ms instant token switch) */}
                <div
                  className="ui-segmented ui-segmented-sm"
                  role="group"
                  aria-label={t('Color theme', 'テーマ切替')}
                >
                  <button
                    type="button"
                    className="ui-segmented-btn"
                    aria-pressed={theme === 'light'}
                    onClick={() => setTheme('light')}
                    title={t('Light theme', 'ライトテーマ')}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{t('Light', 'Light')}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="ui-segmented-btn"
                    aria-pressed={theme === 'dark'}
                    onClick={() => setTheme('dark')}
                    title={t('Dark theme', 'ダークテーマ')}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{t('Dark', 'Dark')}</span>
                    </span>
                  </button>
                </div>

                {/* EN / JA Bilingual Switch (Achromatic) */}
                <div
                  className="ui-segmented ui-segmented-sm"
                  role="group"
                  aria-label={t('Language', '表示言語')}
                >
                  <button
                    type="button"
                    className="ui-segmented-btn"
                    aria-pressed={lang === 'en'}
                    onClick={() => setLang('en')}
                  >
                    EN
                  </button>
                  <button
                    type="button"
                    className="ui-segmented-btn"
                    aria-pressed={lang === 'ja'}
                    onClick={() => setLang('ja')}
                  >
                    JA
                  </button>
                </div>

                {/* Manual Refresh (Secondary) */}
                <button
                  type="button"
                  onClick={() => void refreshAll()}
                  disabled={refreshing}
                  className="ui-btn ui-btn-sm ui-btn-secondary"
                >
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    {refreshing ? t('Refreshing…', '更新中…') : t('Refresh', '更新')}
                  </span>
                </button>

                {/* Sole Primary CTA for Overview / Audit tabs */}
                {showTopbarPlaygroundCta && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('playground')}
                    className="ui-btn ui-btn-sm ui-btn-primary"
                  >
                    <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{t('Open Playground', '検証ラボを実行')}</span>
                  </button>
                )}
              </div>
            </header>

            {/* Main Content Canvas */}
            <main className="gk-main">
              {activeTab === 'overview' && (
                <OverviewTab
                  stats={stats}
                  health={health}
                  recentEvents={auditEvents}
                  wsConnected={wsConnected}
                  usdToJpy={usdToJpy}
                  theme={theme}
                  loading={initialLoading}
                  error={loadError}
                  onRefresh={() => void refreshAll()}
                  onNavigate={(tab) => setActiveTab(tab)}
                  onInspectEvent={(ev) => setSelectedAuditEvent(ev)}
                />
              )}

              {activeTab === 'tenants' && (
                <TenantsQuotasTab
                  tenants={tenants}
                  usdToJpy={usdToJpy}
                  keys={keys}
                  loading={initialLoading}
                  error={loadError}
                  onRefreshAll={refreshAll}
                  onToast={addToast}
                />
              )}

              {activeTab === 'policies' && (
                <PoliciesGuardrailsTab
                  policies={policies}
                  configHash={health?.config_hash || ''}
                  loading={initialLoading}
                  error={loadError}
                  onConfigReloaded={handleConfigReloaded}
                  onToast={addToast}
                />
              )}

              {activeTab === 'audit' && (
                <LiveAuditTab
                  events={auditEvents}
                  tenants={tenants}
                  usdToJpy={usdToJpy}
                  wsConnected={wsConnected}
                  streamPaused={streamPaused}
                  pausedQueueCount={pausedQueue.length}
                  loading={initialLoading}
                  error={loadError}
                  onRefresh={() => void refreshAll()}
                  onTogglePause={handleTogglePause}
                  selectedEvent={selectedAuditEvent}
                  onSelectEvent={setSelectedAuditEvent}
                  onNavigate={(tab) => setActiveTab(tab)}
                />
              )}

              {activeTab === 'playground' && (
                <PlaygroundTab
                  onScenarioComplete={refreshAll}
                  onToast={addToast}
                />
              )}
            </main>
          </div>

          {/* Toast Stack (100% opaque elevated surface, zero backdrop-filter) */}
          {toasts.length > 0 && (
            <div
              className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 pointer-events-none"
              style={{ maxWidth: '360px', width: 'calc(100vw - 32px)' }}
            >
              {toasts.map((toast) => {
                const dotClass =
                  toast.kind === 'success'
                    ? 'ui-dot-success'
                    : toast.kind === 'error'
                      ? 'ui-dot-danger'
                      : 'ui-dot-neutral';
                return (
                  <div
                    key={toast.id}
                    role="status"
                    className="ui-popover pointer-events-auto"
                    style={{
                      padding: '12px 14px',
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '10px',
                    }}
                  >
                    <span className={`ui-dot ${dotClass}`} style={{ marginTop: '6px' }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 'var(--text-dense)',
                          fontWeight: 'var(--weight-semibold)',
                          color: 'var(--fg-primary)',
                        }}
                      >
                        {toast.title}
                      </div>
                      {toast.detail && (
                        <div
                          className="tabular-nums"
                          style={{
                            fontSize: 'var(--text-xs)',
                            color: 'var(--fg-secondary)',
                            marginTop: '2px',
                            wordBreak: 'break-all',
                          }}
                        >
                          {toast.detail}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => dismissToast(toast.id)}
                      className="ui-btn ui-btn-sm ui-btn-ghost"
                      style={{ width: '24px', height: '24px', padding: 0 }}
                      aria-label={t('Dismiss notification', '通知を閉じる')}
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Optional Admin Login Modal (only shown if admin_console_require_login: true returns 401) */}
          {authRequired && (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center p-4"
              style={{ backgroundColor: 'var(--bg-backdrop)' }}
            >
              <form
                onSubmit={handleLogin}
                className="ui-modal"
                style={{ maxWidth: '380px', width: '100%', display: 'flex', flexDirection: 'column', gap: '16px' }}
              >
                <div>
                  <h2
                    style={{
                      margin: 0,
                      fontSize: 'var(--text-lg)',
                      fontWeight: 'var(--weight-semibold)',
                      color: 'var(--fg-primary)',
                    }}
                  >
                    {t('GateKeep Admin Sign In', 'GateKeep 管理者ログイン')}
                  </h2>
                  <p
                    style={{
                      margin: '4px 0 0',
                      fontSize: 'var(--text-sm)',
                      color: 'var(--fg-secondary)',
                    }}
                  >
                    {t('Authenticate to access the management console.', '管理コンソールへアクセスするには認証が必要です。')}
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="gk-login-user"
                    style={{
                      display: 'block',
                      fontSize: 'var(--text-sm)',
                      fontWeight: 'var(--weight-medium)',
                      color: 'var(--fg-secondary)',
                      marginBottom: '4px',
                    }}
                  >
                    {t('Username', 'ユーザー名')}
                  </label>
                  <input
                    id="gk-login-user"
                    type="text"
                    required
                    value={loginUser}
                    onChange={(e) => setLoginUser(e.target.value)}
                    className="ui-input"
                    style={{ width: '100%' }}
                  />
                </div>

                <div>
                  <label
                    htmlFor="gk-login-pass"
                    style={{
                      display: 'block',
                      fontSize: 'var(--text-sm)',
                      fontWeight: 'var(--weight-medium)',
                      color: 'var(--fg-secondary)',
                      marginBottom: '4px',
                    }}
                  >
                    {t('Password', 'パスワード')}
                  </label>
                  <input
                    id="gk-login-pass"
                    type="password"
                    required
                    value={loginPass}
                    onChange={(e) => setLoginPass(e.target.value)}
                    className="ui-input"
                    style={{ width: '100%' }}
                  />
                </div>

                <button
                  type="submit"
                  disabled={loggingIn}
                  className="ui-btn ui-btn-primary"
                  style={{ width: '100%' }}
                >
                  {loggingIn ? t('Signing in…', '認証中…') : t('Sign In', 'ログイン')}
                </button>
              </form>
            </div>
          )}
        </div>
      )}
    </I18nContext.Provider>
  );
};
