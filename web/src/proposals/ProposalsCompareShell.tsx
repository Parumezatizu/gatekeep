import React, { useEffect, useState } from 'react';
import type { ProposalViewProps } from './proposalTypes';
import { ProposalALight } from './ProposalALight';
import { ProposalBDark } from './ProposalBDark';
import { ProposalCInstrument } from './ProposalCInstrument';

export type ProposalId = 'a' | 'b' | 'c';

export function getInitialProposalFromUrl(): {
  proposal: ProposalId | null;
  clean: boolean;
} {
  if (typeof window === 'undefined') return { proposal: null, clean: false };
  const params = new URLSearchParams(window.location.search);
  const raw = (params.get('proposal') || '').toLowerCase();
  const clean = params.get('clean') === '1';
  if (raw === 'a' || raw === 'b' || raw === 'c') {
    return { proposal: raw, clean };
  }
  return { proposal: null, clean };
}

interface ProposalsCompareShellProps extends ProposalViewProps {
  initialProposal: ProposalId;
  clean: boolean;
  restoreTheme?: 'light' | 'dark';
  onExitProposals: () => void;
}

export const ProposalsCompareShell: React.FC<ProposalsCompareShellProps> = ({
  initialProposal,
  clean,
  restoreTheme = 'light',
  onExitProposals,
  ...viewProps
}) => {
  const [activeProposal, setActiveProposal] = useState<ProposalId>(initialProposal);

  useEffect(() => {
    setActiveProposal(initialProposal);
  }, [initialProposal]);

  useEffect(() => {
    const theme = activeProposal === 'a' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', theme);
    return () => {
      document.documentElement.setAttribute('data-theme', restoreTheme);
    };
  }, [activeProposal, restoreTheme]);

  const switchProposal = (next: ProposalId) => {
    setActiveProposal(next);
    const url = new URL(window.location.href);
    url.searchParams.set('proposal', next);
    window.history.replaceState({}, '', url.toString());
  };

  return (
    <>
      {activeProposal === 'a' && <ProposalALight {...viewProps} />}
      {activeProposal === 'b' && <ProposalBDark {...viewProps} />}
      {activeProposal === 'c' && <ProposalCInstrument {...viewProps} />}

      {!clean && (
        <div
          className="ui-popover fixed bottom-3 right-3 z-50 flex items-center gap-1"
          role="region"
          aria-label="UI Proposal Switcher"
        >
          <span
            className="px-2 py-1 select-none"
            style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-muted)', fontWeight: 500 }}
          >
            UI Proposal
          </span>
          {(
            [
              { id: 'a' as const, label: 'A · Clean Light SaaS' },
              { id: 'b' as const, label: 'B · Neutral Dark Ops' },
              { id: 'c' as const, label: 'C · Dense Pro Instrument' },
            ]
          ).map((item) => {
            const selected = activeProposal === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => switchProposal(item.id)}
                className={`ui-btn ui-btn-sm ${selected ? 'ui-btn-primary' : 'ui-btn-ghost'}`}
              >
                {item.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={onExitProposals}
            className="ui-btn ui-btn-sm ui-btn-secondary"
          >
            Exit
          </button>
        </div>
      )}
    </>
  );
};
