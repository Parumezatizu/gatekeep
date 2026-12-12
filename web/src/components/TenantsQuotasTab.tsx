import React, { useEffect, useState } from 'react';
import { Check, Copy, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { APIKeyRecord, TenantRecord, ToastMessage } from '../types';
import {
  formatCompactTokens,
  formatCountdown,
  formatDateTime,
  formatJPY,
  formatNumber,
  formatUSD,
} from '../utils/format';

interface TenantsQuotasTabProps {
  tenants: TenantRecord[];
  usdToJpy: number;
  keys: APIKeyRecord[];
  loading: boolean;
  error: string | null;
  onRefreshAll: () => Promise<void>;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

function getMeterColor(pct: number): string {
  if (pct >= 95) return 'var(--danger-solid)';
  if (pct >= 75) return 'var(--warning-solid)';
  return 'var(--neutral-500)';
}

function getPctTextColor(pct: number): string {
  if (pct >= 95) return 'var(--danger-fg)';
  if (pct >= 75) return 'var(--warning-fg)';
  return 'var(--fg-secondary)';
}

export const TenantsQuotasTab: React.FC<TenantsQuotasTabProps> = ({
  tenants,
  usdToJpy,
  keys,
  loading,
  error,
  onRefreshAll,
  onToast,
}) => {
  const { t } = useI18n();

  const [editingTenant, setEditingTenant] = useState<TenantRecord | null>(null);
  const [dailyTokenLimit, setDailyTokenLimit] = useState<string>('');
  const [monthlyTokenLimit, setMonthlyTokenLimit] = useState<string>('');
  const [dailyUsdLimit, setDailyUsdLimit] = useState<string>('');
  const [monthlyUsdLimit, setMonthlyUsdLimit] = useState<string>('');
  const [savingQuota, setSavingQuota] = useState(false);
  const [resettingTenantId, setResettingTenantId] = useState<string | null>(null);

  const [label, setLabel] = useState('CI / Dify Workflow Agent');
  const [userId, setUserId] = useState('agent-bot@example.com');
  const [tenantId, setTenantId] = useState(tenants[0]?.id || 'engineering');
  const [role, setRole] = useState<'developer' | 'admin' | 'viewer'>('developer');
  const [issuingKey, setIssuingKey] = useState(false);
  const [revealedKey, setRevealedKey] = useState<{
    plaintext: string;
    record: APIKeyRecord;
  } | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  useEffect(() => {
    if (!editingTenant) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEditingTenant(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingTenant]);

  const openEditModal = (tenant: TenantRecord) => {
    setEditingTenant(tenant);
    setDailyTokenLimit(String(tenant.daily_token_limit));
    setMonthlyTokenLimit(String(tenant.monthly_token_limit));
    setDailyUsdLimit(String(tenant.daily_usd_limit));
    setMonthlyUsdLimit(String(tenant.monthly_usd_limit));
  };

  const handleSaveQuota = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTenant) return;
    setSavingQuota(true);
    try {
      await api.updateTenantQuota(editingTenant.id, {
        daily_token_limit: Math.max(0, Number(dailyTokenLimit) || 0),
        monthly_token_limit: Math.max(0, Number(monthlyTokenLimit) || 0),
        daily_usd_limit: Math.max(0, Number(dailyUsdLimit) || 0),
        monthly_usd_limit: Math.max(0, Number(monthlyUsdLimit) || 0),
      });
      onToast({
        kind: 'success',
        title: t('Tenant Quota Updated', 'テナント予算上限を更新しました'),
        detail: `${editingTenant.name} (${editingTenant.id})`,
      });
      setEditingTenant(null);
      await onRefreshAll();
    } catch (err) {
      onToast({
        kind: 'error',
        title: t('Failed to Update Quota', '予算上限の更新に失敗しました'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingQuota(false);
    }
  };

  const handleResetTenant = async (tenant: TenantRecord) => {
    setResettingTenantId(tenant.id);
    try {
      await api.resetTenant(tenant.id);
      onToast({
        kind: 'success',
        title: t('Usage & Breaker Reset', '使用量とブレーカーをリセットしました'),
        detail: `${tenant.name} (${tenant.id})`,
      });
      await onRefreshAll();
    } catch (err) {
      onToast({
        kind: 'error',
        title: t('Failed to Reset Tenant', 'テナントのリセットに失敗しました'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setResettingTenantId(null);
    }
  };

  const handleIssueKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim() || !userId.trim()) return;
    setIssuingKey(true);
    try {
      const res = await api.createKey({
        label: label.trim(),
        user_id: userId.trim(),
        tenant_id: tenantId || 'engineering',
        role,
      });
      setRevealedKey({ plaintext: res.plaintext_key, record: res.key });
      setCopiedSecret(false);
      onToast({
        kind: 'success',
        title: t('API Key Issued', '新規 API キーを発行しました'),
        detail: `${res.key.key_prefix}... (${res.key.role})`,
      });
      await onRefreshAll();
    } catch (err) {
      onToast({
        kind: 'error',
        title: t('Failed to Issue API Key', 'APIキーの発行に失敗しました'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIssuingKey(false);
    }
  };

  const handleCopyRevealedKey = async () => {
    if (!revealedKey) return;
    try {
      await navigator.clipboard.writeText(revealedKey.plaintext);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2500);
    } catch {
      const el = document.createElement('textarea');
      el.value = revealedKey.plaintext;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2500);
    }
  };

  const handleRevokeKey = async (keyRec: APIKeyRecord) => {
    setRevokingId(keyRec.id);
    try {
      await api.revokeKey(keyRec.id);
      onToast({
        kind: 'info',
        title: t('API Key Revoked', 'APIキーを失効させました'),
        detail: `${keyRec.label} (${keyRec.key_prefix}...)`,
      });
      await onRefreshAll();
    } catch (err) {
      onToast({
        kind: 'error',
        title: t('Failed to Revoke Key', 'APIキーの失効に失敗しました'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRevokingId(null);
    }
  };

  const viewState: 'loading' | 'error' | 'content' =
    loading && tenants.length === 0 && keys.length === 0
      ? 'loading'
      : error && tenants.length === 0
        ? 'error'
        : 'content';

  if (viewState === 'loading') {
    return (
      <section aria-busy="true" className="flex flex-col gap-4">
        <div className="ui-card" style={{ height: '220px' }}>
          <div style={{ width: '100%', height: '100%', borderRadius: '6px', backgroundColor: 'var(--bg-inset)' }} />
        </div>
        <div className="ui-card" style={{ height: '260px' }}>
          <div style={{ width: '100%', height: '100%', borderRadius: '6px', backgroundColor: 'var(--bg-inset)' }} />
        </div>
      </section>
    );
  }

  if (viewState === 'error') {
    return (
      <section role="alert" className="ui-card flex flex-wrap items-center justify-between gap-4" style={{ borderColor: 'var(--danger-border)' }}>
        <div className="flex flex-col gap-1">
          <div className="inline-flex items-center gap-2">
            <span className="ui-dot ui-dot-danger" />
            <span style={{ fontWeight: 600, fontSize: 'var(--text-base)' }}>
              {t('Unable to load tenants and quotas', 'テナント・予算データの取得に失敗しました')}
            </span>
          </div>
          <div style={{ color: 'var(--fg-secondary)' }}>{error}</div>
        </div>
        <button type="button" className="ui-btn ui-btn-sm ui-btn-secondary" onClick={() => void onRefreshAll()}>
          {t('Retry', '再試行')}
        </button>
      </section>
    );
  }

  return (
    <div className="flex flex-col gap-5 min-w-0">
      <section className="ui-table-card" aria-label={t('Tenant budget quotas', 'テナント別予算上限')}>
        <div className="flex flex-wrap items-center justify-between gap-3" style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-default)' }}>
          <div className="flex items-baseline gap-3">
            <h2 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 600 }}>
              {t('Tenant Quotas & Circuit Breakers', 'テナント別クォータ & サーキットブレーカー')}
            </h2>
            <span className="tabular-nums" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}>
              {tenants.length} {t('tenants', '件')}
            </span>
          </div>
          <span className="tabular-nums" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}>
            USD/JPY ¥{usdToJpy.toFixed(1)}
          </span>
        </div>

        {tenants.length === 0 ? (
          <div style={{ padding: '28px 18px', color: 'var(--fg-muted)' }}>
            {t('No tenants configured in gatekeep.yaml.', 'テナントが設定されていません。')}
          </div>
        ) : (
          <div className="w-full overflow-x-auto">
            <table className="ui-table">
              <thead>
                <tr>
                  <th scope="col" style={{ padding: '0 12px' }}>{t('Tenant', 'テナント')}</th>
                  <th scope="col" style={{ padding: '0 10px' }}>{t('Breaker', 'ブレーカー')}</th>
                  <th scope="col" className="is-right" style={{ padding: '0 10px' }}>{t('Daily Tokens', '日次トークン')}</th>
                  <th scope="col" className="is-right" style={{ padding: '0 10px' }}>{t('Monthly Tokens', '月次トークン')}</th>
                  <th scope="col" className="is-right" style={{ padding: '0 10px' }}>{t('Daily Budget', '日次予算')}</th>
                  <th scope="col" className="is-right" style={{ padding: '0 10px' }}>{t('Monthly Budget', '月次予算')}</th>
                  <th scope="col" style={{ padding: '0 10px' }}>{t('Reset In', 'リセット')}</th>
                  <th scope="col" className="is-right" style={{ padding: '0 12px' }}>{t('Actions', '操作')}</th>
                </tr>
              </thead>
              <tbody>
                {tenants.map((tenant) => {
                  const dailyTokPct = tenant.daily_token_limit > 0 ? Math.min(100, (tenant.daily_tokens_used / tenant.daily_token_limit) * 100) : 0;
                  const monthlyTokPct = tenant.monthly_token_limit > 0 ? Math.min(100, (tenant.monthly_tokens_used / tenant.monthly_token_limit) * 100) : 0;
                  const dailyUsdPct = tenant.daily_usd_limit > 0 ? Math.min(100, (tenant.daily_usd_used / tenant.daily_usd_limit) * 100) : 0;
                  const monthlyUsdPct = tenant.monthly_usd_limit > 0 ? Math.min(100, (tenant.monthly_usd_used / tenant.monthly_usd_limit) * 100) : 0;

                  return (
                    <tr key={tenant.id} style={{ height: '56px' }}>
                      <td style={{ height: '56px', padding: '0 12px', whiteSpace: 'nowrap' }}>
                        <div style={{ fontWeight: 500, color: 'var(--fg-primary)' }}>{tenant.name}</div>
                        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>{tenant.id}</div>
                      </td>
                      <td style={{ height: '56px', padding: '0 10px', whiteSpace: 'nowrap' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: tenant.breaker_open ? 'var(--danger-fg)' : 'var(--fg-secondary)', fontWeight: tenant.breaker_open ? 500 : 400 }}>
                          <span className={`ui-dot ${tenant.breaker_open ? 'ui-dot-danger' : 'ui-dot-success'}`} />
                          <span>{tenant.breaker_open ? t('Open (Tripped)', '開放 (遮断中)') : t('Closed', '正常')}</span>
                        </span>
                      </td>
                      <td className="is-right tabular-nums" style={{ height: '56px', padding: '0 10px' }} title={`${formatNumber(tenant.daily_tokens_used)} / ${formatNumber(tenant.daily_token_limit)} tokens`}>
                        <div className="flex items-baseline justify-end gap-1">
                          <span style={{ fontWeight: 500 }}>{formatCompactTokens(tenant.daily_tokens_used)}</span>
                          <span style={{ color: 'var(--fg-muted)', fontSize: 'var(--text-xs)' }}>/ {formatCompactTokens(tenant.daily_token_limit)}</span>
                          <span style={{ fontSize: 'var(--text-xs)', color: getPctTextColor(dailyTokPct), marginLeft: '3px' }}>{dailyTokPct.toFixed(0)}%</span>
                        </div>
                        <div className="ui-meter-track" style={{ marginTop: '5px' }} aria-hidden="true">
                          <div className="ui-meter-fill" style={{ width: `${dailyTokPct}%`, backgroundColor: getMeterColor(dailyTokPct) }} />
                        </div>
                      </td>
                      <td className="is-right tabular-nums" style={{ height: '56px', padding: '0 10px' }} title={`${formatNumber(tenant.monthly_tokens_used)} / ${formatNumber(tenant.monthly_token_limit)} tokens`}>
                        <div className="flex items-baseline justify-end gap-1">
                          <span style={{ fontWeight: 500 }}>{formatCompactTokens(tenant.monthly_tokens_used)}</span>
                          <span style={{ color: 'var(--fg-muted)', fontSize: 'var(--text-xs)' }}>/ {formatCompactTokens(tenant.monthly_token_limit)}</span>
                          <span style={{ fontSize: 'var(--text-xs)', color: getPctTextColor(monthlyTokPct), marginLeft: '3px' }}>{monthlyTokPct.toFixed(0)}%</span>
                        </div>
                        <div className="ui-meter-track" style={{ marginTop: '5px' }} aria-hidden="true">
                          <div className="ui-meter-fill" style={{ width: `${monthlyTokPct}%`, backgroundColor: getMeterColor(monthlyTokPct) }} />
                        </div>
                      </td>
                      <td className="is-right tabular-nums" style={{ height: '56px', padding: '0 10px' }}>
                        <div className="flex items-baseline justify-end gap-1">
                          <span style={{ fontWeight: 500 }}>{formatUSD(tenant.daily_usd_used)}</span>
                          <span style={{ color: 'var(--fg-muted)', fontSize: 'var(--text-xs)' }}>/ {formatUSD(tenant.daily_usd_limit)}</span>
                          <span style={{ fontSize: 'var(--text-xs)', color: getPctTextColor(dailyUsdPct), marginLeft: '3px' }}>{dailyUsdPct.toFixed(0)}%</span>
                        </div>
                        <div className="ui-meter-track" style={{ marginTop: '4px' }} aria-hidden="true">
                          <div className="ui-meter-fill" style={{ width: `${dailyUsdPct}%`, backgroundColor: getMeterColor(dailyUsdPct) }} />
                        </div>
                        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', marginTop: '2px' }}>
                          {formatJPY(tenant.daily_jpy_used)} / {formatJPY(tenant.daily_jpy_limit)}
                        </div>
                      </td>
                      <td className="is-right tabular-nums" style={{ height: '56px', padding: '0 10px' }}>
                        <div className="flex items-baseline justify-end gap-1">
                          <span style={{ fontWeight: 500 }}>{formatUSD(tenant.monthly_usd_used)}</span>
                          <span style={{ color: 'var(--fg-muted)', fontSize: 'var(--text-xs)' }}>/ {formatUSD(tenant.monthly_usd_limit)}</span>
                          <span style={{ fontSize: 'var(--text-xs)', color: getPctTextColor(monthlyUsdPct), marginLeft: '3px' }}>{monthlyUsdPct.toFixed(0)}%</span>
                        </div>
                        <div className="ui-meter-track" style={{ marginTop: '4px' }} aria-hidden="true">
                          <div className="ui-meter-fill" style={{ width: `${monthlyUsdPct}%`, backgroundColor: getMeterColor(monthlyUsdPct) }} />
                        </div>
                        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', marginTop: '2px' }}>
                          {formatJPY(tenant.monthly_jpy_used)} / {formatJPY(tenant.monthly_jpy_limit)}
                        </div>
                      </td>
                      <td className="tabular-nums" style={{ height: '56px', padding: '0 10px', whiteSpace: 'nowrap', fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}>
                        <div>{t('D:', '日:')} {formatCountdown(tenant.daily_reset_at)}</div>
                        <div>{t('M:', '月:')} {formatCountdown(tenant.monthly_reset_at)}</div>
                      </td>
                      <td className="is-right" style={{ height: '56px', padding: '0 12px', whiteSpace: 'nowrap' }}>
                        <div className="inline-flex items-center gap-1.5">
                          <button type="button" onClick={() => openEditModal(tenant)} className="ui-btn ui-btn-sm ui-btn-secondary">
                            <Pencil className="w-3 h-3" aria-hidden="true" />
                            <span>{t('Edit', '編集')}</span>
                          </button>
                          <button type="button" disabled={resettingTenantId === tenant.id} onClick={() => void handleResetTenant(tenant)} className="ui-btn ui-btn-sm ui-btn-danger-ghost">
                            <RotateCcw className="w-3 h-3" aria-hidden="true" />
                            <span>{resettingTenantId === tenant.id ? t('Resetting…', 'リセット中…') : t('Reset', 'リセット')}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="ui-table-card" aria-label={t('API keys', 'APIキー管理')}>
        <div className="flex flex-wrap items-center justify-between gap-2" style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-default)' }}>
          <div className="flex items-baseline gap-3">
            <h2 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 600 }}>
              {t('API Keys', 'APIキー一覧・新規発行')}
            </h2>
            <span className="tabular-nums" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}>
              {keys.filter((k) => !k.revoked).length} {t('active', '有効')} / {keys.length} {t('total', '合計')}
            </span>
          </div>
        </div>

        {revealedKey && (
          <div role="status" style={{ padding: '12px 18px', backgroundColor: 'var(--bg-inset)', borderBottom: '1px solid var(--border-default)', borderLeft: '2px solid var(--warning-solid)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div className="flex items-center justify-between gap-3">
              <div className="inline-flex items-center gap-2" style={{ fontWeight: 600 }}>
                <span className="ui-dot ui-dot-warning" />
                <span>{t('Copy this API key now — plaintext is shown only once.', 'このAPIキーを今すぐコピーしてください（平文の再表示はできません）。')}</span>
              </div>
              <button type="button" onClick={() => setRevealedKey(null)} className="ui-btn ui-btn-sm ui-btn-ghost" aria-label={t('Dismiss revealed key', '閉じる')}>
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="font-code" style={{ flex: '1 1 220px', minWidth: 0, padding: '6px 10px', borderRadius: 'var(--radius-sm)', backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-control)', fontSize: 'var(--text-dense)', wordBreak: 'break-all', userSelect: 'all' }}>
                {revealedKey.plaintext}
              </code>
              <button type="button" onClick={() => void handleCopyRevealedKey()} className="ui-btn ui-btn-sm ui-btn-secondary">
                {copiedSecret ? (
                  <>
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{t('Copied', 'コピー済')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{t('Copy Key', 'キーをコピー')}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        <form onSubmit={handleIssueKey} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end" style={{ padding: '14px 18px', backgroundColor: 'var(--bg-subtle)', borderBottom: '1px solid var(--border-default)' }}>
          <div className="lg:col-span-3">
            <label htmlFor="gk-key-label" style={{ display: 'block', fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)', marginBottom: '4px', fontWeight: 500 }}>
              {t('Key Label', 'キー表示名')}
            </label>
            <input id="gk-key-label" type="text" required value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Dify Production App" className="ui-input" style={{ width: '100%' }} />
          </div>
          <div className="lg:col-span-3">
            <label htmlFor="gk-key-user" style={{ display: 'block', fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)', marginBottom: '4px', fontWeight: 500 }}>
              {t('User ID', 'ユーザーID')}
            </label>
            <input id="gk-key-user" type="text" required value={userId} onChange={(e) => setUserId(e.target.value)} placeholder="bot@company.jp" className="ui-input" style={{ width: '100%' }} />
          </div>
          <div className="lg:col-span-2">
            <label htmlFor="gk-key-tenant" style={{ display: 'block', fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)', marginBottom: '4px', fontWeight: 500 }}>
              {t('Tenant', 'テナント')}
            </label>
            <select id="gk-key-tenant" value={tenantId} onChange={(e) => setTenantId(e.target.value)} className="ui-select" style={{ width: '100%' }}>
              {(tenants.length > 0 ? tenants.map((tn) => tn.id) : ['engineering', 'ops-automation', 'sandbox-tight', 'audit-viewers']).map((id) => (
                <option key={id} value={id}>{id}</option>
              ))}
            </select>
          </div>
          <div className="lg:col-span-2">
            <label htmlFor="gk-key-role" style={{ display: 'block', fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)', marginBottom: '4px', fontWeight: 500 }}>
              {t('RBAC Role', 'ロール')}
            </label>
            <select id="gk-key-role" value={role} onChange={(e) => setRole(e.target.value as 'developer' | 'admin' | 'viewer')} className="ui-select" style={{ width: '100%' }}>
              <option value="developer">developer</option>
              <option value="admin">admin</option>
              <option value="viewer">viewer</option>
            </select>
          </div>
          <div className="lg:col-span-2">
            <button type="submit" disabled={issuingKey} className={`ui-btn ${editingTenant ? 'ui-btn-secondary' : 'ui-btn-primary'}`} style={{ width: '100%' }}>
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{issuingKey ? t('Issuing…', '発行中…') : t('Issue API Key', 'APIキーを発行')}</span>
            </button>
          </div>
        </form>

        {keys.length === 0 ? (
          <div style={{ padding: '28px 18px', color: 'var(--fg-muted)' }}>
            {t('No API keys issued yet.', '発行済みのAPIキーがありません。')}
          </div>
        ) : (
          <div className="w-full overflow-x-auto">
            <table className="ui-table">
              <thead>
                <tr>
                  <th scope="col">{t('Key Prefix', 'プレフィックス')}</th>
                  <th scope="col">{t('Label', 'ラベル')}</th>
                  <th scope="col">{t('User ID', 'ユーザーID')}</th>
                  <th scope="col">{t('Tenant', 'テナント')}</th>
                  <th scope="col">{t('Role', 'ロール')}</th>
                  <th scope="col">{t('Status', '状態')}</th>
                  <th scope="col">{t('Created', '作成日時')}</th>
                  <th scope="col">{t('Last Used', '最終利用')}</th>
                  <th scope="col" className="is-right">{t('Action', '操作')}</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k.id} style={{ opacity: k.revoked ? 0.55 : 1 }}>
                    <td className="font-code" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)', whiteSpace: 'nowrap' }}>{k.key_prefix}...</td>
                    <td style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{k.label}</td>
                    <td style={{ color: 'var(--fg-secondary)', whiteSpace: 'nowrap' }}>{k.user_id}</td>
                    <td style={{ color: 'var(--fg-secondary)', whiteSpace: 'nowrap' }}>{k.tenant_id}</td>
                    <td style={{ whiteSpace: 'nowrap', fontWeight: k.role === 'admin' ? 600 : 400 }}>{k.role}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <span className="inline-flex items-center gap-1.5">
                        <span className={`ui-dot ${k.revoked ? 'ui-dot-neutral' : 'ui-dot-success'}`} />
                        <span style={{ color: k.revoked ? 'var(--fg-muted)' : 'var(--fg-primary)' }}>
                          {k.revoked ? t('Revoked', '失効済') : t('Active', '有効')}
                        </span>
                      </span>
                    </td>
                    <td className="font-code" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)', whiteSpace: 'nowrap' }}>{formatDateTime(k.created_at)}</td>
                    <td className={k.last_used_at ? 'font-code' : undefined} style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)', whiteSpace: 'nowrap' }}>
                      {k.last_used_at ? formatDateTime(k.last_used_at) : t('Never', '未使用')}
                    </td>
                    <td className="is-right" style={{ whiteSpace: 'nowrap' }}>
                      {!k.revoked && (
                        <button type="button" disabled={revokingId === k.id} onClick={() => void handleRevokeKey(k)} className="ui-btn ui-btn-sm ui-btn-danger-ghost">
                          <Trash2 className="w-3 h-3" aria-hidden="true" />
                          <span>{t('Revoke', '失効')}</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {editingTenant && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: 'var(--bg-backdrop)' }} role="dialog" aria-modal="true" aria-labelledby="gk-edit-quota-title">
          <div className="ui-modal" style={{ maxWidth: '440px', width: '100%' }}>
            <div className="flex items-start justify-between gap-3" style={{ paddingBottom: '12px', borderBottom: '1px solid var(--border-default)', marginBottom: '16px' }}>
              <div>
                <h3 id="gk-edit-quota-title" style={{ margin: 0, fontSize: 'var(--text-lg)', fontWeight: 600 }}>
                  {t('Edit Quota Ceilings', 'テナント予算クォータ上限の編集')}
                </h3>
                <div style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)', marginTop: '2px' }}>
                  {editingTenant.name} ({editingTenant.id})
                </div>
              </div>
              <button type="button" onClick={() => setEditingTenant(null)} className="ui-btn ui-btn-sm ui-btn-ghost" aria-label={t('Close dialog', '閉じる')}>
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSaveQuota} className="flex flex-col gap-3">
              <div>
                <label htmlFor="gk-q-dtok" style={{ display: 'block', fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)', marginBottom: '4px', fontWeight: 500 }}>
                  {t('Daily Token Limit', '日次トークン上限')}
                </label>
                <input id="gk-q-dtok" type="number" min={0} step={1} required value={dailyTokenLimit} onChange={(e) => setDailyTokenLimit(e.target.value)} className="ui-input tabular-nums" style={{ width: '100%' }} />
              </div>
              <div>
                <label htmlFor="gk-q-mtok" style={{ display: 'block', fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)', marginBottom: '4px', fontWeight: 500 }}>
                  {t('Monthly Token Limit', '月次トークン上限')}
                </label>
                <input id="gk-q-mtok" type="number" min={0} step={1} required value={monthlyTokenLimit} onChange={(e) => setMonthlyTokenLimit(e.target.value)} className="ui-input tabular-nums" style={{ width: '100%' }} />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="gk-q-dusd" style={{ display: 'block', fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)', marginBottom: '4px', fontWeight: 500 }}>
                    {t('Daily USD Limit ($)', '日次 USD 上限 ($)')}
                  </label>
                  <input id="gk-q-dusd" type="number" min={0} step="0.0001" required value={dailyUsdLimit} onChange={(e) => setDailyUsdLimit(e.target.value)} className="ui-input tabular-nums" style={{ width: '100%' }} />
                  <div className="tabular-nums" style={{ marginTop: '4px', fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>
                    ≈ {formatJPY((Number(dailyUsdLimit) || 0) * usdToJpy)}
                  </div>
                </div>
                <div>
                  <label htmlFor="gk-q-musd" style={{ display: 'block', fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)', marginBottom: '4px', fontWeight: 500 }}>
                    {t('Monthly USD Limit ($)', '月次 USD 上限 ($)')}
                  </label>
                  <input id="gk-q-musd" type="number" min={0} step="0.0001" required value={monthlyUsdLimit} onChange={(e) => setMonthlyUsdLimit(e.target.value)} className="ui-input tabular-nums" style={{ width: '100%' }} />
                  <div className="tabular-nums" style={{ marginTop: '4px', fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>
                    ≈ {formatJPY((Number(monthlyUsdLimit) || 0) * usdToJpy)}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2" style={{ paddingTop: '12px', marginTop: '4px', borderTop: '1px solid var(--border-default)' }}>
                <button type="button" onClick={() => setEditingTenant(null)} className="ui-btn ui-btn-secondary">{t('Cancel', 'キャンセル')}</button>
                <button type="submit" disabled={savingQuota} className="ui-btn ui-btn-primary">{savingQuota ? t('Saving…', '保存中…') : t('Save Quota', '上限を保存')}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
