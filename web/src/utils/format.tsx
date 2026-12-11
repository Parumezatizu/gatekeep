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
  if (val < 1 && val > 0) return `${val.toFixed(2)} ms`;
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

export interface ActionBadgeStyle {
  label: string;
  jaLabel: string;
  classes: string;
  dotClass: string;
}

export function getActionBadge(action: ActionStatus | string): ActionBadgeStyle {
  switch (action) {
    case 'allowed':
      return {
        label: 'ALLOWED',
        jaLabel: '許可 (通過)',
        classes: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
        dotClass: 'bg-emerald-400',
      };
    case 'dlp_redacted':
      return {
        label: 'DLP REDACTED',
        jaLabel: 'DLP 自動マスク',
        classes: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
        dotClass: 'bg-amber-400',
      };
    case 'dlp_blocked':
      return {
        label: 'DLP BLOCKED',
        jaLabel: 'DLP 遮断',
        classes: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
        dotClass: 'bg-rose-400',
      };
    case 'quota_exceeded':
      return {
        label: 'QUOTA EXCEEDED',
        jaLabel: '予算上限超過',
        classes: 'bg-orange-500/15 text-orange-300 border-orange-500/35',
        dotClass: 'bg-orange-400',
      };
    case 'breaker_tripped':
      return {
        label: 'BREAKER TRIPPED',
        jaLabel: '暴走ループ遮断',
        classes: 'bg-rose-500/20 text-rose-200 border-rose-400/40',
        dotClass: 'bg-rose-400',
      };
    case 'rbac_denied':
      return {
        label: 'RBAC DENIED',
        jaLabel: 'RBAC 権限拒否',
        classes: 'bg-purple-500/15 text-purple-300 border-purple-500/35',
        dotClass: 'bg-purple-400',
      };
    case 'auth_failed':
      return {
        label: 'AUTH FAILED',
        jaLabel: '認証失敗',
        classes: 'bg-red-500/15 text-red-300 border-red-500/35',
        dotClass: 'bg-red-400',
      };
    default:
      return {
        label: String(action || 'UNKNOWN').toUpperCase(),
        jaLabel: String(action || 'UNKNOWN').toUpperCase(),
        classes: 'bg-slate-700/40 text-slate-300 border-slate-600/40',
        dotClass: 'bg-slate-400',
      };
  }
}

export function getRoleBadgeClass(role: string): string {
  switch (role) {
    case 'admin':
      return 'bg-indigo-500/15 text-indigo-300 border-indigo-500/35';
    case 'developer':
      return 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35';
    case 'viewer':
      return 'bg-slate-700/50 text-slate-300 border-slate-600/50';
    default:
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35';
  }
}

/**
 * Safely renders text while highlighting `[REDACTED:...]` tokens as high-contrast badges
 * with ZERO dangerouslySetInnerHTML (100% XSS-free React nodes).
 */
export function renderHighlightedRedactions(text: string | undefined | null): React.ReactNode {
  if (!text) {
    return <span className="text-slate-500 italic">(empty payload)</span>;
  }
  const parts = text.split(/(\[REDACTED:[A-Z0-9_]+\])/g);
  return parts.map((part, idx) => {
    if (/^\[REDACTED:[A-Z0-9_]+\]$/.test(part)) {
      return (
        <span
          key={idx}
          className="inline-flex items-center px-1.5 py-0.5 mx-0.5 rounded bg-amber-500/20 text-amber-200 border border-amber-400/40 font-mono text-[11px] font-semibold"
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}
