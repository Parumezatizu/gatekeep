import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  EyeOff,
  FileCode2,
  Flame,
  Globe,
  Key,
  Lock,
  RefreshCw,
  Save,
  Server,
  Shield,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type {
  BreakerConfig,
  DLPConfig,
  PoliciesResponse,
  RBACConfig,
  ToastMessage,
} from '../types';
import { getRoleBadgeClass } from '../utils/format';

interface PoliciesGuardrailsTabProps {
  policies: PoliciesResponse | null;
  configHash: string;
  onConfigReloaded: (newHash?: string) => Promise<void>;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

export const PoliciesGuardrailsTab: React.FC<PoliciesGuardrailsTabProps> = ({
  policies,
  configHash,
  onConfigReloaded,
  onToast,
}) => {
  const { t } = useI18n();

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

  // Raw YAML Editor state
  const [yamlText, setYamlText] = useState('');
  const [rawHash, setRawHash] = useState('');
  const [loadingYaml, setLoadingYaml] = useState(false);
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
    try {
      const res = await api.getRawConfig();
      setYamlText(res.yaml || '');
      setRawHash(res.config_hash || '');
      setYamlFeedback(null);
    } catch (err) {
      onToast({
        kind: 'error',
        title: t('Failed to Load gatekeep.yaml', 'gatekeep.yaml の読み込みに失敗しました'),
        detail: err instanceof Error ? err.message : String(err),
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
      rules: prev.rules.map((r) =>
        r.id === ruleId ? { ...r, enabled: !r.enabled } : r
      ),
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
          [roleName]: {
            ...existing,
            rpm_limit: Math.max(1, rpm),
          },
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
        title: t(
          'Zero-Downtime Hot-Reload Complete',
          'ゼロダウンタイムでポリシーをホットリロードしました'
        ),
        detail: `Config Hash #${res.config_hash}`,
      });
      await onConfigReloaded(res.config_hash);
      await loadRawYaml();
    } catch (err) {
      onToast({
        kind: 'error',
        title: t('Policy Hot-Reload Rejected', 'ポリシーの適用に失敗しました'),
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
            'YAML schema, RE2 regular expressions, JWT secret entropy, and SSRF upstream checks passed!',
            'YAML構文・RE2正規表現・JWTエントロピー・SSRF上流検証をすべてクリアしました！'
          ),
        });
      } else {
        setYamlFeedback({
          kind: 'invalid',
          message: res.error || 'Invalid configuration',
        });
      }
    } catch (err) {
      setYamlFeedback({
        kind: 'invalid',
        message: err instanceof Error ? err.message : String(err),
      });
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
        message: `${t(
          'Saved & hot-reloaded atomically! New active hash:',
          'アトミック保存・ホットリロード完了！新しい設定ハッシュ:'
        )} #${res.config_hash}`,
      });
      onToast({
        kind: 'success',
        title: t('gatekeep.yaml Hot-Reloaded', 'gatekeep.yaml をホットリロードしました'),
        detail: `Config Hash #${res.config_hash}`,
      });
      await onConfigReloaded(res.config_hash);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setYamlFeedback({
        kind: 'invalid',
        message: msg,
      });
      onToast({
        kind: 'error',
        title: t('YAML Hot-Reload Blocked', 'YAMLの検証エラーにより適用を拒否しました'),
        detail: msg,
      });
    } finally {
      setSavingYaml(false);
    }
  };

  const enabledRulesCount = dlp.rules.filter((r) => r.enabled).length;
  const orderedRoles = ['admin', 'developer', 'viewer'].filter(
    (r) => rbac.roles[r] !== undefined
  );
  Object.keys(rbac.roles).forEach((r) => {
    if (!orderedRoles.includes(r)) orderedRoles.push(r);
  });

  const getCategoryStyle = (cat: string) => {
    switch (cat) {
      case 'secret':
        return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
      case 'pii':
        return 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30';
      default:
        return 'bg-purple-500/15 text-purple-300 border-purple-500/30';
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Sticky Action Bar for Structured Guardrail Policies */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 shadow-lg">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Shield className="w-4 h-4 text-emerald-400" />
              {t(
                'Zero-Downtime Security Policy & Guardrail Engine',
                'ゼロダウンタイム・セキュリティポリシー & ガードレール設定'
              )}
            </h2>
            <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 font-mono text-[11px] text-cyan-300">
              #{configHash || rawHash || 'live'}
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            {t(
              'Atomic pointer swap hot-reloads DLP rules, circuit breaker thresholds, and RBAC limits without dropping active SSE streams.',
              'アトミックポインタ切替により、進行中のSSEストリームを切断せずにDLP・ブレーカー・RBAC設定を即時反映します。'
            )}
          </p>
        </div>

        <button
          type="button"
          disabled={applyingPolicies}
          onClick={handleApplyPolicies}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition cursor-pointer disabled:opacity-50 shadow-md shadow-emerald-950/50"
        >
          <Save className="w-4 h-4" />
          {applyingPolicies
            ? t('Hot-Reloading...', 'ホットリロード中...')
            : t('Apply Guardrail Policies', 'ガードレール設定を即時適用')}
        </button>
      </div>

      {/* Section 1: DLP Guardrail Controls (Mode + 12 Rules) */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <EyeOff className="w-4 h-4 text-amber-400" />
              {t(
                'DLP Outbound Secret & PII Scanner (Linear-Time RE2 + Luhn Verification)',
                'DLP 機密情報・個人情報スキャナー (線形時間 RE2 エンジン + Luhn検証)'
              )}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {t(
                `${enabledRulesCount} of ${dlp.rules.length} detectors armed across API secrets, cloud tokens, Luhn-verified credit cards, and Japanese PII.`,
                `全 ${dlp.rules.length} ルール中 ${enabledRulesCount} ルールが有効（APIキー・クラウドトークン・Luhn検証クレジットカード・日本の個人情報対応）。`
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={dlp.enabled}
                onChange={(e) => setDlp((p) => ({ ...p, enabled: e.target.checked }))}
                className="accent-emerald-500"
              />
              <span className="font-medium text-slate-200">
                {t('DLP Scanner Enabled', 'DLPスキャン有効')}
              </span>
            </label>
            <button
              type="button"
              onClick={() => setAllRules(true)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 border border-slate-700 cursor-pointer"
            >
              {t('Enable All', '全ルール有効化')}
            </button>
          </div>
        </div>

        {/* Global DLP Mode Selector */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {(
            [
              {
                mode: 'redact' as const,
                title: t('Auto-Mask (redact)', '自動マスク (redact)'),
                badge: '[REDACTED:<RULE_ID>]',
                desc: t(
                  'Replaces secrets & PII in-flight and forwards sanitized prompt safely to upstream LLM.',
                  '機密・個人情報をインフライトで [REDACTED:...] に置換し、安全なプロンプトを上流LLMへ転送します。'
                ),
                accent: 'border-amber-500/60 bg-amber-500/10',
              },
              {
                mode: 'block' as const,
                title: t('Strict Reject (block)', '即時遮断 (block)'),
                badge: 'HTTP 400 Bad Request',
                desc: t(
                  'Fails closed immediately with 400 dlp_policy_violation if any enabled detector matches.',
                  '有効なルールに1件でも一致した場合、上流へ送信せず HTTP 400 で即座にリクエストを遮断します。'
                ),
                accent: 'border-rose-500/60 bg-rose-500/10',
              },
              {
                mode: 'audit_only' as const,
                title: t('Audit Only (audit_only)', '監査記録のみ (audit_only)'),
                badge: 'Log & Pass-Through',
                desc: t(
                  'Forwards payload unmodified while recording matched rule telemetry in SQLite audit log.',
                  'ペイロードを変更せずに転送しつつ、検出されたルール情報を監査ログに記録します。'
                ),
                accent: 'border-cyan-500/60 bg-cyan-500/10',
              },
            ]
          ).map((item) => {
            const active = dlp.mode === item.mode;
            return (
              <button
                key={item.mode}
                type="button"
                onClick={() => setDlp((p) => ({ ...p, mode: item.mode }))}
                className={`text-left rounded-xl p-3.5 border transition cursor-pointer ${
                  active
                    ? item.accent
                    : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="text-xs font-semibold text-slate-100">{item.title}</span>
                  <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-[10px] text-slate-300">
                    {item.badge}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">{item.desc}</p>
              </button>
            );
          })}
        </div>

        {/* 12 DLP Rule Toggle Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
          {dlp.rules.map((rule) => (
            <button
              key={rule.id}
              type="button"
              onClick={() => toggleRule(rule.id)}
              className={`text-left rounded-lg p-3 border transition cursor-pointer flex flex-col justify-between gap-2 ${
                rule.enabled
                  ? 'bg-slate-950/80 border-slate-700 hover:border-emerald-500/50'
                  : 'bg-slate-950/30 border-slate-800/60 opacity-55 hover:opacity-80'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <span className="font-mono text-[11px] font-semibold text-slate-100 break-all">
                  {rule.id}
                </span>
                <span
                  className={`w-8 h-4 rounded-full p-0.5 transition flex items-center shrink-0 ${
                    rule.enabled ? 'bg-emerald-500 justify-end' : 'bg-slate-700 justify-start'
                  }`}
                >
                  <span className="w-3 h-3 rounded-full bg-white" />
                </span>
              </div>

              <div className="text-xs text-slate-300">{rule.name}</div>

              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span
                  className={`px-1.5 py-0.5 rounded border font-mono text-[10px] uppercase ${getCategoryStyle(
                    rule.category
                  )}`}
                >
                  {rule.category}
                </span>
                {rule.id === 'CREDIT_CARD' && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono text-[10px]">
                    Luhn Checksum
                  </span>
                )}
                {rule.pattern && (
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 font-mono text-[10px] truncate max-w-[140px]">
                    /{rule.pattern}/
                  </span>
                )}
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Section 2: AI Agent Runaway Circuit Breaker Sliders */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Flame className="w-4 h-4 text-rose-400" />
              {t(
                'AI Agent Runaway Loop & Burst Circuit Breaker',
                'AIエージェント無限ループ・バースト遮断サーキットブレーカー'
              )}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {t(
                'Fingerprints canonical prompts via SHA-256 and trips into HTTP 429 OPEN state before infinite tool-call retries drain your LLM budget.',
                '正規化プロンプトをSHA-256で指紋化し、LangGraph / Dify / n8n の無限リトライループが予算を食い潰す前に HTTP 429 で遮断します。'
              )}
            </p>
          </div>

          <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={breaker.enabled}
              onChange={(e) => setBreaker((p) => ({ ...p, enabled: e.target.checked }))}
              className="accent-emerald-500"
            />
            <span className="font-medium text-slate-200">
              {t('Circuit Breaker Armed', 'ブレーカー有効')}
            </span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {/* Slider 1: identical_threshold */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-300 flex items-center gap-1.5">
                <Sliders className="w-3.5 h-3.5 text-rose-400" />
                {t('Identical Call Threshold', '同一プロンプト閾値')}
              </span>
              <span className="px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 font-mono font-bold">
                {breaker.identical_threshold} calls
              </span>
            </div>
            <input
              type="range"
              min={2}
              max={15}
              value={breaker.identical_threshold}
              onChange={(e) =>
                setBreaker((p) => ({ ...p, identical_threshold: Number(e.target.value) }))
              }
              className="w-full cursor-pointer"
            />
            <div className="flex justify-between text-[10px] font-mono text-slate-500">
              <span>2 (Strict)</span>
              <span>identical_threshold</span>
              <span>15</span>
            </div>
          </div>

          {/* Slider 2: window_seconds */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-300">
                {t('Loop Detection Window', 'ループ検知ウィンドウ')}
              </span>
              <span className="px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-mono font-bold">
                {breaker.window_seconds}s
              </span>
            </div>
            <input
              type="range"
              min={5}
              max={120}
              step={5}
              value={breaker.window_seconds}
              onChange={(e) =>
                setBreaker((p) => ({ ...p, window_seconds: Number(e.target.value) }))
              }
              className="w-full cursor-pointer"
            />
            <div className="flex justify-between text-[10px] font-mono text-slate-500">
              <span>5s</span>
              <span>window_seconds</span>
              <span>120s</span>
            </div>
          </div>

          {/* Slider 3: burst_max_requests */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-300">
                {t('Burst Max Requests', 'バースト最大要求数')}
              </span>
              <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-mono font-bold">
                {breaker.burst_max_requests} / {breaker.burst_window_seconds}s
              </span>
            </div>
            <input
              type="range"
              min={10}
              max={200}
              step={5}
              value={breaker.burst_max_requests}
              onChange={(e) =>
                setBreaker((p) => ({ ...p, burst_max_requests: Number(e.target.value) }))
              }
              className="w-full cursor-pointer"
            />
            <div className="flex justify-between text-[10px] font-mono text-slate-500">
              <span>10 reqs</span>
              <span>burst_max_requests</span>
              <span>200 reqs</span>
            </div>
          </div>

          {/* Slider 4: cooldown_seconds */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-300">
                {t('Open-Circuit Cooldown', '遮断クールダウン時間')}
              </span>
              <span className="px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 font-mono font-bold">
                {breaker.cooldown_seconds}s
              </span>
            </div>
            <input
              type="range"
              min={5}
              max={120}
              step={5}
              value={breaker.cooldown_seconds}
              onChange={(e) =>
                setBreaker((p) => ({ ...p, cooldown_seconds: Number(e.target.value) }))
              }
              className="w-full cursor-pointer"
            />
            <div className="flex justify-between text-[10px] font-mono text-slate-500">
              <span>5s</span>
              <span>cooldown_seconds</span>
              <span>120s</span>
            </div>
          </div>
        </div>
      </div>

      {/* Section 3: RBAC Role Matrix + Upstreams & OIDC SSO */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* RBAC Matrix */}
        <div className="xl:col-span-7 bg-slate-900/80 border border-slate-800 rounded-xl p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Lock className="w-4 h-4 text-indigo-400" />
              {t(
                'RBAC Role Matrix (Route Prefixes, Methods, LLM Models & RPM)',
                'RBAC ロール権限マトリクス (パス・HTTPメソッド・許可モデル・RPM制限)'
              )}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {t(
                'Untrusted client X-GateKeep-* headers are stripped at ingress before evaluating role permissions.',
                '外部からの偽装 X-GateKeep-* ヘッダーは最外層で完全除去された後、認証済みロール権限が適用されます。'
              )}
            </p>
          </div>

          <div className="space-y-3">
            {orderedRoles.map((roleName) => {
              const role = rbac.roles[roleName];
              if (!role) return null;
              return (
                <div
                  key={roleName}
                  className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`px-2.5 py-0.5 rounded border font-mono text-xs font-bold uppercase ${getRoleBadgeClass(
                        roleName
                      )}`}
                    >
                      {roleName}
                    </span>
                    <div className="flex items-center gap-2 text-xs font-mono">
                      <span className="text-slate-400">RPM Limit:</span>
                      <input
                        type="number"
                        min={1}
                        max={100000}
                        value={role.rpm_limit}
                        onChange={(e) => updateRoleRpm(roleName, Number(e.target.value))}
                        className="w-20 px-2 py-1 rounded bg-slate-900 border border-slate-700 text-right text-emerald-300 font-mono text-xs"
                      />
                      <span className="text-slate-500">req/min</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] font-mono">
                    <div>
                      <div className="text-slate-400 mb-1">{t('Allowed Prefixes', '許可パス')}:</div>
                      <div className="flex flex-wrap gap-1">
                        {role.allowed_prefixes.map((p) => (
                          <span
                            key={p}
                            className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/25"
                          >
                            {p}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div>
                      <div className="text-slate-400 mb-1">{t('Allowed Methods', '許可メソッド')}:</div>
                      <div className="flex flex-wrap gap-1">
                        {role.allowed_methods.map((m) => (
                          <span
                            key={m}
                            className="px-1.5 py-0.5 rounded bg-slate-800 text-cyan-300 border border-slate-700"
                          >
                            {m}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  {role.denied_prefixes && role.denied_prefixes.length > 0 && (
                    <div className="text-[11px] font-mono">
                      <span className="text-rose-400 mr-2">{t('Denied Prefixes', '明示拒否パス')}:</span>
                      <span className="inline-flex flex-wrap gap-1">
                        {role.denied_prefixes.map((dp) => (
                          <span
                            key={dp}
                            className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30"
                          >
                            {dp}
                          </span>
                        ))}
                      </span>
                    </div>
                  )}

                  <div className="text-[11px] font-mono">
                    <span className="text-slate-400 mr-2">{t('Allowed Models', '許可LLMモデル')}:</span>
                    <span className="inline-flex flex-wrap gap-1">
                      {role.allowed_models.map((mdl) => (
                        <span
                          key={mdl}
                          className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-200 border border-indigo-500/30"
                        >
                          {mdl}
                        </span>
                      ))}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Allowed Upstreams & OIDC SSO Discovery */}
        <div className="xl:col-span-5 space-y-4">
          {/* Allowed Upstreams */}
          <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Server className="w-4 h-4 text-cyan-400" />
                {t('Allowlisted OSS Upstreams', '許可済み上流 OSS ターゲット')}
              </h3>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono text-[10px]">
                <ShieldCheck className="w-3 h-3" />
                SSRF Guard
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs font-mono">
                <thead>
                  <tr className="text-left text-slate-400 border-b border-slate-800 text-[11px]">
                    <th className="pb-2 pr-2">{t('Service', 'サービス')}</th>
                    <th className="pb-2 pr-2">{t('Prefix', 'プレフィックス')}</th>
                    <th className="pb-2">{t('Target URL', '転送先URL')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {(policies?.upstreams ?? []).map((u) => (
                    <tr key={u.name} className="text-slate-200">
                      <td className="py-2 pr-2 font-semibold text-slate-100">{u.name}</td>
                      <td className="py-2 pr-2 text-emerald-300">{u.path_prefix}</td>
                      <td className="py-2 text-cyan-300 truncate max-w-[180px]">{u.target_url}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* OIDC SSO Discovery Summary */}
          <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Globe className="w-4 h-4 text-emerald-400" />
                {t('OIDC SSO Discovery (PKCE S256)', 'OIDC SSO 認証連携 (PKCE S256)')}
              </h3>
              <span
                className={`px-2 py-0.5 rounded border font-mono text-[10px] font-semibold ${
                  policies?.oidc?.enabled
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}
              >
                {policies?.oidc?.enabled ? 'ENABLED' : 'STANDBY (CONFIGURED)'}
              </span>
            </div>

            <div className="space-y-1.5 text-xs font-mono bg-slate-950/70 border border-slate-800 rounded-lg p-3">
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Provider:</span>
                <span className="text-slate-200 text-right truncate">
                  {policies?.oidc?.provider_name || 'Enterprise OIDC'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Issuer:</span>
                <span className="text-cyan-300 text-right truncate">
                  {policies?.oidc?.issuer_url || '—'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Client ID:</span>
                <span className="text-slate-200">{policies?.oidc?.client_id || '—'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Default Mapping:</span>
                <span className="text-emerald-300">
                  {policies?.oidc?.default_role || 'developer'} @{' '}
                  {policies?.oidc?.default_tenant || 'engineering'}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Section 4: Live gatekeep.yaml Monospace Code Editor */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <FileCode2 className="w-4 h-4 text-cyan-400" />
              {t(
                'Live gatekeep.yaml Declarative Configuration Editor',
                'gatekeep.yaml 宣言的コンフィグ・ライブエディタ'
              )}
              {rawHash && (
                <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 font-mono text-[11px] text-slate-300">
                  #{rawHash}
                </span>
              )}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {t(
                'Validates YAML syntax, RE2 regex rules, JWT secret entropy, and SSRF cloud-metadata protections (169.254.169.254 / metadata.google.internal) before atomic reload.',
                'YAML構文・RE2正規表現・JWTシークレット長・クラウドメタデータSSRF防止 (169.254.169.254等) を事前検証し、安全にホットリロードします。'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={loadRawYaml}
              disabled={loadingYaml}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-medium cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingYaml ? 'animate-spin' : ''}`} />
              {t('Reload File', '再読込')}
            </button>

            <button
              type="button"
              onClick={handleValidateYaml}
              disabled={validatingYaml}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/35 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <Key className="w-3.5 h-3.5" />
              {validatingYaml
                ? t('Validating...', '検証中...')
                : t('Validate YAML', 'Validate YAML (検証)')}
            </button>

            <button
              type="button"
              onClick={handleSaveYaml}
              disabled={savingYaml}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              {savingYaml
                ? t('Saving...', '適用中...')
                : t('Save & Hot-Reload', 'Save & Hot-Reload (保存・即時反映)')}
            </button>
          </div>
        </div>

        {yamlFeedback && (
          <div
            className={`rounded-lg px-3.5 py-2.5 border text-xs font-mono flex items-start gap-2 ${
              yamlFeedback.kind === 'invalid'
                ? 'bg-rose-950/60 border-rose-500/50 text-rose-200'
                : 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200'
            }`}
          >
            {yamlFeedback.kind === 'invalid' ? (
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            )}
            <span className="break-all">{yamlFeedback.message}</span>
          </div>
        )}

        <div className="relative">
          <textarea
            value={yamlText}
            onChange={(e) => setYamlText(e.target.value)}
            spellCheck={false}
            rows={18}
            aria-label="gatekeep.yaml editor"
            className="w-full rounded-xl bg-slate-950 border border-slate-800 p-4 font-mono text-xs leading-relaxed text-slate-200 focus:outline-none focus:border-cyan-500 resize-y"
          />
        </div>
      </div>
    </div>
  );
};
