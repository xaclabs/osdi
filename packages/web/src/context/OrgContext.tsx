import { useQuery } from '@tanstack/react-query';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useSearchParams } from 'react-router-dom';
import { getMeta } from '../lib/api';
import { queryKeys } from '../lib/queries';
import type { MetaOrg, MetaResponse } from '../lib/types';

const STORAGE_KEY = 'osdi.selectedOrg';

export interface OrgContextValue {
  meta: MetaResponse | undefined;
  orgs: MetaOrg[];
  metaLoading: boolean;
  metaError: Error | null;
  /** `null` means "All Orgs" (federated view). */
  selectedOrg: string | null;
  setSelectedOrg: (org: string | null) => void;
  selectedOrgInfo: MetaOrg | null;
  /** The org used by pages that must show a single org (e.g. Governance). */
  activeOrg: string | null;
}

const OrgContext = createContext<OrgContextValue | null>(null);

function readStoredOrg(): string | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value ? value.trim().toLowerCase() || null : null;
  } catch {
    return null;
  }
}

export function OrgProvider({ children }: { children: ReactNode }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [storedOrg, setStoredOrg] = useState<string | null>(() => readStoredOrg());

  const metaQuery = useQuery({
    queryKey: queryKeys.meta,
    queryFn: () => getMeta(),
    staleTime: 60_000,
  });

  const meta = metaQuery.data;
  const orgs = useMemo(() => meta?.orgs ?? [], [meta]);
  const urlOrg = searchParams.get('org')?.trim().toLowerCase() || null;
  const selectedOrg = urlOrg ?? storedOrg;

  const setSelectedOrg = useCallback(
    (org: string | null) => {
      const normalized = org ? org.trim().toLowerCase() : null;
      setStoredOrg(normalized);
      try {
        if (normalized) window.localStorage.setItem(STORAGE_KEY, normalized);
        else window.localStorage.removeItem(STORAGE_KEY);
      } catch {
        // Storage may be unavailable in privacy modes; in-memory state still works.
      }
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (normalized) next.set('org', normalized);
          else next.delete('org');
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // If a persisted org is no longer configured, fall back to All Orgs.
  useEffect(() => {
    if (!meta) return;
    if (selectedOrg && !meta.orgs.some((org) => org.github_org === selectedOrg)) {
      setSelectedOrg(null);
    }
  }, [meta, selectedOrg, setSelectedOrg]);

  const selectedOrgInfo = useMemo(
    () => orgs.find((org) => org.github_org === selectedOrg) ?? null,
    [orgs, selectedOrg],
  );

  const activeOrg = selectedOrg ?? orgs[0]?.github_org ?? null;

  const value = useMemo<OrgContextValue>(
    () => ({
      meta,
      orgs,
      metaLoading: metaQuery.isLoading,
      metaError: (metaQuery.error as Error | null) ?? null,
      selectedOrg,
      setSelectedOrg,
      selectedOrgInfo,
      activeOrg,
    }),
    [meta, orgs, metaQuery, selectedOrg, setSelectedOrg, selectedOrgInfo, activeOrg],
  );

  return <OrgContext.Provider value={value}>{children}</OrgContext.Provider>;
}

export function useOrg(): OrgContextValue {
  const context = useContext(OrgContext);
  if (!context) throw new Error('useOrg must be used inside <OrgProvider>');
  return context;
}
