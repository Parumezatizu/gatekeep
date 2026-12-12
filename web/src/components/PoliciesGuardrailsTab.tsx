import React, { useEffect, useState } from 'react';
import { Check, RefreshCw, Save } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type {
  BreakerConfig,
  DLPConfig,
  PoliciesResponse,
  RBACConfig,
  ToastMessage,
} from '../types';

interface PoliciesGuardrailsTabProps {
  policies: PoliciesResponse | null;
  configHash: string;
  loading: boolean;
  error: string | null;
  onConfigReloaded: (newHash?: string) => Promise<void>;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

type PolicySubTab = 'structured' | 'yaml';

export const PoliciesGuardrailsTab: React.FC<PoliciesGuardrailsTabProps> = ({
  policies,
  configHash,
  loading,
  error,
  onConfigReloaded,
  onToast,
}) => {
  const { t } = useI18n();
  const [subTab, setSubTab] = useState<PolicySubTab>('structured');

  const [dlp, setDlp] = useState<DLPConfig>({
    enabled: true,
    mode: 'redact',
    scan_requests: true,
    rules: [],
  });

  const [breaker, setBreaker] = useState<BreakerConfig>({
    enabled: true,
    identical_threshold: 4,
    window_seconds: 30,
    burst_max_requests: 40,
    burst_window_seconds: 10,
    cooldown_seconds: 20,
  });

  const [rbac, setRbac] = useState<RBACConfig>({ roles: {} });
  const [applyingPolicies, setApplyingPolicies] = useState(false);

  const [yamlText, setYamlText] = useState('');
  const [rawHash, setRawHash] = useState('');
  const [loadingYaml, setLoadingYaml] = useState(false);
  const [yamlLoadError, setYamlLoadError] = useState<string | null>(null);
  const [validatingYaml, setValidatingYaml] = useState(false);
  const [savingYaml, setSavingYaml] = useState(false);
  const [yamlFeedback, setYamlFeedback] = useState<{
    kind: 'valid' | 'invalid' | 'reloaded';
    message: string;
  } | null>(null);

  useEffect(() => {
    if (policies) {
      setDlp({
        enabled: policies.dlp.enabled,
        mode: policies.dlp.mode,
        scan_requests: policies.dlp.scan_requests,
        rules: policies.dlp.rules.map((r) => ({ ...r })),
      });
      setBreaker({ ...policies.breaker });
      setRbac({
        roles: Object.fromEntries(
          Object.entries(policies.rbac.roles).map(([k, v]) => [
            k,
            {
              ...v,
              allowed_prefixes: [...(v.allowed_prefixes ?? [])],
              denied_prefixes: [...(v.denied_prefixes ?? [])],
              allowed_methods: [...(v.allowed_methods ?? [])],
              allowed_models: [...(v.allowed_models ?? [])],
            },
          ])
        ),
      });
    }
  }, [policies]);

  const loadRawYaml = async () => {
    setLoadingYaml(true);
    setYamlLoadError(null);
    try {
      const res = await api.getRawConfig();
      setYamlText(res.yaml || '');
      setRawHash(res.config_hash || '');
      setYamlFeedback(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setYamlLoadError(msg);
      onToast({
        kind: 'error',
        title: t('Failed to Load gatekeep.yaml', 'gatekeep.yaml の読み込みに失敗しました'),
        detail: msg,
      });
    } finally {
      setLoadingYaml(false);
    }
  };

  useEffect(() => {
    void loadRawYaml();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleRule = (ruleId: string) => {
    setDlp((prev) => ({
      ...prev,
      rules: prev.rules.map((r) => (r.id === ruleId ? { ...r, enabled: !r.enabled } : r)),
    }));
  };

  const setAllRules = (enabled: boolean) => {
    setDlp((prev) => ({
      ...prev,
      rules: prev.rules.map((r) => ({ ...r, enabled })),
    }));
  };

  const updateRoleRpm = (roleName: string, rpm: number) => {
    setRbac((prev) => {
      const existing = prev.roles[roleName];
      if (!existing) return prev;
      return {
        roles: {
          ...prev.roles,
          [roleName]: { ...existing, rpm_limit: Math.max(1, rpm) },
        },
      };
    });
  };

  const handleApplyPolicies = async () => {
    setApplyingPolicies(true);
    try {
      const res = await api.updatePolicies({
        dlp,
        breaker,
        rbac,
        upstreams: policies?.upstreams ?? [],
      });
      onToast({
        kind: 'success',
        title: t('Policies Hot-Reloaded', 'ポリシーをホットリロードしました'),
        detail: `#${res.config_hash.slice(0, 10)}`,
      });
      await onConfigReloaded(res.config_hash);
      await loadRawYaml();
    } catch (err) {
      onToast({
        kind: 'error',
        title: t('Policy Update Failed', 'ポリシーの適用に失敗しました'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setApplyingPolicies(false);
    }
  };

  const handleValidateYaml = async () => {
    setValidatingYaml(true);
    setYamlFeedback(null);
    try {
      const res = await api.validateRawConfig(yamlText);
      if (res.valid) {
        setYamlFeedback({
          kind: 'valid',
          message: t(
            'Validation passed: YAML schema, RE2 patterns, JWT secret, and SSRF checks OK.',
            '検証OK: YAML構文・RE2正規表現・JWTシークレット・SSRFチェックをすべて通過しました。'
          ),
        });
      } else {
        setYamlFeedback({ kind: 'invalid', message: res.error || 'Invalid configuration' });
      }
    } catch (err) {
      setYamlFeedback({ kind: 'invalid', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setValidatingYaml(false);
    }
  };

  const handleSaveYaml = async () => {
    setSavingYaml(true);
    setYamlFeedback(null);
    try {
      const res = await api.saveRawConfig(yamlText);
      setRawHash(res.config_hash);
      setYamlFeedback({
        kind: 'reloaded',
        message: `${t('Saved & hot-reloaded. Active hash:', '保存・即時反映が完了しました。現在の設定ハッシュ:')} #${res.config_hash.slice(0, 10)}`,
      });
      onToast({
        kind: 'success',
        title: t('gatekeep.yaml Hot-Reloaded', 'gatekeep.yaml をホットリロードしました'),
        detail: `#${res.config_hash.slice(0, 10)}`,
      });
      await onConfigReloaded(res.config_hash);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setYamlFeedback({ kind: 'invalid', message: msg });
      onToast({
        kind: 'error',
        title: t('YAML Hot-Reload Rejected', 'YAML検証エラーにより適用を拒否しました'),
        detail: msg,
      });
    } finally {
      setSavingYaml(false);
    }
  };

  if (loading && !policies) {
    return (
      <section aria-busy="true" className="flex flex-col gap-4">
        <div className="ui-card" style={{ height: '280px' }}>
          <div style={{ width: '100%', height: '100%', borderRadius: '6px', backgroundColor: 'var(--bg-inset)' }} />
        </div>
      </section>
    );
  }

  if (error && !policies) {
    return (
      <section role="alert" className="ui-card flex flex-wrap items-center justify-between gap-4" style={{ borderColor: 'var(--danger-border)' }}>
        <div className="flex flex-col gap-1">
          <div className="inline-flex items-center gap-2">
            <span className="ui-dot ui-dot-danger" />
            <span style={{ fontWeight: 600, fontSize: 'var(--text-base)' }}>
              {t('Unable to load security policies', 'セキュリティポリシーの取得に失敗しました')}
            </span>
          </div>
          <div style={{ color: 'var(--fg-secondary)' }}>{error}</div>
        </div>
        <button type="button" className="ui-btn ui-btn-sm ui-btn-secondary" onClick={() => void onConfigReloaded()}>
          {t('Retry', '再試行')}
        </button>
      </section>
    );
  }

  if (!policies) {
    return (
      <section className="ui-card" style={{ padding: '24px' }}>
        <span style={{ color: 'var(--fg-muted)' }}>{t('No policy configuration loaded.', 'ポリシー設定が読み込まれていません。')}</span>
      </section>
    );
  }

  const enabledRulesCount = dlp.rules.filter((r) => r.enabled).length;
  const orderedRoles = ['admin', 'developer', 'viewer'].filter((r) => rbac.roles[r] !== undefined);
  Object.keys(rbac.roles).forEach((r) => {
    if (!orderedRoles.includes(r)) orderedRoles.push(r);
  });
  const activeHashShort = (configHash || rawHash || 'live').slice(0, 10);

  return (
    <div className="flex flex-col gap-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="gk-subtabs" role="tablist" aria-label={t('Policy editor mode', '設定モード')}>
          <button type="button" role="tab" aria-selected={subTab === 'structured'} className="gk-subtab-btn" onClick={() => setSubTab('structured')}>
            {t('Guardrail Rules', 'ガードレール設定')}
          </button>
          <button type="button" role="tab" aria-selected={subTab === 'yaml'} className="gk-subtab-btn" onClick={() => setSubTab('yaml')}>
            {t('Declarative YAML (gatekeep.yaml)', 'YAML ライブ編集 (gatekeep.yaml)')}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}>
            {t('Active hash:', '現在のハッシュ:')}{' '}
            <code className="font-code" style={{ color: 'var(--fg-secondary)' }}>#{activeHashShort}</code>
          </span>

          {subTab === 'structured' ? (
            <button type="button" disabled={applyingPolicies} onClick={() => void handleApplyPolicies()} className="ui-btn ui-btn-primary">
              <Save className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{applyingPolicies ? t('Applying…', '適用中…') : t('Apply Policies', 'ポリシーを適用')}</span>
            </button>
          ) : (
            <>
              <button type="button" onClick={() => void loadRawYaml()} disabled={loadingYaml} className="ui-btn ui-btn-sm ui-btn-ghost">
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t('Reload', '再読込')}</span>
              </button>
              <button type="button" onClick={() => void handleValidateYaml()} disabled={validatingYaml || loadingYaml || Boolean(yamlLoadError)} className="ui-btn ui-btn-sm ui-btn-secondary">
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{validatingYaml ? t('Validating…', '検証中…') : t('Validate YAML', '構文検証')}</span>
              </button>
              <button type="button" onClick={() => void handleSaveYaml()} disabled={savingYaml || loadingYaml || Boolean(yamlLoadError)} className="ui-btn ui-btn-primary">
                <Save className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{savingYaml ? t('Saving…', '保存中…') : t('Save & Hot-Reload', '保存して即時反映')}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {subTab === 'structured' ? (
        <div className="flex flex-col gap-4 min-w-0">
          <section className="ui-table-card" aria-label={t('DLP detectors', 'DLP検出ルール')}>
            <div className="flex flex-wrap items-center justify-between gap-3" style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-default)' }}>
              <div className="flex flex-wrap items-center gap-3">
                <h2 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 600 }}>
                  {t('DLP Secret & PII Detectors', 'DLP 機密・個人情報スキャナー')}
                </h2>
                <span className="tabular-nums" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}>
                  {enabledRulesCount} / {dlp.rules.length} {t('enabled', '有効')}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="inline-flex items-center gap-2">
                  <button type="button" role="switch" aria-checked={dlp.enabled} aria-label={t('DLP Scanner Enabled', 'DLPスキャン有効')} className="ui-switch" onClick={() => setDlp((p) => ({ ...p, enabled: !p.enabled }))}>
                    <span className="ui-switch-thumb" />
                  </button>
                  <span style={{ fontSize: 'var(--text-sm)', fontWeight: 500 }}>
                    {dlp.enabled ? t('Scanner Armed', 'スキャン有効') : t('Scanner Off', 'スキャン無効')}
                  </span>
                </div>

                <div className="ui-segmented ui-segmented-sm" role="group" aria-label={t('DLP action mode', 'DLP動作モード')}>
                  {(
                    [
                      { mode: 'redact' as const, en: 'Auto-Mask (redact)', ja: '自動マスク (redact)' },
                      { mode: 'block' as const, en: 'Reject (block)', ja: '即時遮断 (block)' },
                      { mode: 'audit_only' as const, en: 'Audit Only', ja: '監査記録のみ' },
                    ]
                  ).map((m) => (
                    <button key={m.mode} type="button" className="ui-segmented-btn" aria-pressed={dlp.mode === m.mode} onClick={() => setDlp((p) => ({ ...p, mode: m.mode }))}>
                      {t(m.en, m.ja)}
                    </button>
                  ))}
                </div>

                <button type="button" onClick={() => setAllRules(true)} className="ui-btn ui-btn-sm ui-btn-secondary">
                  {t('Enable All', 'すべて有効化')}
                </button>
              </div>
            </div>

            <div className="w-full overflow-x-auto">
              <table className="ui-table">
                <thead>
                  <tr>
                    <th scope="col">{t('Rule ID', 'ルールID')}</th>
                    <th scope="col">{t('Detector Name', '検出対象')}</th>
                    <th scope="col">{t('Category', '分類')}</th>
                    <th scope="col">{t('Verification / Pattern', '検証方式 / パターン')}</th>
                    <th scope="col" className="is-right">{t('Active', '有効')}</th>
                  </tr>
                </thead>
                <tbody>
                  {dlp.rules.map((rule) => (
                    <tr key={rule.id} style={{ opacity: rule.enabled ? 1 : 0.55 }}>
                      <td className="font-code" style={{ fontSize: 'var(--text-sm)', fontWeight: 500, whiteSpace: 'nowrap' }}>{rule.id}</td>
                      <td>{rule.name}</td>
                      <td style={{ color: 'var(--fg-secondary)', whiteSpace: 'nowrap' }}>
                        {rule.category === 'secret' ? t('Secret', '機密キー') : rule.category === 'pii' ? t('PII', '個人情報') : t('Custom', 'カスタム')}
                      </td>
                      <td className="font-code" style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>
                        {rule.id === 'CREDIT_CARD' ? 'RE2 + Luhn checksum' : rule.pattern ? `/${rule.pattern}/` : `builtin:${rule.builtin || rule.id.toLowerCase()}`}
                      </td>
                      <td className="is-right">
                        <button type="button" role="switch" aria-checked={rule.enabled} aria-label={`${rule.id} ${rule.name}`} className="ui-switch" onClick={() => toggleRule(rule.id)}>
                          <span className="ui-switch-thumb" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
            <section className="ui-table-card xl:col-span-5" aria-label={t('Circuit breaker thresholds', 'サーキットブレーカー閾値')}>
              <div className="flex items-center justify-between gap-3" style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-default)' }}>
                <h2 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 600 }}>
                  {t('Runaway Loop Circuit Breaker', '無限ループ・バースト遮断')}
                </h2>
                <div className="inline-flex items-center gap-2">
                  <button type="button" role="switch" aria-checked={breaker.enabled} aria-label={t('Circuit Breaker Armed', 'サーキットブレーカー有効')} className="ui-switch" onClick={() => setBreaker((p) => ({ ...p, enabled: !p.enabled }))}>
                    <span className="ui-switch-thumb" />
                  </button>
                  <span style={{ fontSize: 'var(--text-sm)', fontWeight: 500 }}>
                    {breaker.enabled ? t('Armed', '有効') : t('Off', '無効')}
                  </span>
                </div>
              </div>

              <div>
                {[
                  {
                    id: 'gk-brk-identical',
                    label: t('Identical Prompt Threshold', '同一プロンプト連続閾値'),
                    valueLabel: `${breaker.identical_threshold} ${t('calls', '回')}`,
                    min: 2,
                    max: 15,
                    step: 1,
                    value: breaker.identical_threshold,
                    onChange: (v: number) => setBreaker((p) => ({ ...p, identical_threshold: v })),
                  },
                  {
                    id: 'gk-brk-window',
                    label: t('Detection Window', 'ループ検知ウィンドウ'),
                    valueLabel: `${breaker.window_seconds} s`,
                    min: 5,
                    max: 120,
                    step: 5,
                    value: breaker.window_seconds,
                    onChange: (v: number) => setBreaker((p) => ({ ...p, window_seconds: v })),
                  },
                  {
                    id: 'gk-brk-burst',
                    label: t('Burst Limit', 'バースト最大要求数'),
                    valueLabel: `${breaker.burst_max_requests} / ${breaker.burst_window_seconds}s`,
                    min: 10,
                    max: 200,
                    step: 5,
                    value: breaker.burst_max_requests,
                    onChange: (v: number) => setBreaker((p) => ({ ...p, burst_max_requests: v })),
                  },
                  {
                    id: 'gk-brk-cooldown',
                    label: t('Cooldown Duration', '遮断クールダウン時間'),
                    valueLabel: `${breaker.cooldown_seconds} s`,
                    min: 5,
                    max: 120,
                    step: 5,
                    value: breaker.cooldown_seconds,
                    onChange: (v: number) => setBreaker((p) => ({ ...p, cooldown_seconds: v })),
                  },
                ].map((row, idx, arr) => (
                  <div key={row.id} style={{ padding: '12px 18px', borderBottom: idx < arr.length - 1 ? '1px solid var(--border-subtle)' : 'none', opacity: breaker.enabled ? 1 : 0.55 }}>
                    <div className="flex items-center justify-between gap-3 mb-1.5">
                      <label htmlFor={row.id} style={{ fontSize: 'var(--text-dense)', fontWeight: 500 }}>{row.label}</label>
                      <span className="tabular-nums" style={{ fontWeight: 600, color: 'var(--fg-primary)' }}>{row.valueLabel}</span>
                    </div>
                    <input id={row.id} type="range" min={row.min} max={row.max} step={row.step} value={row.value} onChange={(e) => row.onChange(Number(e.target.value))} style={{ width: '100%', cursor: 'pointer' }} />
                  </div>
                ))}
              </div>
            </section>

            <div className="xl:col-span-7 flex flex-col gap-4 min-w-0">
              <section className="ui-table-card" aria-label={t('RBAC role matrix', 'RBACロール権限')}>
                <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-default)' }}>
                  <h2 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 600 }}>
                    {t('RBAC Role Matrix', 'RBAC ロール別権限 & レート制限')}
                  </h2>
                </div>
                <div className="w-full overflow-x-auto">
                  <table className="ui-table">
                    <thead>
                      <tr>
                        <th scope="col">{t('Role', 'ロール')}</th>
                        <th scope="col">{t('Allowed Routes', '許可パス')}</th>
                        <th scope="col">{t('Denied Routes', '拒否パス')}</th>
                        <th scope="col">{t('Methods', 'メソッド')}</th>
                        <th scope="col" className="is-right">{t('RPM Limit', '上限 (req/min)')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {orderedRoles.map((roleName) => {
                        const r = rbac.roles[roleName];
                        if (!r) return null;
                        return (
                          <tr key={roleName}>
                            <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{roleName}</td>
                            <td className="font-code" style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-secondary)' }}>{r.allowed_prefixes.join(', ')}</td>
                            <td className="font-code" style={{ fontSize: 'var(--text-xs)', color: r.denied_prefixes && r.denied_prefixes.length > 0 ? 'var(--danger-fg)' : 'var(--fg-muted)' }}>
                              {r.denied_prefixes && r.denied_prefixes.length > 0 ? r.denied_prefixes.join(', ') : '—'}
                            </td>
                            <td className="font-code" style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)' }}>{r.allowed_methods.join(', ')}</td>
                            <td className="is-right">
                              <input type="number" min={1} max={100000} aria-label={`${roleName} RPM limit`} value={r.rpm_limit} onChange={(e) => updateRoleRpm(roleName, Number(e.target.value))} className="ui-input ui-input-sm tabular-nums" style={{ width: '88px', textAlign: 'right' }} />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="ui-table-card" aria-label={t('Upstreams and OIDC', '接続先上流・OIDC設定')}>
                <div className="flex flex-wrap items-center justify-between gap-2" style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-default)' }}>
                  <h2 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 600 }}>
                    {t('Allowlisted Upstreams & OIDC SSO', '許可済み上流ターゲット & OIDC 連携')}
                  </h2>
                  <span className="inline-flex items-center gap-1.5" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)' }}>
                    <span className={`ui-dot ${policies.oidc?.enabled ? 'ui-dot-success' : 'ui-dot-neutral'}`} />
                    <span>OIDC: {policies.oidc?.enabled ? t('Enabled', '有効') : t('Standby', '待機中')}</span>
                  </span>
                </div>
                <div className="w-full overflow-x-auto">
                  <table className="ui-table">
                    <thead>
                      <tr>
                        <th scope="col">{t('Service', 'サービス')}</th>
                        <th scope="col">{t('Route Prefix', 'プレフィックス')}</th>
                        <th scope="col">{t('Target URL', '転送先 URL')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(policies.upstreams ?? []).map((u) => (
                        <tr key={u.name}>
                          <td style={{ fontWeight: 500 }}>{u.name}</td>
                          <td className="font-code" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)' }}>{u.path_prefix}</td>
                          <td className="font-code" style={{ fontSize: 'var(--text-sm)', color: 'var(--fg-muted)' }}>{u.target_url}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3" style={{ padding: '10px 18px', backgroundColor: 'var(--bg-subtle)', borderTop: '1px solid var(--border-default)', fontSize: 'var(--text-sm)', color: 'var(--fg-secondary)' }}>
                  <span>{t('OIDC Provider:', 'OIDC プロバイダ:')} <span style={{ color: 'var(--fg-primary)', fontWeight: 500 }}>{policies.oidc?.provider_name || '—'}</span></span>
                  <span>{t('Default Mapping:', '既定ロール:')} <span style={{ color: 'var(--fg-primary)', fontWeight: 500 }}>{policies.oidc?.default_role || 'developer'} @ {policies.oidc?.default_tenant || 'engineering'}</span></span>
                </div>
              </section>
            </div>
          </div>
        </div>
      ) : (
        <section className="ui-table-card" aria-label={t('YAML configuration editor', 'YAML設定エディタ')}>
          {yamlFeedback && (
            <div role="status" style={{ padding: '10px 18px', backgroundColor: 'var(--bg-inset)', borderBottom: '1px solid var(--border-default)', borderLeft: `2px solid ${yamlFeedback.kind === 'invalid' ? 'var(--danger-solid)' : 'var(--success-solid)'}`, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span className={`ui-dot ${yamlFeedback.kind === 'invalid' ? 'ui-dot-danger' : 'ui-dot-success'}`} />
              <span style={{ color: yamlFeedback.kind === 'invalid' ? 'var(--danger-fg)' : 'var(--fg-primary)', wordBreak: 'break-word' }}>{yamlFeedback.message}</span>
            </div>
          )}
          {loadingYaml && !yamlText ? (
            <div style={{ padding: '28px 18px', color: 'var(--fg-muted)' }}>
              {t('Loading gatekeep.yaml…', 'gatekeep.yaml を読み込み中…')}
            </div>
          ) : yamlLoadError && !yamlText ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3" style={{ padding: '18px' }}>
              <div className="inline-flex items-center gap-2" style={{ color: 'var(--danger-fg)' }}>
                <span className="ui-dot ui-dot-danger" />
                <span>{yamlLoadError}</span>
              </div>
              <button type="button" onClick={() => void loadRawYaml()} className="ui-btn ui-btn-sm ui-btn-secondary">{t('Retry Load', '再読込')}</button>
            </div>
          ) : (
            <div style={{ padding: '14px 18px' }}>
              <textarea value={yamlText} onChange={(e) => setYamlText(e.target.value)} spellCheck={false} rows={22} aria-label="gatekeep.yaml editor" className="ui-textarea font-code" style={{ width: '100%', resize: 'vertical' }} />
            </div>
          )}
        </section>
      )}
    </div>
  );
};
