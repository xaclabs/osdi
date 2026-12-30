import { afterEach, describe, expect, it } from 'vitest';
import { escapeXml, renderContributorCardSvg as renderContributorCardSvgFromIndex } from '../src';
import { createApp } from '../src/app';
import { canonicalizeJson, verifyPayload } from '../src/lib/crypto';
import { renderContributorCardSvg } from '../src/lib/svg';
import { createTestDb } from './helpers/d1';
import { createTestEnv, TEST_ED25519_PRIVATE_JWK } from './helpers/env';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

async function seedContributor(db: D1Database) {
  const t = Date.parse('2026-05-01T00:00:00.000Z');
  await db
    .prepare(
      `INSERT INTO contributor_stats
        (github_login, github_org, is_bot, avatar_url, prs_opened, prs_merged, prs_reviewed,
         issues_opened, discussions_opened, discussions_answered, total_additions, total_deletions,
         first_seen_at, last_active_at, updated_at)
       VALUES ('alice', 'acme-core', 0, 'https://avatars.example/alice', 3, 2, 4, 1, 1, 1, 100, 20, ?, ?, ?)`,
    )
    .bind(t, t + 86_400_000, t + 86_400_000)
    .run();
  await db
    .prepare(
      `INSERT INTO org_configs (github_org, commit_sha, ir_json, members_json, pushed_at)
       VALUES ('acme-core', 'sha1', '{"schema_version":1}', ?, ?)`,
    )
    .bind(
      JSON.stringify([
        {
          key: 'alice',
          name: 'Alice Chen',
          github_login: 'alice',
          identities: { discord: '987' },
          org_role: 'owner',
          bio: 'Runtime lead',
        },
      ]),
      t,
    )
    .run();
}

