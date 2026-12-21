import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { eventsFixture, metaFixture, pulseFixture, triageFixture } from '../test/fixtures';
import { installFetchMock, renderApp } from '../test/utils';

function pulseHandler(url: URL) {
  switch (url.pathname) {
    case '/api/v1/meta':
      return metaFixture;
    case '/api/v1/stats/pulse':
      return pulseFixture;
    case '/api/v1/triage':
      return triageFixture;
    case '/api/v1/events':
      return eventsFixture;
    default:
      return undefined;
  }
}

describe('LocaleProvider bilingual support', () => {
  it('defaults to English and switches navigation and page chrome to Chinese with localStorage persistence', async () => {
    installFetchMock({ handler: pulseHandler });
    renderApp('/');

    // Default locale is English out of the box.
    expect(await screen.findByRole('heading', { level: 1, name: 'Org Pulse' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Org Pulse' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Governance' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Explore' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Contributors' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Status' })).toBeInTheDocument();
    const expectedEnApiDocs = `https://osdi.xaclabs.dev/en/reference/api/?base=${encodeURIComponent(window.location.origin)}`;
    const enApiDocsLinks = screen.getAllByRole('link', { name: 'API Docs' });
    expect(enApiDocsLinks.length).toBeGreaterThan(0);
    for (const link of enApiDocsLinks) {
      expect(link).toHaveAttribute('href', expectedEnApiDocs);
    }
    expect(await screen.findByText('Active Contributors')).toBeInTheDocument();
    expect(window.localStorage.getItem('osdi-locale')).toBeNull();

    // Clicking the [EN | 中文] switcher immediately switches the UI to Chinese.
    fireEvent.click(screen.getByTestId('locale-toggle'));

    expect(await screen.findByRole('heading', { level: 1, name: '组织脉搏' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '组织脉搏' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '组织治理' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '探索检索' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '贡献者' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '运行状态' })).toBeInTheDocument();
    const expectedZhApiDocs = `https://osdi.xaclabs.dev/zh/reference/api/?base=${encodeURIComponent(window.location.origin)}`;
    const zhApiDocsLinks = screen.getAllByRole('link', { name: 'API 文档' });
    expect(zhApiDocsLinks.length).toBeGreaterThan(0);
    for (const link of zhApiDocsLinks) {
      expect(link).toHaveAttribute('href', expectedZhApiDocs);
    }
    expect(await screen.findByText('活跃贡献者')).toBeInTheDocument();
    expect(screen.queryByText('Active Contributors')).not.toBeInTheDocument();
    expect(window.localStorage.getItem('osdi-locale')).toBe('zh');
    expect(document.documentElement.lang).toBe('zh-CN');

    // Switching back persists English again.
    fireEvent.click(screen.getByTestId('locale-toggle'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Org Pulse' })).toBeInTheDocument();
    expect(window.localStorage.getItem('osdi-locale')).toBe('en');
  });

  it('restores a stored Chinese locale on mount', async () => {
    window.localStorage.setItem('osdi-locale', 'zh');
    installFetchMock({ handler: pulseHandler });
    renderApp('/');

    expect(await screen.findByRole('link', { name: '组织治理' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '贡献者' })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('活跃贡献者')).toBeInTheDocument();
    });
  });

  it('toggles dark mode and persists the choice in localStorage osdi-theme', async () => {
    installFetchMock({ handler: pulseHandler });
    renderApp('/');

    expect(document.documentElement).not.toHaveClass('dark');
    fireEvent.click(screen.getByTestId('theme-toggle'));
    expect(document.documentElement).toHaveClass('dark');
    expect(window.localStorage.getItem('osdi-theme')).toBe('dark');

    fireEvent.click(screen.getByTestId('theme-toggle'));
    expect(document.documentElement).not.toHaveClass('dark');
    expect(window.localStorage.getItem('osdi-theme')).toBe('light');
  });
});
