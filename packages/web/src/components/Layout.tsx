import {
  Activity,
  BookOpen,
  Compass,
  HeartPulse,
  Moon,
  ShieldCheck,
  Sun,
  Users,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { useOrg } from '../context/OrgContext';
import { useLocale } from '../i18n/LocaleContext';
import type { MessageKey } from '../i18n/messages';
import { cn } from '../lib/format';
import { OsdiMark } from './Icons';
import { OrgSwitcher } from './OrgSwitcher';

const THEME_STORAGE_KEY = 'osdi-theme';

type Theme = 'light' | 'dark';

function readStoredTheme(): Theme {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

const NAV_ITEMS: Array<{ to: string; labelKey: MessageKey; icon: typeof Activity; end: boolean }> =
  [
    { to: '/', labelKey: 'nav.pulse', icon: Activity, end: true },
    { to: '/governance', labelKey: 'nav.governance', icon: ShieldCheck, end: false },
    { to: '/explore', labelKey: 'nav.explore', icon: Compass, end: false },
    { to: '/contributors', labelKey: 'nav.contributors', icon: Users, end: false },
    { to: '/status', labelKey: 'nav.status', icon: HeartPulse, end: false },
  ];

export function Layout() {
  const { meta } = useOrg();
  const { locale, toggleLocale, t } = useLocale();
  const [theme, setTheme] = useState<Theme>(() => readStoredTheme());
  const siteName = meta?.site_name ?? 'OSDI';
  const baseOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const apiDocsHref = `https://osdi.xaclabs.dev/${locale}/reference/api/${baseOrigin ? `?base=${encodeURIComponent(baseOrigin)}` : ''}`;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(
    () => () => {
      document.documentElement.classList.remove('dark');
    },
    [],
  );

  const toggleTheme = () => {
    setTheme((prev) => {
      const next: Theme = prev === 'dark' ? 'light' : 'dark';
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Storage may be unavailable; in-memory state still works.
      }
      return next;
    });
  };

  return (
    <div className="relative flex min-h-screen flex-col">
      <div className="osdi-backdrop" aria-hidden="true" />

      <header className="sticky top-0 z-40 border-b-2 border-line bg-canvas/90 backdrop-blur-xl">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="flex min-h-16 flex-wrap items-center gap-x-3 gap-y-2 py-2.5 sm:flex-nowrap">
            <NavLink
              to="/"
              className="group order-1 flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3"
            >
              <OsdiMark className="h-8 w-8 shrink-0 transition group-hover:-translate-y-0.5" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-bold tracking-tight text-ink sm:text-base">
                  {siteName}
                </span>
                <span className="hidden text-[10px] font-semibold uppercase tracking-[0.16em] text-muted sm:block">
                  {t('layout.tagline')}
                </span>
              </span>
            </NavLink>
            <div className="order-2 flex shrink-0 items-center justify-end gap-2 sm:order-3">
              <button
                type="button"
                data-testid="locale-toggle"
                onClick={toggleLocale}
                title={t('layout.localeToggle')}
                aria-label={`EN | 中文 · ${t('layout.localeToggle')}`}
                className="inline-flex items-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-2.5 py-1.5 text-xs font-bold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet"
              >
                <span
                  className={cn(locale === 'en' ? 'text-violet-ink' : 'text-muted')}
                  aria-hidden="true"
                >
                  EN
                </span>
                <span className="text-line-soft" aria-hidden="true">
                  |
                </span>
                <span
                  className={cn(locale === 'zh' ? 'text-violet-ink' : 'text-muted')}
                  aria-hidden="true"
                >
                  中文
                </span>
              </button>
              <button
                type="button"
                data-testid="theme-toggle"
                onClick={toggleTheme}
                title={theme === 'dark' ? t('layout.themeToLight') : t('layout.themeToDark')}
                aria-label={theme === 'dark' ? t('layout.themeToLight') : t('layout.themeToDark')}
                className="inline-flex items-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet"
              >
                {theme === 'dark' ? (
                  <Sun className="h-3.5 w-3.5 text-coral" aria-hidden="true" />
                ) : (
                  <Moon className="h-3.5 w-3.5 text-violet" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">
                  {theme === 'dark' ? t('layout.themeLight') : t('layout.themeDark')}
                </span>
              </button>
            </div>
            <div className="order-3 w-full min-w-0 sm:order-2 sm:w-auto">
              <OrgSwitcher />
            </div>
          </div>

          <nav
            className="flex items-center gap-1 overflow-x-auto pb-2"
            aria-label={t('nav.primaryLabel')}
          >
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    cn(
                      'group relative flex shrink-0 items-center gap-2 rounded-[4px] border-2 px-3 py-1.5 text-sm font-medium transition',
                      isActive
                        ? 'border-line bg-violet-soft text-violet-ink shadow-brutal-sm'
                        : 'border-transparent text-muted hover:border-line-soft hover:bg-surface-2 hover:text-ink',
                    )
                  }
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {t(item.labelKey)}
                </NavLink>
              );
            })}
            <span className="mx-1 hidden h-5 w-px bg-line-soft sm:block" aria-hidden="true" />
            <a
              href={apiDocsHref}
              target="_blank"
              rel="noreferrer"
              className="flex shrink-0 items-center gap-1.5 rounded-[4px] border-2 border-transparent px-3 py-1.5 text-sm font-medium text-muted transition hover:border-line-soft hover:bg-surface-2 hover:text-ink"
            >
              <BookOpen className="h-4 w-4" aria-hidden="true" />
              {t('nav.apiDocs')}
            </a>
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 sm:py-10">
        <Outlet />
      </main>

      <footer className="border-t-2 border-line bg-surface-2/70">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-6 text-xs text-muted sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-ink">{siteName}</span>
            <span className="text-line-soft">/</span>
            <span>{t('layout.footerTagline')}</span>
            {meta?.events_mode ? (
              <>
                <span className="text-line-soft">/</span>
                <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                  {t('layout.eventsMode', { mode: meta.events_mode })}
                </span>
              </>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <a
              href="/openapi.json"
              target="_blank"
              rel="noreferrer"
              className="transition hover:text-violet-ink"
            >
              {t('layout.openapi')}
            </a>
            <a
              href={apiDocsHref}
              target="_blank"
              rel="noreferrer"
              className="transition hover:text-violet-ink"
            >
              {t('nav.apiDocs')}
            </a>
            <span className="font-mono text-[10px] text-muted">{t('layout.publicReadOnly')}</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