describe('Verifiable contributor proof and SVG card', () => {
  it('serves Ed25519-signed /c/:login/proof.json verifiable with /.well-known/osdi-pubkey.json', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    await seedContributor(d1);
    const env = createTestEnv(d1);
    const app = createApp();

    const proofRes = await app.request('/c/Alice/proof.json', { method: 'GET' }, env);
    expect(proofRes.status).toBe(200);
    expect(proofRes.headers.get('cache-control')).toContain('s-maxage=300');
    const proof = (await proofRes.json()) as Record<string, any>;
    expect(proof.version).toBe(1);
    expect(proof.type).toBe('osdi.contributor_proof');
    expect(proof.subject.github_login).toBe('alice');
    expect(proof.stats.prs_opened).toBe(3);
    expect(proof.stats.prs_merged).toBe(2);
    expect(proof.stats.prs_reviewed).toBe(4);
    expect(proof.roles[0]).toMatchObject({
      github_org: 'acme-core',
      key: 'alice',
      org_role: 'owner',
    });
    expect(typeof proof.signature).toBe('string');
    expect(proof.signature.length).toBeGreaterThan(20);

    const pubRes = await app.request('/.well-known/osdi-pubkey.json', { method: 'GET' }, env);
    expect(pubRes.status).toBe(200);
    expect(pubRes.headers.get('cache-control')).toContain('s-maxage=3600');
    const pubkey = (await pubRes.json()) as JsonWebKey;
    expect(pubkey.kty).toBe('OKP');
    expect(pubkey.crv).toBe('Ed25519');
    expect(typeof pubkey.x).toBe('string');
    expect(pubkey.x).toBe(TEST_ED25519_PRIVATE_JWK.x);

    const { signature, ...payload } = proof;
    const canonical = canonicalizeJson(payload);
    expect(await verifyPayload(pubkey, canonical, signature)).toBe(true);
    const tampered = canonicalizeJson({ ...payload, stats: { ...payload.stats, prs_merged: 99 } });
    expect(await verifyPayload(pubkey, tampered, signature)).toBe(false);

    // Signing keys stay strictly in Worker Secret env bindings; D1 system_kv never stores them.
    const kvRows = await d1
      .prepare(
        "SELECT key FROM system_kv WHERE key IN ('ed25519_private_key', 'ed25519_public_jwk')",
      )
      .all<{ key: string }>();
    expect(kvRows.results).toEqual([]);

    // Repeated requests keep the same public key.
    const pubRes2 = await app.request('/.well-known/osdi-pubkey.json', { method: 'GET' }, env);
    const pubkey2 = (await pubRes2.json()) as JsonWebKey;
    expect(pubkey2.x).toBe(pubkey.x);
  });

  it('renders pure TypeScript /c/:login/card.svg and returns 404 for unknown logins', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    await seedContributor(d1);
    const env = createTestEnv(d1);
    const app = createApp();

    const cardRes = await app.request('/c/alice/card.svg', { method: 'GET' }, env);
    expect(cardRes.status).toBe(200);
    expect(cardRes.headers.get('content-type')).toContain('image/svg+xml');
    expect(cardRes.headers.get('cache-control')).toContain('s-maxage=300');
    const svg = await cardRes.text();
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('width="960" height="340"');
    expect(svg).toContain('viewBox="0 0 960 340"');
    expect(svg).toContain('@alice');
    expect(svg).toContain('Merged PRs');
    expect(svg).toContain('>2<');
    expect(svg).toContain('acme-core · owner');
    expect(svg).toContain('Acme Open Source');
    expect(svg).toContain('VERIFIED CONTRIBUTOR');
    expect(svg).toContain('2026-05-01 → 2026-05-02');
    expect(svg).toContain('>+100<');
    expect(svg).toContain('>−20<');
    // Light default matches the OSDI website neo-brutalist palette.
    expect(svg).toContain('#FFFFFF');
    expect(svg).toContain('#EAE7DF');
    expect(svg).toContain('#8B5CF6');
    expect(svg).toContain('#FF702D');
    expect(svg).toContain('#B6B0D0');
    expect(svg).toContain('#22C55E');
    expect(svg).toContain('fill="#000000"');
    // Spacious 3-band geometry and enlarged radar.
    expect(svg).toContain('rx="8"');
    expect(svg).toContain('width="190" height="82"');
    expect(svg).toContain('width="244" height="180"');
    expect(svg).toContain('width="162" height="6"');
    expect(svg).toContain('>CODE<');
    expect(svg).toContain('>REVIEW<');
    expect(svg).toContain('>TRIAGE<');
    expect(svg).toContain('>Q&amp;A<');
    // Embedded CSS motion only: no scripts, no external fonts/assets.
    expect(svg).toContain('@keyframes');
    expect(svg).toContain('@keyframes sheenSweep');
    expect(svg).toContain('@keyframes riseIn');
    expect(svg).toContain('@keyframes barGrow');
    expect(svg).toContain('@keyframes radarIn');
    expect(svg).toContain('prefers-reduced-motion');
    expect(svg).toContain('class="spin"');
    expect(svg).toContain('class="pulse"');
    expect(svg).toContain('class="bar"');
    expect(svg).toContain('class="sheen"');
    expect(svg).toContain('class="radar"');
    expect(svg).toContain('class="vp"');
    expect(svg).toContain('<polygon');
    expect(svg).toContain('ED25519 VERIFIED');
    expect(svg).toContain('/c/alice/proof.json');
    expect(svg).not.toContain('<script');
    expect(svg).not.toMatch(/@import|fonts\.googleapis|href="https?:/);
    expect(Buffer.byteLength(svg, 'utf8')).toBeLessThan(14 * 1024);

    const darkRes = await app.request('/c/alice/card.svg?theme=dark', { method: 'GET' }, env);
    expect(darkRes.status).toBe(200);
    expect(darkRes.headers.get('content-type')).toContain('image/svg+xml');
    expect(darkRes.headers.get('cache-control')).toContain('s-maxage=300');
    const darkSvg = await darkRes.text();
    expect(darkSvg).not.toBe(svg);
    expect(darkSvg).toContain('width="960" height="340"');
    expect(darkSvg).toContain('viewBox="0 0 960 340"');
    expect(darkSvg).toContain('#161616');
    expect(darkSvg).toContain('#1D1D1D');
    expect(darkSvg).toContain('#262626');
    expect(darkSvg).toContain('#0D0D0D');
    expect(darkSvg).toContain('#FAFAFA');
    expect(darkSvg).toContain('#8B5CF6');
    expect(darkSvg).toContain('@alice');
    expect(darkSvg).toContain('@keyframes');
    expect(darkSvg).not.toContain('<script');
    expect(Buffer.byteLength(darkSvg, 'utf8')).toBeLessThan(14 * 1024);

    const badTheme = await app.request('/c/alice/card.svg?theme=neon', { method: 'GET' }, env);
    expect(badTheme.status).toBe(400);

    const missingProof = await app.request('/c/nobody/proof.json', { method: 'GET' }, env);
    expect(missingProof.status).toBe(404);
    const missingCard = await app.request('/c/nobody/card.svg', { method: 'GET' }, env);
    expect(missingCard.status).toBe(404);
  });

  it('renders footer role chips and an Open-Source Contributor fallback badge', () => {
    const base = {
      login: 'alice',
      siteName: 'OSDI',
      totals: {
        prs_opened: 1,
        prs_merged: 2,
        prs_reviewed: 3,
        issues_opened: 4,
        discussions_opened: 0,
        discussions_answered: 5,
        total_additions: 100,
        total_deletions: 20,
      },
      firstSeenAt: Date.parse('2026-05-01T00:00:00.000Z'),
      lastActiveAt: Date.parse('2026-05-02T00:00:00.000Z'),
    };

    const withRoles = renderContributorCardSvg({
      ...base,
      roles: [
        { github_org: 'acme-core', org_role: 'owner' },
        { github_org: 'osdi-labs', org_role: 'maintainer' },
        { github_org: 'signal-org', org_role: 'reviewer' },
        { github_org: 'ignored-org', org_role: 'member' },
      ],
    });
    expect(withRoles).toContain('acme-core · owner');
    expect(withRoles).toContain('osdi-labs · maintainer');
    expect(withRoles).toContain('signal-org · reviewer');
    expect(withRoles).not.toContain('ignored-org');
    expect(withRoles.match(/<rect x="2" y="2" width="178" height="26"/g)?.length).toBe(3);
    expect(withRoles).not.toContain('Open-Source Contributor');

    const noRoles = renderContributorCardSvg({ ...base, roles: [] });
    expect(noRoles).toContain('Open-Source Contributor');
    expect(noRoles).toContain('width="178" height="26"');
    expect(noRoles).toContain('viewBox="0 0 960 340"');
  });

  it('renders the official 2x2 mark, a sized verified pill, compact numbers, and a non-overlapping footer', () => {
    const base = {
      login: 'super-long-contributor-name',
      siteName: 'Open-Source Digital Infra',
      totals: {
        prs_opened: 12,
        prs_merged: 34,
        prs_reviewed: 21,
        issues_opened: 8,
        discussions_opened: 3,
        discussions_answered: 5,
        total_additions: 1240,
        total_deletions: 320,
      },
      roles: [
        { github_org: 'open-source-digital-infra', org_role: 'core-maintainer' },
        { github_org: 'very-long-organization-name', org_role: 'security-reviewer' },
        { github_org: 'another-extremely-long-org', org_role: 'release-manager' },
      ],
      firstSeenAt: Date.parse('2026-05-01T00:00:00.000Z'),
      lastActiveAt: Date.parse('2026-05-02T00:00:00.000Z'),
    };
    const svg = renderContributorCardSvg(base);

    // Official OSDI 2x2 mark: bordered tile with violet TL, coral TR, green BL, ink BR.
    const markFragments = [
      '<rect x="24" y="27" width="26" height="26" rx="2" fill="#FFFFFF" stroke="#000000" stroke-width="2"/>',
      '<rect x="28.5" y="31.5" width="7" height="7" rx="0.5" fill="#8B5CF6" stroke="#000000" stroke-width="1"/>',
      '<rect x="38.5" y="31.5" width="7" height="7" rx="0.5" fill="#FF702D" stroke="#000000" stroke-width="1"/>',
      '<rect x="28.5" y="41.5" width="7" height="7" rx="0.5" fill="#22C55E" stroke="#000000" stroke-width="1"/>',
      '<rect x="38.5" y="41.5" width="7" height="7" rx="0.5" fill="#000000" stroke="#000000" stroke-width="1"/>',
    ];
    let lastMarkIndex = -1;
    for (const fragment of markFragments) {
      const index = svg.indexOf(fragment);
      expect(index).toBeGreaterThan(lastMarkIndex);
      lastMarkIndex = index;
    }

    // Verified pill is wide enough for its text plus >=14px right padding and never collides in Band 1.
    expect(svg).toContain('width="176" height="22"');
    const pillMatch = svg.match(/<rect x="(\d+)" y="29" width="176" height="22"/);
    expect(pillMatch).not.toBeNull();
    const pillX = Number(pillMatch![1]);
    expect(pillX).toBeGreaterThanOrEqual(Math.ceil(58 + base.siteName.length * 8.6 + 18));
    expect(pillX + 176).toBeLessThanOrEqual(756 - 23 * 6.6 - 16);
    expect(svg).toContain(`<text class="mono" x="${pillX + 23}" y="43.5"`);

    // Footer verify path display login is capped and stays >=20px clear of the third role chip.
    const verifyMatch = svg.match(/ED25519 VERIFIED · \/c\/([^/]+)\/proof\.json/);
    expect(verifyMatch).not.toBeNull();
    expect(verifyMatch![1]).toBe('super-long…');
    expect(verifyMatch![1].length).toBeLessThanOrEqual(11);
    const verifyLength = `ED25519 VERIFIED · /c/${verifyMatch![1]}/proof.json`.length;
    const verifyLeftEstimate = 924 - Math.ceil(verifyLength * 6.35);
    const chipRects = [
      ...svg.matchAll(
        /<g transform="translate\((\d+),289\)"><rect x="2" y="2" width="(\d+)" height="26"/g,
      ),
    ];
    expect(chipRects.length).toBe(3);
    const lastChip = chipRects[chipRects.length - 1];
    const lastChipRight = Number(lastChip[1]) + Number(lastChip[2]) + 2;
    expect(verifyLeftEstimate - lastChipRight).toBeGreaterThanOrEqual(20);

    // Large LOC totals compact into the fixed-width delta pill while normal KPI values stay exact.
    const big = renderContributorCardSvg({
      ...base,
      login: 'alice-gh',
      siteName: 'Acme Open Source',
      roles: [{ github_org: 'acme', org_role: 'maintainer' }],
      totals: {
        ...base.totals,
        prs_opened: 99999,
        prs_merged: 99999,
        prs_reviewed: 99999,
        issues_opened: 99999,
        discussions_answered: 99999,
        total_additions: 1254300,
        total_deletions: 842100,
      },
    });
    expect(big).toContain('+1.3M');
    expect(big).toContain('−842k');
    expect(big).not.toContain('+1254300');
    expect(big).toContain('>99999<');
  });

  it('exports renderContributorCardSvg with optional passport customization from the server entrypoint', () => {
    const base = {
      login: 'alice',
      siteName: 'OSDI',
      totals: {
        prs_opened: 1,
        prs_merged: 2,
        prs_reviewed: 3,
        issues_opened: 4,
        discussions_opened: 0,
        discussions_answered: 5,
        total_additions: 100,
        total_deletions: 20,
      },
      firstSeenAt: Date.parse('2026-05-01T00:00:00.000Z'),
      lastActiveAt: Date.parse('2026-05-02T00:00:00.000Z'),
    };

    const defaultSvg = renderContributorCardSvgFromIndex({ ...base, roles: [] });
    expect(defaultSvg).toContain('VERIFIED CONTRIBUTOR');
    expect(defaultSvg).toContain('ED25519 VERIFIED · /c/alice/proof.json');

    const passportSvg = renderContributorCardSvgFromIndex({
      ...base,
      roles: [
        { github_org: 'acme-core', org_role: 'owner' },
        { github_org: 'osdi-labs', org_role: 'maintainer' },
        { github_org: 'signal-org', org_role: 'reviewer' },
        { github_org: 'fourth-org', org_role: 'member' },
        { github_org: 'fifth-org', org_role: 'member' },
      ],
      verifiedLabel: 'OSDI CLOUD PASSPORT',
      verifyPrefix: 'OSDI PASSPORT',
      verifyPath: '/u/alice/proof.json',
      subtitle: '4 verified orgs',
      overflowSummary: true,
    });
    expect(passportSvg).toContain('OSDI CLOUD PASSPORT');
    expect(passportSvg).toContain('OSDI PASSPORT · /u/alice/proof.json');
    expect(passportSvg).toContain('4 verified orgs');
    expect(passportSvg).toContain('+3 more orgs');
    expect(escapeXml('<passport>')).toBe('&lt;passport&gt;');
  });

  it('reflects issues_replied and community_replied in the KPI/radar inputs backward-compatibly', () => {
    const baseTotals = {
      prs_opened: 1,
      prs_merged: 2,
      prs_reviewed: 3,
      issues_opened: 4,
      discussions_opened: 0,
      discussions_answered: 5,
      total_additions: 100,
      total_deletions: 20,
    };
    const base = {
      login: 'alice',
      siteName: 'OSDI',
      totals: baseTotals,
      roles: [],
      firstSeenAt: Date.parse('2026-05-01T00:00:00.000Z'),
      lastActiveAt: Date.parse('2026-05-02T00:00:00.000Z'),
    };
    const baseline = renderContributorCardSvg(base);
    const omittedExplicitUndefined = renderContributorCardSvg({
      ...base,
      totals: {
        ...baseTotals,
        issues_replied: undefined,
        community_replied: undefined,
        discord_posts_opened: undefined,
      },
    });
    expect(omittedExplicitUndefined).toBe(baseline);

    const withReplies = renderContributorCardSvg({
      ...base,
      totals: {
        ...baseTotals,
        issues_replied: 6,
        discord_posts_opened: 2,
        community_replied: 9,
      },
    });
    // Issues KPI/radar uses issues_opened (4) + issues_replied (6) = 10; Q&A uses max(community_replied 9, answered 5) = 9.
    expect(withReplies).toContain('font-weight="800" fill="#000000">10</text>');
    expect(withReplies).toContain('font-weight="800" fill="#000000">9</text>');
    expect(withReplies).not.toBe(baseline);

    const answeredWins = renderContributorCardSvg({
      ...base,
      totals: {
        ...baseTotals,
        community_replied: 2,
      },
    });
    expect(answeredWins).toContain('font-weight="800" fill="#000000">5</text>');
  });

  it('escapes all interpolated strings in the SVG card template', () => {
    const svg = renderContributorCardSvg({
      login: 'a<script>&"\'',
      siteName: '<img src=x onerror=alert(1)>',
      totals: {
        prs_opened: 1,
        prs_merged: 1,
        prs_reviewed: 0,
        issues_opened: 0,
        discussions_opened: 0,
        discussions_answered: 0,
        total_additions: 10,
        total_deletions: 2,
      },
      roles: [{ github_org: '<svg onload=alert(1)>', org_role: 'owner & "lead"' }],
      firstSeenAt: Date.parse('2026-05-01T00:00:00.000Z'),
      lastActiveAt: Date.parse('2026-05-02T00:00:00.000Z'),
    });
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('<img');
    expect(svg).not.toContain('<svg onload');
    expect(svg).toContain('&lt;script&gt;');
    expect(svg).toContain('&lt;img');
    expect(svg).toContain('&amp;');
    expect(svg).toContain('&quot;');
    expect(svg).toContain('&apos;');
  });
});
