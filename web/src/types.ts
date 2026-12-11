export type ActionStatus =
  | 'allowed'
  | 'dlp_redacted'
  | 'dlp_blocked'
  | 'quota_exceeded'
  | 'breaker_tripped'
  | 'rbac_denied'
  | 'auth_failed'
  | 'upstream_error';

export interface UpstreamSummary {
  name: string;
  path_prefix: string;
  host?: string;
  target_url: string;
  strip_prefix?: boolean;
  timeout_seconds?: number;
}

export interface HealthResponse {
  status: string;
  version: string;
  uptime_seconds: number;
  proxy_listen: string;
  admin_listen: string;
  config_hash: string;
  dlp_mode: 'redact' | 'block' | 'audit_only' | string;
  breaker_enabled: boolean;
  oidc_enabled: boolean;
  upstreams: UpstreamSummary[];
}

export interface TimeseriesPoint {
  bucket: string;
  requests: number;
  blocked_requests: number;
  dlp_redacted: number;
  tokens: number;
  cost_usd: number;
  cost_jpy: number;
  avg_latency_ms: number;
}

export interface ModelUsageStat {
  model: string;
  requests: number;
  tokens: number;
  cost_usd: number;
  cost_jpy: number;
}

export interface DashboardStats {
  total_requests: number;
  allowed_requests: number;
  blocked_requests: number;
  dlp_redacted_count: number;
  dlp_blocked_count: number;
  breaker_tripped_count: number;
  quota_exceeded_count: number;
  rbac_denied_count: number;
  auth_failed_count: number;
  total_tokens: number;
  total_cost_usd: number;
  total_cost_jpy: number;
  avg_latency_ms: number;
  p95_latency_ms: number;
  usd_to_jpy: number;
  timeseries: TimeseriesPoint[];
  model_breakdown: ModelUsageStat[];
}

export interface TenantRecord {
  id: string;
  name: string;
  daily_token_limit: number;
  monthly_token_limit: number;
  daily_usd_limit: number;
  monthly_usd_limit: number;
  daily_tokens_used: number;
  monthly_tokens_used: number;
  daily_usd_used: number;
  monthly_usd_used: number;
  daily_jpy_used: number;
  monthly_jpy_used: number;
  daily_jpy_limit: number;
  monthly_jpy_limit: number;
  breaker_open: boolean;
  daily_reset_at: string;
  monthly_reset_at: string;
}

export interface TenantsResponse {
  tenants: TenantRecord[];
  usd_to_jpy: number;
}

export interface UpdateQuotaPayload {
  daily_token_limit: number;
  monthly_token_limit: number;
  daily_usd_limit: number;
  monthly_usd_limit: number;
}

export interface APIKeyRecord {
  id: string;
  label: string;
  key_prefix: string;
  user_id: string;
  tenant_id: string;
  role: 'admin' | 'developer' | 'viewer' | string;
  revoked: boolean;
  created_at: string;
  last_used_at?: string;
}

export interface CreateAPIKeyPayload {
  label: string;
  user_id: string;
  tenant_id: string;
  role: 'admin' | 'developer' | 'viewer';
}

export interface CreateAPIKeyResponse {
  plaintext_key: string;
  key: APIKeyRecord;
}

export interface DLPRuleConfig {
  id: string;
  name: string;
  category: 'secret' | 'pii' | 'custom' | string;
  enabled: boolean;
  builtin?: string;
  pattern?: string;
}

export interface DLPConfig {
  enabled: boolean;
  mode: 'redact' | 'block' | 'audit_only';
  scan_requests: boolean;
  rules: DLPRuleConfig[];
}

export interface BreakerConfig {
  enabled: boolean;
  identical_threshold: number;
  window_seconds: number;
  burst_max_requests: number;
  burst_window_seconds: number;
  cooldown_seconds: number;
}

export interface RolePolicy {
  allowed_prefixes: string[];
  denied_prefixes?: string[];
  allowed_methods: string[];
  allowed_models: string[];
  rpm_limit: number;
}

export interface RBACConfig {
  roles: Record<string, RolePolicy>;
}

export interface ModelPricing {
  input_usd_per_1m: number;
  output_usd_per_1m: number;
}

export interface OIDCConfig {
  enabled: boolean;
  provider_name: string;
  issuer_url: string;
  client_id: string;
  redirect_url: string;
  scopes: string[];
  default_role: string;
  default_tenant: string;
}

export interface PoliciesResponse {
  dlp: DLPConfig;
  breaker: BreakerConfig;
  rbac: RBACConfig;
  upstreams: UpstreamSummary[];
  models: Record<string, ModelPricing>;
  oidc: OIDCConfig;
}

export interface RawConfigResponse {
  yaml: string;
  config_hash: string;
}

export interface ValidateConfigResponse {
  valid: boolean;
  error?: string;
}

export interface DLPFinding {
  rule_id: string;
  rule_name: string;
  category: string;
  count: number;
  masked_sample: string;
  replacement: string;
}

export interface AuditEvent {
  id: string;
  timestamp: string;
  request_id: string;
  tenant_id: string;
  user_id: string;
  role: string;
  auth_method: string;
  method: string;
  path: string;
  upstream: string;
  model: string;
  status_code: number;
  action: ActionStatus;
  block_reason?: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: number;
  cost_jpy: number;
  latency_ms: number;
  is_streaming: boolean;
  dlp_findings?: DLPFinding[];
  original_preview?: string;
  redacted_preview?: string;
  client_ip: string;
}

export interface AuditListResponse {
  events: AuditEvent[];
  total: number;
}

export interface WebSocketFrame {
  type: 'audit_event' | string;
  event?: AuditEvent;
}

export type PlaygroundScenarioId =
  | 'sse_stream'
  | 'dlp_redact'
  | 'runaway_loop'
  | 'rbac_forbidden'
  | 'quota_exceeded'
  | 'custom';

export interface PlaygroundRunRequest {
  scenario: PlaygroundScenarioId;
  custom_prompt?: string;
  custom_role?: 'developer' | 'viewer' | 'admin' | 'tight_budget';
  custom_path?: string;
  custom_method?: string;
  stream?: boolean;
  repeat_count?: number;
}

export interface PlaygroundAttempt {
  attempt: number;
  status: number;
  latency_ms: number;
  summary: string;
  action?: string;
  response_body?: string;
}

export interface PlaygroundUpstreamEcho {
  received_prompt?: string;
  received_body?: string;
  received_headers?: Record<string, string>;
}

export interface PlaygroundRunResponse {
  scenario: PlaygroundScenarioId;
  proxy_status: number;
  proxy_action: string;
  latency_ms: number;
  sent_headers?: Record<string, string>;
  sent_body?: string;
  proxy_response_headers?: Record<string, string>;
  proxy_response_body?: string;
  sse_chunks?: string[];
  assembled_answer?: string;
  upstream_echo?: PlaygroundUpstreamEcho;
  attempts?: PlaygroundAttempt[];
}

export type TabId =
  | 'overview'
  | 'tenants'
  | 'policies'
  | 'audit'
  | 'playground';

export interface ToastMessage {
  id: string;
  kind: 'success' | 'error' | 'info';
  title: string;
  detail?: string;
}
