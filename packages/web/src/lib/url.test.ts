// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { safeExternalUrl } from './url';

describe('safeExternalUrl', () => {
  it('allows http and https URLs', () => {
    expect(safeExternalUrl('https://github.com/acme-core/engine')).toBe(
      'https://github.com/acme-core/engine',
    );
    expect(safeExternalUrl('http://example.com/page')).toBe('http://example.com/page');
  });

  it('rejects javascript, data, and malformed URLs', () => {
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(safeExternalUrl('  JaVaScRiPt:alert(1)')).toBeNull();
    expect(safeExternalUrl('data:text/html,<h1>x</h1>')).toBeNull();
    expect(safeExternalUrl('http://[invalid')).toBeNull();
  });

  it('returns null for empty or missing URLs', () => {
    expect(safeExternalUrl(null)).toBeNull();
    expect(safeExternalUrl(undefined)).toBeNull();
    expect(safeExternalUrl('   ')).toBeNull();
  });
});
