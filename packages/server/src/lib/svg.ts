export function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function formatDay(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  return new Date(ms).toISOString().slice(0, 10);
}

function safeCount(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.trunc(n);
}

function trimCompact(value: number): string {
  const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function compactNumber(value: number): string {
  if (value >= 1_000_000_000_000) return `${trimCompact(value / 1_000_000_000_000)}T`;
  if (value >= 1_000_000_000) return `${trimCompact(value / 1_000_000_000)}B`;
  if (value >= 1_000_000) return `${trimCompact(value / 1_000_000)}M`;
  if (value >= 10_000) return `${trimCompact(value / 1_000)}k`;
  return String(value);
}

export type ContributorCardTheme = 'light' | 'dark';

export interface ContributorCardInput {
  login: string;
  siteName: string;
  totals: {
    prs_opened: number;
    prs_merged: number;
    prs_reviewed: number;
    issues_opened: number;
    discussions_opened: number;
    discussions_answered: number;
    issues_replied?: number;
    discord_posts_opened?: number;
    community_replied?: number;
    total_additions: number;
    total_deletions: number;
  };
  roles: Array<{ github_org: string; org_role: string; name?: string | null }>;
  firstSeenAt: number;
  lastActiveAt: number;
  theme?: ContributorCardTheme;
  verifiedLabel?: string;
  verifyPrefix?: string;
  verifyPath?: string;
  subtitle?: string;
  overflowSummary?: boolean;
}

interface CardPalette {
  canvas: string | null;
  surface: string;
  panel: string;
  dot: string;
  ink: string;
  muted: string;
  shadow: string;
  violet: string;
  coral: string;
  lilac: string;
  green: string;
  track: string;
  pillBg: string;
  pillText: string;
  onAccent: string;
}

const PALETTES: Record<ContributorCardTheme, CardPalette> = {
  light: {
    canvas: null,
    surface: '#FFFFFF',
    panel: '#F6F5F1',
    dot: '#EAE7DF',
    ink: '#000000',
    muted: '#4B505B',
    shadow: '#000000',
    violet: '#8B5CF6',
    coral: '#FF702D',
    lilac: '#B6B0D0',
    green: '#22C55E',
    track: '#E4E1D8',
    pillBg: '#EAFBF0',
    pillText: '#15803D',
    onAccent: '#FFFFFF',
  },
  dark: {
    canvas: '#0D0D0D',
    surface: '#161616',
    panel: '#1D1D1D',
    dot: '#262626',
    ink: '#FAFAFA',
    muted: '#A1A7B3',
    shadow: '#8B5CF6',
    violet: '#A78BFA',
    coral: '#FF702D',
    lilac: '#B6B0D0',
    green: '#4ADE80',
    track: '#2E2E2E',
    pillBg: '#103322',
    pillText: '#4ADE80',
    onAccent: '#0D0D0D',
  },
};

// Band geometry constants for the 960 x 340 spacious card.
const CARD_X = 4;
const CARD_Y = 4;
const CARD_W = 944;
const CARD_H = 324;
const RADAR_CX = 802;
const RADAR_CY = 174;
const RADAR_MAX_R = 62;

export function renderContributorCardSvg(input: ContributorCardInput): string {
  const theme: ContributorCardTheme = input.theme === 'dark' ? 'dark' : 'light';
  const p = PALETTES[theme];

  const rawLogin = input.login || 'osdi';
  const shortLogin = truncate(rawLogin, 18);
  const login = escapeXml(shortLogin);
  const loginAttr = escapeXml(truncate(rawLogin, 32));
  const shortSiteName = truncate(input.siteName || 'OSDI', 26);
  const siteName = escapeXml(shortSiteName);
  const initials = escapeXml(rawLogin.slice(0, 2).toUpperCase() || 'OS');

  const merged = safeCount(input.totals.prs_merged);
  const reviews = safeCount(input.totals.prs_reviewed);
  const issues = safeCount(input.totals.issues_opened) + safeCount(input.totals.issues_replied);
  const qa = Math.max(
    safeCount(input.totals.community_replied),
    safeCount(input.totals.discussions_answered),
  );
  const additions = safeCount(input.totals.total_additions);
  const deletions = safeCount(input.totals.total_deletions);

  const stats = [
    { label: 'Merged PRs', value: merged, accent: p.violet },
    { label: 'Reviews', value: reviews, accent: p.coral },
    { label: 'Issues', value: issues, accent: p.lilac },
    { label: 'Q&A', value: qa, accent: p.green },
  ];
  const activityTotal = stats.reduce((sum, stat) => sum + stat.value, 0);
  const kpiMarkup = stats
    .map((stat, index) => {
      const x = 264 + (index % 2) * 206;
      const y = 84 + Math.floor(index / 2) * 98;
      const share =
        stat.value <= 0 || activityTotal <= 0
          ? 0
          : Math.min(1, Math.max(0.12, stat.value / activityTotal));
      const valueLabel = stat.value >= 1_000_000 ? compactNumber(stat.value) : String(stat.value);
      const valueFontSize = valueLabel.length > 7 ? 20 : 28;
      const delay = (index * 0.1 + 0.05).toFixed(2);
      return `<g transform="translate(${x},${y})">
      <g class="kpi" style="animation-delay:${delay}s">
        <rect x="3" y="3" width="190" height="82" rx="6" fill="${p.shadow}"/>
        <rect width="190" height="82" rx="6" fill="${p.panel}" stroke="${p.ink}" stroke-width="2"/>
        <rect x="13" y="11" width="9" height="9" rx="1.5" fill="${stat.accent}"/>
        <text x="27" y="19.5" font-size="11" font-weight="700" fill="${p.ink}">${escapeXml(stat.label)}</text>
        <text x="13" y="55" font-size="${valueFontSize}" font-weight="800" fill="${p.ink}">${valueLabel}</text>
        <rect x="14" y="66" width="162" height="6" rx="3" fill="${p.track}"/>
        <rect class="bar" x="14" y="66" width="162" height="6" rx="3" fill="${stat.accent}" style="--s:${share.toFixed(3)};animation-delay:${(index * 0.1 + 0.2).toFixed(2)}s"/>
      </g>
    </g>`;
    })
    .join('\n    ');

  const activeRange = escapeXml(
    `${formatDay(input.firstSeenAt)} → ${formatDay(input.lastActiveAt)}`,
  );
  const additionsLabel = compactNumber(additions);
  const deletionsLabel = compactNumber(deletions);

  const verifiedLabel = input.verifiedLabel || 'VERIFIED CONTRIBUTOR';
  // Keep the historical default pill width; custom labels scale with their length.
  const verifiedPillWidth = input.verifiedLabel
    ? Math.max(150, Math.min(230, Math.ceil(verifiedLabel.length * 7.2 + 34)))
    : 176;
  const activeRangeX = 756;
  const activeRangeWidthEstimate = 23 * 6.6;
  const siteNameRightEstimate = 58 + shortSiteName.length * 8.6;
  const pillMaxX = Math.floor(activeRangeX - activeRangeWidthEstimate - 16 - verifiedPillWidth);
  const pillX = Math.min(Math.max(286, Math.ceil(siteNameRightEstimate + 18)), pillMaxX);

  // 4-axis radar (CODE / REVIEW / TRIAGE / Q&A), log-normalized with a visible minimum radius.
  const maxR = RADAR_MAX_R;
  const cx = RADAR_CX;
  const cy = RADAR_CY;
  const axisValues = [merged, reviews, issues, qa];
  const maxValue = Math.max(...axisValues, 1);
  const normalized = axisValues.map((value) => {
    if (value <= 0) return 0.06;
    const ratio = Math.log1p(value) / Math.log1p(maxValue);
    return Math.max(0.22, Math.min(1, ratio));
  });
  const axisPoint = (value: number, axis: number): [number, number] => {
    const radius = maxR * value;
    if (axis === 0) return [cx, cy - radius];
    if (axis === 1) return [cx + radius, cy];
    if (axis === 2) return [cx, cy + radius];
    return [cx - radius, cy];
  };
  const diamond = (radius: number) =>
    `${cx},${cy - radius} ${cx + radius},${cy} ${cx},${cy + radius} ${cx - radius},${cy}`;
  const radarPoints = normalized
    .map((value, axis) => {
      const [x, y] = axisPoint(value, axis);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const radarVertices = normalized
    .map((value, axis) => {
      const [x, y] = axisPoint(value, axis);
      const color = stats[axis].accent;
      const delay = (axis * 0.5).toFixed(1);
      return `<circle class="vp" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="8" fill="${color}" style="animation-delay:${delay}s"/>
        <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.8" fill="${color}" stroke="${p.ink}" stroke-width="1.6"/>`;
    })
    .join('\n        ');

  const roleColors = [p.lilac, p.violet, p.coral];
  const useOverflowSummary = input.overflowSummary === true && input.roles.length > 3;
  const roles = useOverflowSummary
    ? [
        ...input.roles.slice(0, 2).map((role) => ({
          label: `${role.github_org} · ${role.org_role}`,
        })),
        { label: `+${input.roles.length - 2} more orgs` },
      ]
    : input.roles.slice(0, 3).map((role) => ({
        label: `${role.github_org} · ${role.org_role}`,
      }));

  // Decorative mono verification barcode derived deterministically from the login.
  // The path display login is capped so the footer verification block never collides with role chips.
  const verifyPrefix = input.verifyPrefix || 'ED25519 VERIFIED';
  const verifyPath = input.verifyPath || `/c/${truncate(shortLogin, 11)}/proof.json`;
  const verifyText = `${verifyPrefix} · ${verifyPath}`;
  const verifyTextWidth = Math.ceil(verifyText.length * 6.35);
  const verifyStart = 924 - verifyTextWidth;
  const barcodeEnd = verifyStart - 10;
  const barcodeWidths: number[] = [];
  for (let i = 0; i < 9; i += 1) {
    const code = shortLogin.charCodeAt(i % shortLogin.length) || 65;
    barcodeWidths.push(1 + ((code + i) % 2));
  }
  const barcodeWidth = barcodeWidths.reduce((sum, width) => sum + width, 0) + 8 * 1.2;
  const barcodeStart = Math.max(24, barcodeEnd - barcodeWidth);

  // Role chips flex so there is always at least 20px clearance before the barcode/verify text.
  const chipGap = 12;
  const chipCount = Math.max(1, roles.length);
  const chipAvailable = Math.min(verifyStart, barcodeStart) - 20 - 24;
  const chipWidth = Math.max(
    128,
    Math.min(178, Math.floor((chipAvailable - chipGap * (chipCount - 1)) / chipCount)),
  );
  const chipStride = chipWidth + chipGap;
  const chipLabelMax = Math.max(12, Math.min(26, Math.floor((chipWidth - 18) / 5.8)));
  const badgeMarkup =
    roles.length > 0
      ? roles
          .map((role, index) => {
            const label = escapeXml(truncate(role.label, chipLabelMax));
            const x = 24 + index * chipStride;
            const fill = roleColors[index % roleColors.length];
            return `<g transform="translate(${x},289)">
        <rect x="2" y="2" width="${chipWidth}" height="26" rx="4" fill="${p.shadow}"/>
        <rect width="${chipWidth}" height="26" rx="4" fill="${fill}" stroke="${p.ink}" stroke-width="2"/>
        <text x="${chipWidth / 2}" y="17" font-size="10.5" font-weight="700" fill="#000000" text-anchor="middle">${label}</text>
      </g>`;
          })
          .join('\n    ')
      : `<g transform="translate(24,289)">
        <rect x="2" y="2" width="${chipWidth}" height="26" rx="4" fill="${p.shadow}"/>
        <rect width="${chipWidth}" height="26" rx="4" fill="${p.panel}" stroke="${p.ink}" stroke-width="2"/>
        <text x="${chipWidth / 2}" y="17" font-size="10.5" font-weight="700" fill="${p.ink}" text-anchor="middle">Open-Source Contributor</text>
      </g>`;
  const bars: string[] = [];
  let barX = barcodeStart;
  for (let i = 0; i < 9; i += 1) {
    const code = shortLogin.charCodeAt(i % shortLogin.length) || 65;
    const width = barcodeWidths[i];
    const height = 11 + ((code * 3 + i * 5) % 7);
    bars.push(
      `<rect x="${barX.toFixed(1)}" y="${(309 - height).toFixed(1)}" width="${width}" height="${height}" fill="${p.muted}"/>`,
    );
    barX += width + 1.2;
  }

  const canvasMarkup = p.canvas ? `\n  <rect width="960" height="340" fill="${p.canvas}"/>` : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="340" viewBox="0 0 960 340" role="img" aria-label="OSDI contributor card for ${loginAttr}">
  <style>
    text{font-family:ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif}
    .mono{font-family:ui-monospace,'SFMono-Regular',Menlo,Consolas,monospace}
    .kpi{animation:riseIn .7s cubic-bezier(.2,.8,.2,1) both}
    .bar{transform-box:fill-box;transform-origin:left center;transform:scaleX(var(--s));animation:barGrow 1s cubic-bezier(.2,.8,.2,1) both}
    .spin{transform-box:view-box;transform-origin:134px 146px;animation:spin 20s linear infinite}
    .pulse{transform-box:fill-box;transform-origin:center;animation:pulse 1.8s ease-in-out infinite}
    .radar{transform-box:view-box;transform-origin:${cx}px ${cy}px;animation:radarIn 1s cubic-bezier(.2,.8,.2,1) .25s both}
    .vp{transform-box:fill-box;transform-origin:center;animation:vertexPulse 2.8s ease-in-out infinite}
    .sheen{animation:sheenSweep 6.5s ease-in-out infinite}
    @keyframes riseIn{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}
    @keyframes barGrow{from{transform:scaleX(0)}to{transform:scaleX(var(--s))}}
    @keyframes spin{to{transform:rotate(360deg)}}
    @keyframes pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.35;transform:scale(1.7)}}
    @keyframes radarIn{from{opacity:0;transform:scale(.15);stroke-dashoffset:1}to{opacity:1;transform:scale(1);stroke-dashoffset:0}}
    @keyframes vertexPulse{0%,100%{opacity:.55;transform:scale(1)}50%{opacity:0;transform:scale(1.9)}}
    @keyframes sheenSweep{0%{transform:translateX(0)}55%,100%{transform:translateX(1300px)}}
    @media (prefers-reduced-motion:reduce){*{animation:none!important}}
  </style>
  <defs>
    <clipPath id="cardClip"><rect x="${CARD_X}" y="${CARD_Y}" width="${CARD_W}" height="${CARD_H}" rx="8"/></clipPath>
    <pattern id="dots" width="14" height="14" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.2" fill="${p.dot}"/></pattern>
    <linearGradient id="sheen" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${p.violet}" stop-opacity="0"/>
      <stop offset="45%" stop-color="${p.violet}" stop-opacity="0.22"/>
      <stop offset="55%" stop-color="#FFFFFF" stop-opacity="${theme === 'dark' ? '0.16' : '0.36'}"/>
      <stop offset="100%" stop-color="${p.violet}" stop-opacity="0"/>
    </linearGradient>
  </defs>${canvasMarkup}
  <rect x="12" y="12" width="944" height="324" rx="8" fill="${p.shadow}"/>
  <rect x="4" y="4" width="944" height="324" rx="8" fill="${p.surface}"/>
  <rect x="4" y="4" width="944" height="324" rx="8" fill="url(#dots)"/>

  <g clip-path="url(#cardClip)">
    <rect x="4" y="4" width="236" height="8" fill="${p.violet}"/>
    <rect x="240" y="4" width="236" height="8" fill="${p.coral}"/>
    <rect x="476" y="4" width="236" height="8" fill="${p.lilac}"/>
    <rect x="712" y="4" width="236" height="8" fill="${p.green}"/>
    <path d="M240 4v8M476 4v8M712 4v8M4 12h944" stroke="${p.ink}" stroke-width="2"/>
  </g>

  <!-- Band 1: header strip -->
  <g>
    <rect x="24" y="27" width="26" height="26" rx="2" fill="${p.surface}" stroke="${p.ink}" stroke-width="2"/>
    <rect x="28.5" y="31.5" width="7" height="7" rx="0.5" fill="${p.violet}" stroke="${p.ink}" stroke-width="1"/>
    <rect x="38.5" y="31.5" width="7" height="7" rx="0.5" fill="${p.coral}" stroke="${p.ink}" stroke-width="1"/>
    <rect x="28.5" y="41.5" width="7" height="7" rx="0.5" fill="${p.green}" stroke="${p.ink}" stroke-width="1"/>
    <rect x="38.5" y="41.5" width="7" height="7" rx="0.5" fill="${p.ink}" stroke="${p.ink}" stroke-width="1"/>
    <text x="58" y="45" font-size="14" font-weight="800" fill="${p.ink}">${siteName}</text>
    <rect x="${pillX}" y="29" width="${verifiedPillWidth}" height="22" rx="11" fill="${p.pillBg}" stroke="${p.green}" stroke-width="1.5"/>
    <circle class="pulse" cx="${pillX + 13}" cy="40" r="3.2" fill="${p.green}"/>
    <text class="mono" x="${pillX + 23}" y="43.5" font-size="10" font-weight="700" letter-spacing="0.6" fill="${p.pillText}">${escapeXml(verifiedLabel)}</text>
    <text class="mono" x="${activeRangeX}" y="44" font-size="11" fill="${p.muted}" text-anchor="end">${activeRange}</text>
    <rect x="772" y="28" width="152" height="24" rx="12" fill="${p.panel}" stroke="${p.ink}" stroke-width="2"/>
    <text class="mono" x="848" y="44" font-size="11" font-weight="700" text-anchor="middle"><tspan fill="${p.green}">+${additionsLabel}</tspan><tspan fill="${p.muted}"> / </tspan><tspan fill="${p.coral}">−${deletionsLabel}</tspan></text>
    <path d="M4 68h944" stroke="${p.ink}" stroke-width="2"/>
  </g>

  <!-- Band 2: left identity column -->
  <g>
    <circle class="spin" cx="134" cy="146" r="52" fill="none" stroke="${p.violet}" stroke-width="2.5" stroke-dasharray="6 8"/>
    <circle cx="134" cy="146" r="42" fill="${p.violet}" stroke="${p.ink}" stroke-width="2.5"/>
    <text x="134" y="156" font-size="28" font-weight="800" fill="${p.onAccent}" text-anchor="middle">${initials}</text>
    <text x="134" y="222" font-size="21" font-weight="800" fill="${p.ink}" text-anchor="middle">@${login}</text>
    <text x="134" y="243" font-size="11.5" fill="${p.muted}" text-anchor="middle">${escapeXml(
      input.subtitle ||
        (input.roles.length > 0
          ? truncate(`${input.roles[0].github_org} · ${input.roles[0].org_role}`, 26)
          : shortSiteName),
    )}</text>
  </g>

  <!-- Band 2: center 2x2 KPI grid -->
  <g>
    ${kpiMarkup}
  </g>

  <!-- Band 2: right 4-axis contribution radar -->
  <g>
    <rect x="683" y="87" width="244" height="180" rx="6" fill="${p.shadow}"/>
    <rect x="680" y="84" width="244" height="180" rx="6" fill="${p.panel}" stroke="${p.ink}" stroke-width="2"/>
    <text class="mono" x="690" y="98" font-size="8" font-weight="700" letter-spacing="1" fill="${p.muted}">4-AXIS</text>
    <polygon points="${diamond(maxR * 0.33)}" fill="none" stroke="${p.track}" stroke-width="1"/>
    <polygon points="${diamond(maxR * 0.66)}" fill="none" stroke="${p.track}" stroke-width="1"/>
    <polygon points="${diamond(maxR)}" fill="none" stroke="${p.muted}" stroke-opacity="0.55" stroke-width="1"/>
    <path d="M${cx} ${cy - maxR}V${cy + maxR}M${cx - maxR} ${cy}H${cx + maxR}" stroke="${p.track}" stroke-width="1"/>
    <polygon class="radar" points="${radarPoints}" pathLength="1" stroke-dasharray="1" stroke-dashoffset="0" fill="${p.violet}" fill-opacity="0.28" stroke="${p.violet}" stroke-width="2.5" stroke-linejoin="round"/>
    ${radarVertices}
    <text class="mono" x="${cx}" y="104" font-size="10" font-weight="700" fill="${p.ink}" text-anchor="middle">CODE</text>
    <text class="mono" x="872" y="178" font-size="10" font-weight="700" fill="${p.ink}">REVIEW</text>
    <text class="mono" x="${cx}" y="252" font-size="10" font-weight="700" fill="${p.ink}" text-anchor="middle">TRIAGE</text>
    <text class="mono" x="732" y="178" font-size="10" font-weight="700" fill="${p.ink}" text-anchor="end">Q&amp;A</text>
  </g>

  <!-- Band 3: bottom credential strip -->
  <path d="M4 276h944" stroke="${p.ink}" stroke-width="2"/>
  <g>
    ${badgeMarkup}
  </g>
  <g>
    ${bars.join('')}
    <text class="mono" x="924" y="307" font-size="10.5" fill="${p.muted}" text-anchor="end">${escapeXml(verifyText)}</text>
  </g>

  <!-- Kinetic sheen clipped to the card interior -->
  <g clip-path="url(#cardClip)" opacity="0.9">
    <g class="sheen">
      <rect x="-200" y="0" width="140" height="340" fill="url(#sheen)" transform="skewX(-20)"/>
    </g>
  </g>
  <rect x="4" y="4" width="944" height="324" rx="8" fill="none" stroke="${p.ink}" stroke-width="2.5"/>
</svg>`.replace(/\n\s*/g, '');
}
