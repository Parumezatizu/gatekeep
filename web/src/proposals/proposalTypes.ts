import type { AuditEvent, DashboardStats, HealthResponse, TabId } from '../types';
import type { Lang } from '../i18n';

export interface ProposalViewProps {
  stats: DashboardStats | null;
  health: HealthResponse | null;
  recentEvents: AuditEvent[];
  wsConnected: boolean;
  usdToJpy: number;
  lang: Lang;
  onSetLang: (lang: Lang) => void;
  activeTab: TabId;
  onNavigate: (tab: TabId) => void;
  onInspectEvent: (ev: AuditEvent) => void;
  onRefresh: () => void;
  refreshing: boolean;
  loading: boolean;
  error: string | null;
}
