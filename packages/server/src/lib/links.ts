export type LinkRelation = 'fixes' | 'closes' | 'mentions' | 'cross_ref';

export interface ExtractedLink {
  fromUri: string;
  toUri: string;
  relation: LinkRelation;
  detectedAt: number;
}

function classifyKeyword(keyword: string): LinkRelation {
  const k = keyword.toLowerCase();
  if (k.startsWith('close')) return 'closes';
  return 'fixes';
}

/**
 * Extract references from arbitrary thread/comment text:
 * - Fixes #12 / Closes #34 shorthand (resolved against the current repository)
 * - github.com/<org>/<repo>/(issues|pull|discussions)/<n> URLs
 * - discord.com/channels/<guild>/<thread_id>(/<message_id>)? URLs
 */
export function extractThreadLinks(
  fromUri: string,
  repoFullName: string | null | undefined,
  text: string,
  detectedAt: number = Date.now(),
): ExtractedLink[] {
  const links = new Map<string, ExtractedLink>();
  const repo = repoFullName?.toLowerCase() ?? '';
  const add = (toUri: string, relation: LinkRelation) => {
    if (!toUri || toUri === fromUri) return;
    const key = `${toUri}\u0000${relation}`;
    if (!links.has(key)) links.set(key, { fromUri, toUri, relation, detectedAt });
  };

  if (!text) return [];

  // Shorthand Fixes/Closes #N in the same repo.
  const shorthand =
    /\b(fixes|fix|fixed|closes|close|closed|resolves|resolve|resolved)\s+#(\d+)\b/gi;
  if (repo) {
    for (const match of text.matchAll(shorthand)) {
      add(`gh:${repo}#${match[2]}`, classifyKeyword(match[1]));
    }
  }

  // GitHub issue / PR / discussion URLs.
  const githubUrl =
    /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(issues|pull|discussions)\/(\d+)/gi;
  for (const match of text.matchAll(githubUrl)) {
    const owner = match[1].toLowerCase();
    const name = match[2].toLowerCase();
    const kind = match[3].toLowerCase();
    const number = match[4];
    const before = text.slice(Math.max(0, (match.index ?? 0) - 32), match.index ?? 0);
    const keyword = /(fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s*$/i.exec(before);
    const relation: LinkRelation = keyword ? classifyKeyword(keyword[1]) : 'mentions';
    const target =
      kind === 'discussions' ? `disc:${owner}/${name}#${number}` : `gh:${owner}/${name}#${number}`;
    add(target, relation);
  }

  // Discord thread / message links (second channel-like segment is the thread id).
  const discordUrl =
    /https?:\/\/(?:www\.)?(?:discord(?:app)?\.com|discord\.gg)\/channels\/(\d+)\/(\d+)(?:\/(\d+))?/gi;
  for (const match of text.matchAll(discordUrl)) {
    add(`discord:${match[2]}`, 'mentions');
  }

  return Array.from(links.values());
}

export function mergeLinks(...groups: ExtractedLink[][]): ExtractedLink[] {
  const map = new Map<string, ExtractedLink>();
  for (const group of groups) {
    for (const link of group) {
      const key = `${link.fromUri}\u0000${link.toUri}\u0000${link.relation}`;
      if (!map.has(key)) map.set(key, link);
    }
  }
  return Array.from(map.values());
}
