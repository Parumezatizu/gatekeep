import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  KeyRound,
  Pencil,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { APIKeyRecord, TenantRecord, ToastMessage } from '../types';
import {
  formatCountdown,
  formatDateTime,
  formatJPY,
  formatNumber,
  formatUSD,
  getRoleBadgeClass,
} from '../utils/format';

interface TenantsQuotasTabProps {
  tenants: TenantRecord[];
  usdToJpy: number;
  keys: APIKeyRecord[];
  onRefreshAll: () => Promise<void>;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

function getProgressColor(pct: number): string {
  if (pct >= 95) return 'bg-rose-500';
  if (pct >= 75) return 'bg-amber-400';
  return 'bg-emerald-400';
}

export const TenantsQuotasTab: React.FC<TenantsQuotasTabProps> = ({
  tenants,
  usdToJpy,
  keys,
  onRefreshAll,
  onToast,
}) => {
  const { t } = useI18n();

  // Edit Quota Modal state
  const [editingTenant, setEditingTenant] = useState<TenantRecord | null>(null);
  const [dailyTokenLimit, setDailyTokenLimit] = useState<string>('');
  const [monthlyTokenLimit, setMonthlyTokenLimit] = useState<string>('');
  const [dailyUsdLimit, setDailyUsdLimit] = useState<string>('');
  const [monthlyUsdLimit, setMonthlyUsdLimit] = useState<string>('');
  const [savingQuota, setSavingQuota] = useState(false);
  const [resettingTenantId, setResettingTenantId] = useState<string | null>(null);

  // Issue API Key Form state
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
        title: t('Usage & Circuit Breaker Reset', '使用量カウンターとブレーカーをリセットしました'),
        detail: `${tenant.name} (${tenant.id}) → CLOSED & 0 tokens`,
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
      setRevealedKey({
        plaintext: res.plaintext_key,
        record: res.key,
      });
      setCopiedSecret(false);
      onToast({
        kind: 'success',
        title: t('API Key Issued (SHA-256 Stored)', '新規 API キーを発行しました'),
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
      // Fallback hidden textarea copy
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

  return (
    <div className="space-y-6">
      {/* Section 1: Tenant Budget & Circuit Breaker Cards */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Users className="w-4 h-4 text-emerald-400" />
              {t(
                'Tenant Token & Dual-Currency (USD / JPY) Budget Quotas',
                'テナント別トークン・通貨換算 (USD / JPY) 予算クォータ管理'
              )}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {t(
                'Pre-flight budget enforcement halts runaway spend with HTTP 429 before upstream LLM execution.',
                'リクエスト実行前のプリフライト予算検査により、上限超過時は上流LLM呼び出し前に HTTP 429 で即座に保護します。'
              )}
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono text-slate-300">
            FX Rate: <strong className="text-cyan-300">¥{usdToJpy.toFixed(1)} / $1.00 USD</strong>
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {tenants.map((tenant) => {
            const dailyTokPct =
              tenant.daily_token_limit > 0
                ? Math.min(100, (tenant.daily_tokens_used / tenant.daily_token_limit) * 100)
                : 0;
            const monthlyTokPct =
              tenant.monthly_token_limit > 0
                ? Math.min(100, (tenant.monthly_tokens_used / tenant.monthly_token_limit) * 100)
                : 0;
            const dailyUsdPct =
              tenant.daily_usd_limit > 0
                ? Math.min(100, (tenant.daily_usd_used / tenant.daily_usd_limit) * 100)
                : 0;
            const monthlyUsdPct =
              tenant.monthly_usd_limit > 0
                ? Math.min(100, (tenant.monthly_usd_used / tenant.monthly_usd_limit) * 100)
                : 0;

            return (
              <div
                key={tenant.id}
                className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 flex flex-col justify-between space-y-4 hover:border-slate-700 transition"
              >
                {/* Card Header */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-100">{tenant.name}</h3>
                      <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 font-mono text-[11px] text-cyan-300">
                        {tenant.id}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] text-slate-400 font-mono">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3 text-slate-500" />
                        {t('Daily Reset:', '日次リセット:')} {formatCountdown(tenant.daily_reset_at)}
                      </span>
                      <span>·</span>
                      <span>
                        {t('Monthly Reset:', '月次リセット:')} {formatCountdown(tenant.monthly_reset_at)}
                      </span>
                    </div>
                  </div>

                  {/* Circuit Breaker Status Badge */}
                  <div className="flex items-center gap-2">
                    {tenant.breaker_open ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-rose-500/20 text-rose-200 border border-rose-400/40 font-mono text-xs font-semibold">
                        <span className="w-2 h-2 rounded-full bg-rose-400 animate-ping" />
                        BREAKER: OPEN
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono text-xs font-semibold">
                        <span className="w-2 h-2 rounded-full bg-emerald-400" />
                        BREAKER: CLOSED
                      </span>
                    )}
                  </div>
                </div>

                {/* 4 Visual Progress Gauges */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {/* Daily Tokens */}
                  <div className="bg-slate-950/60 border border-slate-800/80 rounded-lg p-3">
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="text-slate-400">{t('Daily Tokens', '日次トークン')}</span>
                      <span className="font-mono text-slate-200 font-semibold">
                        {dailyTokPct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden mb-1.5">
                      <div
                        className={`h-full transition-all duration-300 ${getProgressColor(dailyTokPct)}`}
                        style={{ width: `${dailyTokPct}%` }}
                      />
                    </div>
                    <div className="text-[11px] font-mono text-slate-300 flex justify-between">
                      <span>{formatNumber(tenant.daily_tokens_used)}</span>
                      <span className="text-slate-500">/ {formatNumber(tenant.daily_token_limit)}</span>
                    </div>
                  </div>

                  {/* Monthly Tokens */}
                  <div className="bg-slate-950/60 border border-slate-800/80 rounded-lg p-3">
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="text-slate-400">{t('Monthly Tokens', '月次トークン')}</span>
                      <span className="font-mono text-slate-200 font-semibold">
                        {monthlyTokPct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden mb-1.5">
                      <div
                        className={`h-full transition-all duration-300 ${getProgressColor(monthlyTokPct)}`}
                        style={{ width: `${monthlyTokPct}%` }}
                      />
                    </div>
                    <div className="text-[11px] font-mono text-slate-300 flex justify-between">
                      <span>{formatNumber(tenant.monthly_tokens_used)}</span>
                      <span className="text-slate-500">/ {formatNumber(tenant.monthly_token_limit)}</span>
                    </div>
                  </div>

                  {/* Daily Budget USD & JPY */}
                  <div className="bg-slate-950/60 border border-slate-800/80 rounded-lg p-3">
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="text-slate-400">{t('Daily Budget', '日次予算 (USD/JPY)')}</span>
                      <span className="font-mono text-cyan-300 font-semibold">
                        {dailyUsdPct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden mb-1.5">
                      <div
                        className={`h-full transition-all duration-300 ${getProgressColor(dailyUsdPct)}`}
                        style={{ width: `${dailyUsdPct}%` }}
                      />
                    </div>
                    <div className="text-[11px] font-mono flex justify-between text-slate-200">
                      <span>
                        {formatUSD(tenant.daily_usd_used)} / {formatUSD(tenant.daily_usd_limit)}
                      </span>
                      <span className="text-slate-400">
                        {formatJPY(tenant.daily_jpy_used)} / {formatJPY(tenant.daily_jpy_limit)}
                      </span>
                    </div>
                  </div>

                  {/* Monthly Budget USD & JPY */}
                  <div className="bg-slate-950/60 border border-slate-800/80 rounded-lg p-3">
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="text-slate-400">{t('Monthly Budget', '月次予算 (USD/JPY)')}</span>
                      <span className="font-mono text-cyan-300 font-semibold">
                        {monthlyUsdPct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden mb-1.5">
                      <div
                        className={`h-full transition-all duration-300 ${getProgressColor(monthlyUsdPct)}`}
                        style={{ width: `${monthlyUsdPct}%` }}
                      />
                    </div>
                    <div className="text-[11px] font-mono flex justify-between text-slate-200">
                      <span>
                        {formatUSD(tenant.monthly_usd_used)} / {formatUSD(tenant.monthly_usd_limit)}
                      </span>
                      <span className="text-slate-400">
                        {formatJPY(tenant.monthly_jpy_used)} / {formatJPY(tenant.monthly_jpy_limit)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Action Buttons */}
                <div className="flex flex-wrap items-center justify-end gap-2 pt-1 border-t border-slate-800/80">
                  <button
                    type="button"
                    onClick={() => openEditModal(tenant)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-medium transition cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5 text-cyan-400" />
                    {t('Edit Quota', '上限を編集')}
                  </button>
                  <button
                    type="button"
                    disabled={resettingTenantId === tenant.id}
                    onClick={() => handleResetTenant(tenant)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 border border-rose-500/30 text-xs font-medium transition cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw
                      className={`w-3.5 h-3.5 ${resettingTenantId === tenant.id ? 'animate-spin' : ''}`}
                    />
                    {t('Reset Usage & Breaker', '使用量・ブレーカーをリセット')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Section 2: API Key Vault & Issuance */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-amber-400" />
              {t(
                'API Key Vault (gk_live_... SHA-256 Zero-Plaintext Storage)',
                'APIキー管理ボールト (gk_live_... SHA-256 ハッシュ保管)'
              )}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {t(
                'Keys authenticate callers via Authorization: Bearer gk_live_... or X-GateKeep-Key and bind Principal identity (User, Tenant, Role).',
                'Authorization: Bearer gk_live_... または X-GateKeep-Key で呼び出し元を認証し、ユーザー・テナント・RBACロールを強制バインドします。'
              )}
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/10 text-emerald-300 border border-emerald-500/25 text-xs font-mono">
            <ShieldCheck className="w-3.5 h-3.5" />
            crypto/subtle Constant-Time SHA-256
          </span>
        </div>

        {/* One-Time Secret Reveal Banner */}
        {revealedKey && (
          <div className="rounded-xl bg-emerald-950/60 border-2 border-emerald-500/60 p-4 space-y-3 shadow-lg shadow-emerald-950/40">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 text-emerald-300 font-semibold text-sm">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                {t(
                  'One-Time Secret Key Reveal — Copy Now! Plaintext is NEVER stored on disk.',
                  'ワンタイム秘密キー表示 — 今すぐコピーしてください！平文キーはディスクに一切保存されません。'
                )}
              </div>
              <button
                type="button"
                onClick={() => setRevealedKey(null)}
                className="text-slate-400 hover:text-slate-200 cursor-pointer"
                title="Dismiss"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <code className="flex-1 min-w-[260px] px-3.5 py-2.5 rounded-lg bg-slate-950 border border-emerald-500/40 font-mono text-sm text-emerald-300 select-all break-all">
                {revealedKey.plaintext}
              </code>
              <button
                type="button"
                onClick={handleCopyRevealedKey}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition cursor-pointer"
              >
                {copiedSecret ? (
                  <>
                    <Check className="w-4 h-4" />
                    {t('Copied!', 'コピー完了!')}
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" />
                    {t('Copy Secret Key', 'キーをコピー')}
                  </>
                )}
              </button>
            </div>

            <div className="text-[11px] text-slate-300 font-mono">
              {t(
                'Security Notice: GateKeep computed the hex SHA-256 digest and persisted only the hash + 16-char prefix in SQLite WAL.',
                'セキュリティ通知: GateKeepはSHA-256ハッシュ値と先頭プレフィックスのみをSQLite WALに保存しました。このキーは再表示できません。'
              )}
            </div>
          </div>
        )}

        {/* Issue New API Key Form */}
        <form
          onSubmit={handleIssueKey}
          className="grid grid-cols-1 md:grid-cols-12 gap-3 bg-slate-950/60 border border-slate-800 rounded-xl p-4 items-end"
        >
          <div className="md:col-span-3">
            <label className="block text-xs text-slate-400 mb-1">
              {t('Key Label', 'キー表示名 (Label)')}
            </label>
            <input
              type="text"
              required
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Dify Production App"
              className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div className="md:col-span-3">
            <label className="block text-xs text-slate-400 mb-1">
              {t('Principal User ID', 'ユーザーID (User ID)')}
            </label>
            <input
              type="text"
              required
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              placeholder="bot@company.jp"
              className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100 focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div className="md:col-span-2">
            <label className="block text-xs text-slate-400 mb-1">
              {t('Tenant', 'テナント')}
            </label>
            <select
              value={tenantId}
              onChange={(e) => setTenantId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100 focus:outline-none focus:border-emerald-500"
            >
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

          <div className="md:col-span-2">
            <label className="block text-xs text-slate-400 mb-1">
              {t('RBAC Role', 'RBAC ロール')}
            </label>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as 'developer' | 'admin' | 'viewer')}
              className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100 focus:outline-none focus:border-emerald-500"
            >
              <option value="developer">developer</option>
              <option value="admin">admin</option>
              <option value="viewer">viewer</option>
            </select>
          </div>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={issuingKey}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-4 h-4" />
              {issuingKey
                ? t('Issuing...', '発行中...')
                : t('Issue API Key', 'APIキーを発行')}
            </button>
          </div>
        </form>

        {/* Active & Revoked API Keys Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-400 border-b border-slate-800 font-mono text-[11px]">
                <th className="pb-2.5 pr-3">{t('Key Prefix', 'プレフィックス')}</th>
                <th className="pb-2.5 pr-3">{t('Label', 'ラベル')}</th>
                <th className="pb-2.5 pr-3">{t('User ID', 'ユーザーID')}</th>
                <th className="pb-2.5 pr-3">{t('Tenant', 'テナント')}</th>
                <th className="pb-2.5 pr-3">{t('Role', 'ロール')}</th>
                <th className="pb-2.5 pr-3">{t('Status', '状態')}</th>
                <th className="pb-2.5 pr-3">{t('Created', '作成日時')}</th>
                <th className="pb-2.5 pr-3">{t('Last Used', '最終利用')}</th>
                <th className="pb-2.5 text-right">{t('Action', '操作')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {keys.map((k) => (
                <tr
                  key={k.id}
                  className={`transition ${
                    k.revoked ? 'opacity-50 bg-slate-950/30' : 'hover:bg-slate-800/40'
                  }`}
                >
                  <td className="py-2.5 pr-3 font-mono text-amber-300 whitespace-nowrap">
                    {k.key_prefix}...
                  </td>
                  <td className="py-2.5 pr-3 text-slate-100 font-medium">{k.label}</td>
                  <td className="py-2.5 pr-3 font-mono text-slate-300">{k.user_id}</td>
                  <td className="py-2.5 pr-3 font-mono text-cyan-300">{k.tenant_id}</td>
                  <td className="py-2.5 pr-3">
                    <span
                      className={`inline-flex px-2 py-0.5 rounded border font-mono text-[11px] font-semibold ${getRoleBadgeClass(
                        k.role
                      )}`}
                    >
                      {k.role}
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 font-mono">
                    {k.revoked ? (
                      <span className="inline-flex px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[10px] font-semibold">
                        REVOKED
                      </span>
                    ) : (
                      <span className="inline-flex px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-semibold">
                        ACTIVE
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-slate-400 whitespace-nowrap">
                    {formatDateTime(k.created_at)}
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-slate-400 whitespace-nowrap">
                    {k.last_used_at ? formatDateTime(k.last_used_at) : t('Never', '未使用')}
                  </td>
                  <td className="py-2.5 text-right">
                    {!k.revoked && (
                      <button
                        type="button"
                        disabled={revokingId === k.id}
                        onClick={() => handleRevokeKey(k)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 text-[11px] font-medium transition cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3 h-3" />
                        {t('Revoke', '失効')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Edit Tenant Quota Modal */}
      {editingTenant && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  {t('Edit Tenant Quota Ceilings', 'テナント予算クォータ上限の編集')}
                </h3>
                <p className="text-xs text-slate-400 font-mono mt-0.5">
                  {editingTenant.name} ({editingTenant.id})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingTenant(null)}
                className="text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveQuota} className="space-y-3.5">
              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  {t('Daily Token Limit', '日次トークン上限')}
                </label>
                <input
                  type="number"
                  min={0}
                  step={1}
                  required
                  value={dailyTokenLimit}
                  onChange={(e) => setDailyTokenLimit(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 font-mono text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  {t('Monthly Token Limit', '月次トークン上限')}
                </label>
                <input
                  type="number"
                  min={0}
                  step={1}
                  required
                  value={monthlyTokenLimit}
                  onChange={(e) => setMonthlyTokenLimit(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 font-mono text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">
                    {t('Daily USD Limit ($)', '日次 USD 上限 ($)')}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.0001"
                    required
                    value={dailyUsdLimit}
                    onChange={(e) => setDailyUsdLimit(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 font-mono text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
                  />
                  <div className="mt-1 text-[11px] font-mono text-cyan-300">
                    ≈ {formatJPY((Number(dailyUsdLimit) || 0) * usdToJpy)}
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-slate-300 mb-1">
                    {t('Monthly USD Limit ($)', '月次 USD 上限 ($)')}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.0001"
                    required
                    value={monthlyUsdLimit}
                    onChange={(e) => setMonthlyUsdLimit(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 font-mono text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
                  />
                  <div className="mt-1 text-[11px] font-mono text-cyan-300">
                    ≈ {formatJPY((Number(monthlyUsdLimit) || 0) * usdToJpy)}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingTenant(null)}
                  className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium cursor-pointer"
                >
                  {t('Cancel', 'キャンセル')}
                </button>
                <button
                  type="submit"
                  disabled={savingQuota}
                  className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer disabled:opacity-50"
                >
                  {savingQuota
                    ? t('Saving...', '保存中...')
                    : t('Save Quota Ceilings', 'クォータ上限を保存')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
