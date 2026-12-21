import { Check, ChevronDown, Layers } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useOrg } from '../context/OrgContext';
import { useLocale } from '../i18n/LocaleContext';
import { cn, shortSha } from '../lib/format';

export function OrgSwitcher() {
  const { orgs, selectedOrg, selectedOrgInfo, setSelectedOrg, metaLoading } = useOrg();
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleSelect = (org: string | null) => {
    setSelectedOrg(org);
    setOpen(false);
  };

  return (
    <div ref={containerRef} className="relative" data-testid="org-switcher">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="group flex w-full max-w-full items-center gap-2.5 rounded-[6px] border-2 border-line bg-surface px-3 py-1.5 text-left text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2 sm:w-auto sm:max-w-none"
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] border border-line bg-violet-soft text-violet">
          <Layers className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        <span className="min-w-0">
          <span className="block text-[10px] font-bold uppercase tracking-[0.16em] text-muted">
            {selectedOrg ? t('orgSwitcher.activeOrg') : t('orgSwitcher.scope')}
          </span>
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold text-ink">
              {metaLoading && !selectedOrg
                ? t('orgSwitcher.loading')
                : (selectedOrg ?? t('orgSwitcher.allOrgs'))}
            </span>
            {selectedOrg ? (
              <span
                className={cn(
                  'hidden items-center gap-1 rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] sm:inline-flex',
                  selectedOrgInfo?.commit_sha
                    ? 'border-signal bg-signal-soft text-signal-ink'
                    : 'border-line-soft bg-surface-2 text-muted',
                )}
                title={
                  selectedOrgInfo?.commit_sha
                    ? `${selectedOrg}/.osdi @ ${selectedOrgInfo.commit_sha}`
                    : t('orgSwitcher.unpushed', { org: selectedOrg })
                }
                data-testid="active-commit-badge"
              >
                {selectedOrg}/.osdi @ {shortSha(selectedOrgInfo?.commit_sha)}
              </span>
            ) : (
              <span className="hidden rounded-[4px] border border-line-soft bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-muted sm:inline-flex">
                {orgs.length === 1
                  ? t('common.orgOne', { count: 1 })
                  : t('common.orgMany', { count: orgs.length })}
              </span>
            )}
          </span>
        </span>
        <ChevronDown
          className={cn(
            'ml-1 h-4 w-4 shrink-0 text-muted transition',
            open && 'rotate-180 text-violet-ink',
          )}
          aria-hidden="true"
        />
      </button>

      {open ? (
        <div
          role="menu"
          className="absolute right-0 z-50 mt-2 w-[min(22rem,88vw)] overflow-hidden rounded-[6px] border-2 border-line bg-surface shadow-brutal"
        >
          <div className="border-b border-line-soft px-3 py-2 text-[10px] font-bold uppercase tracking-[0.16em] text-muted">
            {t('orgSwitcher.menuTitle')}
          </div>
          <div className="max-h-80 overflow-y-auto p-1.5">
            <button
              type="button"
              role="menuitemradio"
              aria-checked={selectedOrg === null}
              onClick={() => handleSelect(null)}
              className={cn(
                'flex w-full items-center gap-3 rounded-[4px] px-3 py-2.5 text-left transition',
                selectedOrg === null
                  ? 'bg-violet-soft text-ink'
                  : 'text-muted hover:bg-surface-2 hover:text-ink',
              )}
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-[4px] border border-line bg-surface text-[10px] font-semibold text-violet-ink">
                ∞
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">{t('orgSwitcher.allOrgs')}</span>
                <span className="block text-[11px] text-muted">{t('orgSwitcher.allOrgsDesc')}</span>
              </span>
              {selectedOrg === null ? (
                <Check className="h-4 w-4 text-violet" aria-hidden="true" />
              ) : null}
            </button>

            {orgs.map((org) => {
              const active = selectedOrg === org.github_org;
              return (
                <button
                  key={org.github_org}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  onClick={() => handleSelect(org.github_org)}
                  className={cn(
                    'mt-1 flex w-full items-center gap-3 rounded-[4px] px-3 py-2.5 text-left transition',
                    active
                      ? 'bg-violet-soft text-ink'
                      : 'text-muted hover:bg-surface-2 hover:text-ink',
                  )}
                >
                  <span className="flex h-7 w-7 items-center justify-center rounded-[4px] border border-line bg-surface font-mono text-[10px] font-semibold text-ink">
                    {org.github_org.slice(0, 2).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{org.github_org}</span>
                    <span
                      className={cn(
                        'mt-0.5 inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px]',
                        org.commit_sha
                          ? 'border-signal bg-signal-soft text-signal-ink'
                          : 'border-line-soft bg-surface-2 text-muted',
                      )}
                    >
                      {org.github_org}/.osdi @ {shortSha(org.commit_sha)}
                    </span>
                  </span>
                  {active ? <Check className="h-4 w-4 text-violet" aria-hidden="true" /> : null}
                </button>
              );
            })}
          </div>
          {orgs.length === 0 && !metaLoading ? (
            <div className="px-4 py-4 text-xs text-muted">{t('orgSwitcher.noOrgs')}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
