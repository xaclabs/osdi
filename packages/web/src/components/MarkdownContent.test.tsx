import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MarkdownContent, stripMarkdown } from './MarkdownContent';

describe('MarkdownContent', () => {
  it('renders GitHub Flavored Markdown headings, lists, code, tables, tasks, quotes, and links', () => {
    const content = [
      '## Release notes',
      '',
      '- First bullet',
      '- Second bullet',
      '',
      '1. Ordered one',
      '2. Ordered two',
      '',
      'Use `npm run build` locally.',
      '',
      '```ts',
      'const value = 1;',
      '```',
      '',
      '> Quoted guidance',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| alpha | 1 |',
      '',
      '- [x] Done task',
      '- [ ] Todo task',
      '',
      '[External docs](https://example.com/docs)',
      '',
      '![Architecture diagram](https://example.com/arch.png)',
    ].join('\n');

    const { container } = render(<MarkdownContent content={content} />);

    const heading = screen.getByRole('heading', { level: 2, name: 'Release notes' });
    expect(heading).toBeInTheDocument();
    expect(heading).toHaveClass('border-b');

    const unorderedItems = container.querySelectorAll('ul:not(.contains-task-list) > li');
    expect(unorderedItems).toHaveLength(2);
    expect(unorderedItems[0]).toHaveTextContent('First bullet');
    expect(container.querySelector('ol > li')).toHaveTextContent('Ordered one');

    const inlineCode = screen.getByText('npm run build');
    expect(inlineCode.tagName).toBe('CODE');
    expect(inlineCode.closest('pre')).toBeNull();
    expect(inlineCode).toHaveClass('border-line-soft');

    const blockCode = container.querySelector('pre > code');
    expect(blockCode).toHaveTextContent('const value = 1;');

    expect(container.querySelector('blockquote')).toHaveTextContent('Quoted guidance');
    expect(container.querySelector('table')).not.toBeNull();
    expect(container.querySelector('th')).toHaveTextContent('Name');
    expect(container.querySelector('td')).toHaveTextContent('alpha');

    const checkboxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0].checked).toBe(true);
    expect(checkboxes[1].checked).toBe(false);
    expect(checkboxes[0]).toBeDisabled();
    expect(checkboxes[1]).toBeDisabled();
    expect(container.querySelector('ul.contains-task-list')).not.toBeNull();

    const link = screen.getByRole('link', { name: 'External docs' });
    expect(link).toHaveAttribute('href', 'https://example.com/docs');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');

    const image = screen.getByRole('img', { name: 'Architecture diagram' });
    expect(image).toHaveAttribute('src', 'https://example.com/arch.png');
    expect(image).toHaveAttribute('loading', 'lazy');
  });

  it('neutralizes raw HTML and dangerous URLs', () => {
    const malicious = [
      '<script>alert(1)</script>',
      '',
      '<img src=x onerror=alert(1)>',
      '',
      '[bad](javascript:alert(1))',
      '',
      '[data](data:text/html;base64,PHNjcmlwdD4=)',
      '',
      '![bad image](javascript:alert(1))',
    ].join('\n');

    const { container } = render(<MarkdownContent content={malicious} />);

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('[onerror]')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(container.innerHTML).not.toContain('javascript:');
    expect(container.innerHTML).not.toContain('data:text/html');
    expect(container.innerHTML).not.toContain('onerror');
  });

  it('keeps in-page fragment links without opening a new tab', () => {
    render(<MarkdownContent content="[Jump](#details)" />);
    const link = screen.getByRole('link', { name: 'Jump' });
    expect(link).toHaveAttribute('href', '#details');
    expect(link).not.toHaveAttribute('target');
  });
});

describe('stripMarkdown', () => {
  it('strips headings, lists, blockquotes, inline code, emphasis, links, images, and fences', () => {
    const raw = [
      '## Summary',
      '',
      '- **Bold** item with `inline code`',
      '- [x] done task',
      '',
      '1. [Linked label](https://example.com/path)',
      '',
      '> quoted **text**',
      '',
      '![Diagram alt](https://example.com/diagram.png)',
      '',
      '```ts',
      'const value = 1;',
      '```',
    ].join('\n');

    expect(stripMarkdown(raw)).toBe(
      'Summary Bold item with inline code done task Linked label quoted text Diagram alt const value = 1;',
    );
  });

  it('strips emphasis markers and collapses whitespace', () => {
    expect(stripMarkdown('**bold** __bold__ *italic* _italic_ ~~strike~~')).toBe(
      'bold bold italic italic strike',
    );
    expect(stripMarkdown('   spaced\n\n   out   ')).toBe('spaced out');
    expect(stripMarkdown('')).toBe('');
  });
});
