import type {
  APIKeyRecord,
  AuditEvent,
  AuditListResponse,
  CreateAPIKeyPayload,
  CreateAPIKeyResponse,
  DashboardStats,
  HealthResponse,
  PlaygroundRunRequest,
  PlaygroundRunResponse,
  PoliciesResponse,
  RawConfigResponse,
  TenantRecord,
  TenantsResponse,
  UpdateQuotaPayload,
  ValidateConfigResponse,
  WebSocketFrame,
} from './types';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function requestJSON<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    ...((init?.headers as Record<string, string>) ?? {}),
  };

  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers,
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const errObj = parsed as { error?: string | { message?: string }; message?: string } | null;
    const msg =
      (typeof errObj?.error === 'string'
        ? errObj.error
        : errObj?.error?.message) ||
      errObj?.message ||
      text ||
      `HTTP ${res.status}`;
    throw new ApiError(msg, res.status);
  }

  return (parsed ?? ({} as unknown)) as T;
}

export const api = {
  async getHealth(): Promise<HealthResponse> {
    const raw = await requestJSON<HealthResponse>('/admin/api/health');
    return {
      ...raw,
      upstreams: raw.upstreams ?? [],
    };
  },

  async loginAdmin(username: string, password: string): Promise<void> {
    await requestJSON('/admin/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  },

  async getStats(): Promise<DashboardStats> {
    const raw = await requestJSON<DashboardStats>('/admin/api/stats');
    return {
      total_requests: raw.total_requests ?? 0,
      allowed_requests: raw.allowed_requests ?? 0,
      blocked_requests: raw.blocked_requests ?? 0,
      dlp_redacted_count: raw.dlp_redacted_count ?? 0,
      dlp_blocked_count: raw.dlp_blocked_count ?? 0,
      breaker_tripped_count: raw.breaker_tripped_count ?? 0,
      quota_exceeded_count: raw.quota_exceeded_count ?? 0,
      rbac_denied_count: raw.rbac_denied_count ?? 0,
      auth_failed_count: raw.auth_failed_count ?? 0,
      total_tokens: raw.total_tokens ?? 0,
      total_cost_usd: raw.total_cost_usd ?? 0,
      total_cost_jpy: raw.total_cost_jpy ?? 0,
      avg_latency_ms: raw.avg_latency_ms ?? 0,
      p95_latency_ms: raw.p95_latency_ms ?? 0,
      usd_to_jpy: raw.usd_to_jpy || 152.0,
      timeseries: raw.timeseries ?? [],
      model_breakdown: raw.model_breakdown ?? [],
    };
  },

  async getTenants(): Promise<TenantsResponse> {
    const raw = await requestJSON<TenantsResponse>('/admin/api/tenants');
    return {
      tenants: raw.tenants ?? [],
      usd_to_jpy: raw.usd_to_jpy || 152.0,
    };
  },

  async updateTenantQuota(
    tenantId: string,
    payload: UpdateQuotaPayload
  ): Promise<{ status: string; tenant: TenantRecord }> {
    return requestJSON(`/admin/api/tenants/${encodeURIComponent(tenantId)}/quota`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  async resetTenant(
    tenantId: string
  ): Promise<{ status: string; tenant: TenantRecord }> {
    return requestJSON(`/admin/api/tenants/${encodeURIComponent(tenantId)}/reset`, {
      method: 'POST',
    });
  },

  async getKeys(): Promise<APIKeyRecord[]> {
    const raw = await requestJSON<{ keys: APIKeyRecord[] }>('/admin/api/keys');
    return raw.keys ?? [];
  },

  async createKey(payload: CreateAPIKeyPayload): Promise<CreateAPIKeyResponse> {
    return requestJSON<CreateAPIKeyResponse>('/admin/api/keys', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async revokeKey(id: string): Promise<{ status: string; id: string }> {
    return requestJSON(`/admin/api/keys/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  async getPolicies(): Promise<PoliciesResponse> {
    const raw = await requestJSON<PoliciesResponse>('/admin/api/policies');
    return {
      dlp: {
        enabled: raw.dlp?.enabled ?? true,
        mode: raw.dlp?.mode ?? 'redact',
        scan_requests: raw.dlp?.scan_requests ?? true,
        rules: raw.dlp?.rules ?? [],
      },
      breaker: {
        enabled: raw.breaker?.enabled ?? true,
        identical_threshold: raw.breaker?.identical_threshold ?? 4,
        window_seconds: raw.breaker?.window_seconds ?? 30,
        burst_max_requests: raw.breaker?.burst_max_requests ?? 40,
        burst_window_seconds: raw.breaker?.burst_window_seconds ?? 10,
        cooldown_seconds: raw.breaker?.cooldown_seconds ?? 20,
      },
      rbac: {
        roles: raw.rbac?.roles ?? {},
      },
      upstreams: raw.upstreams ?? [],
      models: raw.models ?? {},
      oidc: {
        enabled: raw.oidc?.enabled ?? false,
        provider_name: raw.oidc?.provider_name ?? '',
        issuer_url: raw.oidc?.issuer_url ?? '',
        client_id: raw.oidc?.client_id ?? '',
        redirect_url: raw.oidc?.redirect_url ?? '',
        scopes: raw.oidc?.scopes ?? [],
        default_role: raw.oidc?.default_role ?? 'developer',
        default_tenant: raw.oidc?.default_tenant ?? 'engineering',
      },
    };
  },

  async updatePolicies(
    payload: Partial<PoliciesResponse>
  ): Promise<{ status: string; config_hash: string }> {
    return requestJSON('/admin/api/policies', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  async getRawConfig(): Promise<RawConfigResponse> {
    return requestJSON<RawConfigResponse>('/admin/api/config/raw');
  },

  async validateRawConfig(yaml: string): Promise<ValidateConfigResponse> {
    const res = await fetch('/admin/api/config/validate', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ yaml }),
    });
    const text = await res.text();
    let parsed: ValidateConfigResponse | null = null;
    try {
      parsed = text ? (JSON.parse(text) as ValidateConfigResponse) : null;
    } catch {
      parsed = null;
    }
    if (res.ok && parsed) {
      return { valid: Boolean(parsed.valid), error: parsed.error };
    }
    return {
      valid: false,
      error: parsed?.error || text || `Validation failed (HTTP ${res.status})`,
    };
  },

  async saveRawConfig(
    yaml: string
  ): Promise<{ status: string; config_hash: string }> {
    return requestJSON('/admin/api/config/raw', {
      method: 'PUT',
      body: JSON.stringify({ yaml }),
    });
  },

  async getAuditEvents(params?: {
    action?: string;
    tenant_id?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<AuditListResponse> {
    const qs = new URLSearchParams();
    if (params?.action) qs.set('action', params.action);
    if (params?.tenant_id) qs.set('tenant_id', params.tenant_id);
    if (params?.search) qs.set('search', params.search);
    qs.set('limit', String(params?.limit ?? 100));
    qs.set('offset', String(params?.offset ?? 0));
    const raw = await requestJSON<AuditListResponse>(`/admin/api/audit?${qs.toString()}`);
    const events = (raw.events ?? []).map(normalizeAuditEvent);
    return {
      events,
      total: raw.total ?? events.length,
    };
  },

  getAuditExportUrl(format: 'csv' | 'json', filters?: {
    action?: string;
    tenant_id?: string;
    search?: string;
  }): string {
    const qs = new URLSearchParams();
    qs.set('format', format);
    if (filters?.action) qs.set('action', filters.action);
    if (filters?.tenant_id) qs.set('tenant_id', filters.tenant_id);
    if (filters?.search) qs.set('search', filters.search);
    return `/admin/api/audit/export?${qs.toString()}`;
  },

  async runPlayground(req: PlaygroundRunRequest): Promise<PlaygroundRunResponse> {
    const raw = await requestJSON<PlaygroundRunResponse>('/admin/api/playground/run', {
      method: 'POST',
      body: JSON.stringify(req),
    });
    return {
      ...raw,
      sse_chunks: raw.sse_chunks ?? [],
      attempts: raw.attempts ?? [],
    };
  },
};

export function normalizeAuditEvent(ev: AuditEvent): AuditEvent {
  return {
    ...ev,
    dlp_findings: ev.dlp_findings ?? [],
  };
}

export function connectAuditWebSocket(handlers: {
  onStatusChange: (connected: boolean) => void;
  onAuditEvent: (ev: AuditEvent) => void;
}): () => void {
  let closed = false;
  let ws: WebSocket | null = null;
  let retryTimer: number | null = null;
  let attempt = 0;

  const connect = () => {
    if (closed) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/admin/ws/events`;

    try {
      ws = new WebSocket(url);
    } catch {
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      attempt = 0;
      handlers.onStatusChange(true);
    };

    ws.onmessage = (msg) => {
      if (typeof msg.data !== 'string') return;
      try {
        const frame = JSON.parse(msg.data) as WebSocketFrame;
        if (frame.type === 'audit_event' && frame.event) {
          handlers.onAuditEvent(normalizeAuditEvent(frame.event));
        } else if ((frame as unknown as AuditEvent).request_id) {
          handlers.onAuditEvent(normalizeAuditEvent(frame as unknown as AuditEvent));
        }
      } catch {
        // Ignore malformed frames silently without console noise
      }
    };

    ws.onerror = () => {
      // Handled cleanly in onclose
    };

    ws.onclose = () => {
      handlers.onStatusChange(false);
      if (!closed) {
        scheduleReconnect();
      }
    };
  };

  const scheduleReconnect = () => {
    if (closed || retryTimer !== null) return;
    const delay = Math.min(8000, 1000 * Math.pow(1.6, attempt));
    attempt += 1;
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
  };

  connect();

  return () => {
    closed = true;
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // Ignore close error
      }
      ws = null;
    }
  };
}
