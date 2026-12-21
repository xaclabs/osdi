export function formatThreadUri(uri: string): string {
  if (uri.startsWith('gh:')) {
    const rest = uri.slice(3);
    const [repo, num] = rest.split('#');
    if (repo && num) return `${repo}#${num}`;
    return repo || uri;
  }
  if (uri.startsWith('discord:')) {
    return `Discord · ${uri.slice(8)}`;
  }
  if (uri.startsWith('disc:')) {
    return `Discussion · ${uri.slice(5)}`;
  }
  return uri;
}

export function threadUriKind(uri: string): string {
  if (uri.startsWith('discord:')) return 'discord_post';
  if (uri.startsWith('disc:')) return 'discussion';
  return 'issue';
}
