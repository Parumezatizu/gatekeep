import React from 'react';
import type { ActionStatus } from '../types';

export function formatNumber(n: number | undefined | null): string {
  if (n === undefined || n === null || Number.isNaN(n)) return '0';
  return new Intl.NumberFormat('en-US').format(Math.round(n));
}

export function formatCompactTokens(n: number | undefined | null): string {
  if (!n || Number.isNaN(n)) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return formatNumber(n);
}

export function formatUSD(usd: number | undefined | null): string {
  const val = usd ?? 0;
  if (val === 0) return '$0.0000';
  if (val < 0.01) return `$${val.toFixed(5)}`;
  if (val < 1) return `$${val.toFixed(4)}`;
  return `$${val.toFixed(2)}`;
}

export function formatJPY(jpy: number | undefined | null): string {
  const val = jpy ?? 0;
  if (val === 0) return '¥0.00';
  if (val < 1) return `¥${val.toFixed(3)}`;
  if (val < 100) return `¥${val.toFixed(2)}`;
  return `¥${new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(val)}`;
}

export function formatLatency(ms: number | undefined | null): string {
  const val = ms ?? 0;
  return `${val.toFixed(2)} ms`;
}

export function formatTimeShort(iso: string | undefined | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('en-GB', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatDateTime(iso: string | undefined | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatCountdown(iso: string | undefined | null): string {
  if (!iso) return '—';
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return '—';
  const diffMs = target - Date.now();
  if (diffMs <= 0) return 'Resetting soon';
  const totalMin = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function formatUptime(sec: number | undefined | null): string {
  const s = Math.max(0, Math.floor(sec ?? 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

export interface VerdictMeta {
  dotClass: 'ui-dot-success' | 'ui-dot-warning' | 'ui-dot-danger' | 'ui-dot-neutral';
  textColor: string;
  weight: 400 | 500;
  enLabel: string;
  jaLabel: string;
}

/**
 * Playbook-compliant verdict representation:
 * 6px solid status dot + plain text contrast (zero translucent colored border chips).
 */
export function getVerdictMeta(action: ActionStatus | string, statusCode?: number): VerdictMeta {
  const code = statusCode || 200;
  switch (action) {
    case 'allowed':
      return {
        dotClass: 'ui-dot-success',
        textColor: 'var(--fg-primary)',
        weight: 400,
        enLabel: `${code} Allowed`,
        jaLabel: `${code} 許可`,
      };
    case 'dlp_redacted':
      return {
        dotClass: 'ui-dot-warning',
        textColor: 'var(--warning-fg)',
        weight: 500,
        enLabel: `${code} DLP Redacted`,
        jaLabel: `${code} DLP マスク`,
      };
    case 'dlp_blocked':
      return {
        dotClass: 'ui-dot-danger',
        textColor: 'var(--danger-fg)',
        weight: 500,
        enLabel: `${code} DLP Blocked`,
        jaLabel: `${code} DLP 遮断`,
      };
    case 'quota_exceeded':
      return {
        dotClass: 'ui-dot-warning',
        textColor: 'var(--warning-fg)',
        weight: 500,
        enLabel: `${code} Quota Limit`,
        jaLabel: `${code} 予算上限`,
      };
    case 'breaker_tripped':
      return {
        dotClass: 'ui-dot-danger',
        textColor: 'var(--danger-fg)',
        weight: 500,
        enLabel: `${code} Loop Breaker`,
        jaLabel: `${code} ループ遮断`,
      };
    case 'rbac_denied':
      return {
        dotClass: 'ui-dot-danger',
        textColor: 'var(--danger-fg)',
        weight: 500,
        enLabel: `${code} RBAC Denied`,
        jaLabel: `${code} 権限拒否`,
      };
    case 'auth_failed':
      return {
        dotClass: 'ui-dot-danger',
        textColor: 'var(--danger-fg)',
        weight: 500,
        enLabel: `${code} Auth Failed`,
        jaLabel: `${code} 認証失敗`,
      };
    case 'upstream_error':
      return {
        dotClass: 'ui-dot-danger',
        textColor: 'var(--danger-fg)',
        weight: 500,
        enLabel: `${code} Upstream Error`,
        jaLabel: `${code} 上流エラー`,
      };
    default:
      return {
        dotClass: code >= 400 ? 'ui-dot-danger' : 'ui-dot-neutral',
        textColor: code >= 400 ? 'var(--danger-fg)' : 'var(--fg-secondary)',
        weight: code >= 400 ? 500 : 400,
        enLabel: `${code} ${String(action || 'Unknown')}`,
        jaLabel: `${code} ${String(action || '不明')}`,
      };
  }
}

/**
 * Safely renders text while emphasizing `[REDACTED:...]` tokens using neutral surface
 * + semantic warning text color (zero dangerouslySetInnerHTML, zero translucent border chip).
 */
export function renderHighlightedRedactions(text: string | undefined | null): React.ReactNode {
  if (!text) {
    return <span style={{ color: 'var(--fg-disabled)' }}>(empty payload)</span>;
  }
  const parts = text.split(/(\[REDACTED:[A-Z0-9_]+\])/g);
  return parts.map((part, idx) => {
    if (/^\[REDACTED:[A-Z0-9_]+\]$/.test(part)) {
      return (
        <span
          key={idx}
          className="font-code"
          style={{
            display: 'inline-block',
            padding: '0 4px',
            margin: '0 2px',
            borderRadius: 'var(--radius-xs)',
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
