import { useQueries } from '@tanstack/react-query';
import {
  ArrowUpRight,
  Boxes,
  Building2,
  Check,
  ExternalLink,
  Globe,
  Hash,
  Layers,
  MessageCircle,
  Network,
  Radio,
  ShieldCheck,
  Tag as TagIcon,
  Users,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { ContributorAvatar, GroupKindBadge, LabelChip, RoleBadge } from '../components/Badges';
import { GitHubMark, SlackMark } from '../components/Icons';
import {
  EmptyState,
  ErrorState,
  InlineStat,
  LoadingState,
  PageHeader,
  Panel,
  PanelHeader,
} from '../components/States';
import { useOrg } from '../context/OrgContext';
import { useLocale } from '../i18n/LocaleContext';
import type { MessageKey } from '../i18n/messages';
import { getOrg } from '../lib/api';
import { formatDateTime, formatNumber, formatRelativeTime, shortSha } from '../lib/format';
import { queryKeys } from '../lib/queries';
import type {
  OrgGroup,
  OrgMember,
  OrgRepo,
  OrgRepoLabel,
  OrgSnapshot,
  OrgSource,
} from '../lib/types';
import { safeExternalUrl } from '../lib/url';

const SETTING_KEYS: Record<string, MessageKey> = {
  has_issues: 'governance.setting.has_issues',
  has_discussions: 'governance.setting.has_discussions',
  has_wiki: 'governance.setting.has_wiki',
  has_projects: 'governance.setting.has_projects',
  allow_squash_merge: 'governance.setting.allow_squash_merge',
  allow_merge_commit: 'governance.setting.allow_merge_commit',
  allow_rebase_merge: 'governance.setting.allow_rebase_merge',
  delete_branch_on_merge: 'governance.setting.delete_branch_on_merge',
};

const ACCESS_STYLES: Record<string, string> = {
  admin: 'border-line-soft bg-danger-soft text-danger',
  maintain: 'border-line-soft bg-amber-soft text-amber',
  push: 'border-line-soft bg-violet-soft text-violet-ink',
  triage: 'border-line-soft bg-violet-soft text-violet-ink',
  pull: 'border-line-soft bg-surface-2 text-muted',
};

function MemberChip({
  login,
  membersByLogin,
}: {
  login: string;
  membersByLogin: Map<string, OrgMember>;
}) {
  const member = membersByLogin.get(login.toLowerCase());
  return (
    <Link
      to={`/c/${encodeURIComponent(login)}`}
      className="inline-flex max-w-full items-center gap-2 rounded-full border border-line-soft bg-surface py-1 pl-1 pr-2.5 text-xs text-ink transition hover:border-line hover:bg-violet-soft hover:text-violet-ink"
    >
      <ContributorAvatar login={login} size="xs" />
      <span className="truncate">{member?.name || login}</span>
      <span className="hidden truncate font-mono text-[10px] text-muted sm:inline">@{login}</span>
    </Link>
  );
}

function GroupCard({
  group,
  membersByLogin,
  orgBadge,
}: {
  group: OrgGroup;
  membersByLogin: Map<string, OrgMember>;
  orgBadge?: string;
}) {
  const { t } = useLocale();
  const leads = group.leads ?? [];
  const members = group.members ?? [];
  const privacyLabel = (privacy: string): string => {
    switch (privacy.toLowerCase()) {
      case 'closed':
        return t('governance.privacy.closed');
      case 'secret':
        return t('governance.privacy.secret');
      case 'unknown':
        return t('governance.privacy.unknown');
      default:
        return privacy;
    }
  };
  return (
    <article className="rounded-[4px] border border-line-soft bg-surface-2 p-4 transition hover:border-line">
      <div className="flex flex-wrap items-center gap-2">
        <GroupKindBadge kind={group.kind} />
        <h3 className="font-mono text-sm font-semibold text-ink">{group.key}</h3>
        {orgBadge ? (
          <span className="rounded-full border border-line-soft bg-surface px-2 py-0.5 font-mono text-[10px] text-muted">
            {orgBadge}
          </span>
        ) : null}
        {group.github_team ? (
          <span className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-line-soft bg-signal-soft px-2 py-0.5 font-mono text-[10px] text-signal-ink">
            <GitHubMark className="h-3 w-3" />
            team:{group.github_team.slug ?? group.key}
            {group.github_team.privacy ? ` · ${privacyLabel(group.github_team.privacy)}` : ''}
          </span>
        ) : null}
      </div>
      {group.description ? (
        <p className="mt-2 text-xs leading-relaxed text-muted">{group.description}</p>
      ) : null}
      {group.github_team?.parent_team ? (
        <div className="mt-2 text-[11px] text-muted">
          {t('governance.group.parentTeam')}{' '}
          <span className="font-mono text-ink">{group.github_team.parent_team}</span>
        </div>
      ) : null}

      <div className="mt-4 space-y-3">
        <div>
          <div className="mb-1.5 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wider text-muted">
            {t('governance.group.leads')}
            <span className="rounded-full border border-line-soft bg-surface px-1.5 py-0.5 font-mono text-[10px] text-coral-ink">
              {leads.length}
            </span>
          </div>
          {leads.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {leads.map((login) => (
                <MemberChip key={login} login={login} membersByLogin={membersByLogin} />
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-muted">{t('governance.group.noLeads')}</p>
          )}
        </div>
        <div>
          <div className="mb-1.5 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wider text-muted">
            {t('governance.group.members')}
            <span className="rounded-full border border-line-soft bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted">
              {members.length}
            </span>
          </div>
          {members.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {members.map((login) => (
                <MemberChip key={login} login={login} membersByLogin={membersByLogin} />
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-muted">{t('governance.group.noMembers')}</p>
          )}
        </div>
      </div>
    </article>
  );
}

function RepoCard({ repo, groupLabel }: { repo: OrgRepo; groupLabel: (key: string) => string }) {
  const { t } = useLocale();
  const fullName = repo.full_name || repo.name;
  const topics = repo.topics ?? [];
  const owners = repo.owner_groups ?? [];
  const labels = repo.labels ?? [];
  const permissions = Object.entries(repo.team_permissions ?? {});
  const settings = Object.entries(repo.settings ?? {});
  const repoUrl = safeExternalUrl(`https://github.com/${fullName}`);
  const homepageUrl = safeExternalUrl(repo.homepage);
  return (
    <article className="rounded-[4px] border border-line-soft bg-surface-2 p-4 transition hover:border-line">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {repoUrl ? (
              <a
                href={repoUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 font-mono text-sm font-semibold text-ink transition hover:text-violet-ink"
              >
                <GitHubMark className="h-3.5 w-3.5 text-muted" />
                {fullName}
                <ExternalLink className="h-3 w-3 text-muted" aria-hidden="true" />
              </a>
            ) : (
              <span className="inline-flex items-center gap-1.5 font-mono text-sm font-semibold text-ink">
                <GitHubMark className="h-3.5 w-3.5 text-muted" />
                {fullName}
              </span>
            )}
            {repo.archived ? (
              <span className="rounded-full border border-line-soft bg-surface px-2 py-0.5 text-[10px] font-medium text-muted">
                {t('governance.repo.archived')}
              </span>
            ) : null}
          </div>
          {repo.description ? (
            <p className="mt-1.5 text-xs leading-relaxed text-muted">{repo.description}</p>
          ) : null}
        </div>
        {homepageUrl ? (
          <a
            href={homepageUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-line bg-surface px-2.5 py-1 text-[11px] text-violet-ink transition hover:border-violet"
          >
            <Globe className="h-3 w-3" aria-hidden="true" />
            {t('governance.repo.homepage')}
            <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
          </a>
        ) : null}
      </div>

      {topics.length > 0 ? (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {topics.map((topic) => (
            <span
              key={topic}
              className="inline-flex items-center gap-1 rounded-[4px] border border-line-soft bg-surface px-2 py-0.5 font-mono text-[10px] text-muted"
            >
              <Hash className="h-2.5 w-2.5 text-muted" aria-hidden="true" />
              {topic}
            </span>
          ))}
        </div>
      ) : null}

      {owners.length > 0 ? (
        <div className="mt-4">
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted">
            {t('governance.repo.owningGroups')}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {owners.map((owner) => (
              <span
                key={owner}
                className="inline-flex items-center gap-1.5 rounded-full border border-line-soft bg-violet-soft px-2.5 py-0.5 text-[11px] text-violet-ink"
              >
                <Network className="h-3 w-3" aria-hidden="true" />
                {groupLabel(owner)}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {settings.length > 0 ? (
        <div className="mt-4">
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted">
            {t('governance.repo.settings')}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {settings.map(([key, value]) => (
              <span
                key={key}
                className={`inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-0.5 text-[11px] ${
                  value
                    ? 'border-line-soft bg-signal-soft text-signal-ink'
                    : 'border-line-soft bg-surface text-muted'
                }`}
              >
                {value ? (
                  <Check className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <X className="h-3 w-3" aria-hidden="true" />
                )}
                {SETTING_KEYS[key] ? t(SETTING_KEYS[key]) : key.replace(/_/g, ' ')}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {permissions.length > 0 ? (
        <div className="mt-4">
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted">
            {t('governance.repo.teamPermissions')}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {permissions.map(([team, permission]) => (
              <span
                key={team}
                className="inline-flex items-center gap-1.5 rounded-full border border-line-soft bg-surface px-2 py-0.5 text-[11px] text-ink"
              >
                <span className="font-mono text-[10px] text-muted">{team}</span>
                <span
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                    ACCESS_STYLES[permission] ?? 'border-line-soft bg-surface-2 text-muted'
                  }`}
                >
                  {permission}
                </span>
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {labels.length > 0 ? (
        <div className="mt-4">
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted">
            {t('governance.repo.labels')}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {labels.map((label) => (
              <LabelChip
                key={label.name}
                name={label.name}
                color={label.color}
                title={label.description}
              />
            ))}
          </div>
        </div>
      ) : null}
    </article>
  );
}

interface AggregatedMember {
  id: string;
  key: string;
  name?: string | null;
  github_login?: string | null;
  bio?: string | null;
  roles: Array<{ org: string; role: string }>;
  identities: Record<string, unknown>;
}

function buildAggregatedView(snapshots: OrgSnapshot[]) {
  const membersByLogin = new Map<string, OrgMember>();
  const memberMap = new Map<string, AggregatedMember>();
  const groups: Array<{ org: string; group: OrgGroup }> = [];
  const repos: Array<{ org: string; repo: OrgRepo; groupMap: Map<string, OrgGroup> }> = [];
  const sources: Array<{ org: string; source: OrgSource; groupMap: Map<string, OrgGroup> }> = [];
  const labelMap = new Map<string, OrgRepoLabel>();

  for (const snapshot of snapshots) {
    const groupMap = new Map((snapshot.groups ?? []).map((group) => [group.key, group]));
    for (const member of snapshot.members ?? []) {
      if (member.github_login && !membersByLogin.has(member.github_login.toLowerCase())) {
        membersByLogin.set(member.github_login.toLowerCase(), member);
      }
      const id = (member.github_login || member.key).toLowerCase();
      const existing = memberMap.get(id);
      if (existing) {
        if (!existing.name && member.name) existing.name = member.name;
        if (!existing.bio && member.bio) existing.bio = member.bio;
        if (member.org_role) {
          existing.roles.push({ org: snapshot.github_org, role: member.org_role });
        }
        Object.assign(existing.identities, member.identities ?? {});
      } else {
        memberMap.set(id, {
          id,
          key: member.key,
          name: member.name,
          github_login: member.github_login,
          bio: member.bio,
          roles: member.org_role ? [{ org: snapshot.github_org, role: member.org_role }] : [],
          identities: { ...(member.identities ?? {}) },
        });
      }
    }
    for (const group of snapshot.groups ?? []) {
      groups.push({ org: snapshot.github_org, group });
    }
    for (const repo of snapshot.repos ?? []) {
      repos.push({ org: snapshot.github_org, repo, groupMap });
    }
    for (const source of snapshot.sources ?? []) {
      sources.push({ org: snapshot.github_org, source, groupMap });
    }
    for (const label of snapshot.labels ?? []) {
      const key = label.name.toLowerCase();
      if (!labelMap.has(key)) labelMap.set(key, label);
    }
  }

  return {
    membersByLogin,
    members: Array.from(memberMap.values()),
    groups,
    repos,
    sources,
    labels: Array.from(labelMap.values()),
  };
}

export function GovernancePage() {
  const { meta, orgs, selectedOrg, setSelectedOrg, metaLoading } = useOrg();
  const { t, locale } = useLocale();
  const syncedOrgs = orgs.filter((org) => org.commit_sha !== null);
  const targetOrgs = selectedOrg
    ? [selectedOrg]
    : syncedOrgs.length > 0
      ? syncedOrgs.map((org) => org.github_org)
      : orgs.length > 0
        ? [orgs[0].github_org]
        : [];

  const orgQueries = useQueries({
    queries: targetOrgs.map((org) => ({
      queryKey: queryKeys.org(org),
      queryFn: () => getOrg(org),
      enabled: Boolean(org),
      staleTime: 60_000,
    })),
  });

  const isLoading = orgQueries.length > 0 && orgQueries.every((query) => query.isLoading);
  const firstError = orgQueries.find((query) => query.error)?.error ?? null;
  const snapshots = orgQueries
    .map((query) => query.data)
    .filter((item): item is OrgSnapshot => Boolean(item));
  const isAggregated = selectedOrg === null && snapshots.length > 1;
  const singleSnapshot = !isAggregated ? (snapshots[0] ?? null) : null;
  const aggregated = snapshots.length > 0 ? buildAggregatedView(snapshots) : null;
  const orgWebsiteUrl = safeExternalUrl(singleSnapshot?.organization.website);
  const commitUrl = singleSnapshot
    ? safeExternalUrl(
        `https://github.com/${singleSnapshot.github_org}/.osdi/commit/${singleSnapshot.commit_sha}`,
      )
    : null;
  const singleOrgLabel = selectedOrg ?? targetOrgs[0] ?? null;

  const formatGroupLabel = (groupMap: Map<string, OrgGroup>, key: string) => {
    const group = groupMap.get(key);
    return group ? `${group.key} · ${group.kind ?? 'group'}` : key;
  };

  return (
    <div className="osdi-enter">
      <PageHeader
        eyebrow={t('governance.eyebrow')}
        icon={<ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />}
        title={t('governance.title')}
        description={t('governance.description')}
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {orgs.length > 1 ? (
              <button
                type="button"
                onClick={() => setSelectedOrg(null)}
                className={`inline-flex items-center gap-2 rounded-[4px] border-2 px-3 py-1.5 text-xs font-semibold transition ${
                  selectedOrg === null
                    ? 'border-line bg-violet-soft text-violet-ink shadow-brutal-sm'
                    : 'border-line bg-surface text-muted shadow-brutal-sm hover:-translate-y-0.5 hover:bg-surface-2 hover:text-ink'
                }`}
              >
                <span>{t('governance.allOrgs')}</span>
                <span className="rounded border border-line-soft bg-surface px-1 font-mono text-[10px] text-muted">
                  {orgs.length}
                </span>
              </button>
            ) : null}
            {orgs.map((org) => {
              const active =
                selectedOrg === org.github_org ||
                (orgs.length === 1 && singleSnapshot?.github_org === org.github_org);
              return (
                <button
                  key={org.github_org}
                  type="button"
                  onClick={() => setSelectedOrg(org.github_org)}
                  className={`inline-flex items-center gap-2 rounded-[4px] border-2 px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? 'border-line bg-violet-soft text-violet-ink shadow-brutal-sm'
                      : 'border-line bg-surface text-muted shadow-brutal-sm hover:-translate-y-0.5 hover:bg-surface-2 hover:text-ink'
                  }`}
                >
                  <span className="font-mono">{org.github_org}</span>
                  <span className="rounded border border-line-soft bg-surface px-1 font-mono text-[10px] text-muted">
                    {shortSha(org.commit_sha, 6)}
                  </span>
                </button>
              );
            })}
          </div>
        }
      />

      {targetOrgs.length === 0 && !metaLoading ? (
        <Panel>
          <EmptyState
            title={t('governance.noOrgsTitle')}
            description={t('governance.noOrgsDesc')}
            icon={<Building2 className="h-5 w-5" aria-hidden="true" />}
          />
        </Panel>
      ) : null}

      {targetOrgs.length > 0 && isLoading ? (
        <LoadingState
          label={
            selectedOrg
              ? t('governance.loading', { org: selectedOrg })
              : t('governance.allOrgsLoading')
          }
        />
      ) : null}

      {targetOrgs.length > 0 && !isLoading && snapshots.length === 0 && firstError ? (
        <div className="space-y-3">
          <ErrorState
            error={firstError}
            title={t('governance.errorTitle', { org: singleOrgLabel ?? '' })}
            onRetry={() => {
              for (const query of orgQueries) void query.refetch();
            }}
          />
          <p className="px-1 text-xs text-muted">
            {t('governance.errorHintBefore')}
            <span className="font-mono text-ink">&lt;org&gt;/.osdi</span>
            {t('governance.errorHintMid')}
            <span className="font-mono text-ink">main</span>
            {t('governance.errorHintAfter')}
          </p>
        </div>
      ) : null}

      {aggregated ? (
        <div className="space-y-5">
          {isAggregated ? (
            <Panel className="overflow-hidden">
              <div className="h-1.5 w-full bg-gradient-to-r from-violet via-coral to-signal" />
              <div className="p-5 sm:p-6">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-xl font-bold tracking-tight text-ink sm:text-2xl">
                        {meta?.site_name || t('governance.allOrgs')}
                      </h2>
                      <span className="rounded-full border border-line-soft bg-surface-2 px-2.5 py-0.5 font-mono text-[11px] text-muted">
                        {snapshots.length === 1
                          ? t('governance.orgCountOne', { count: snapshots.length })
                          : t('governance.orgCountMany', { count: snapshots.length })}
                      </span>
                    </div>
                    <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted">
                      {t('governance.allOrgsSubtitle', { count: snapshots.length })}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2 lg:justify-end">
                    {snapshots.map((item) => {
                      const itemCommitUrl = safeExternalUrl(
                        `https://github.com/${item.github_org}/.osdi/commit/${item.commit_sha}`,
                      );
                      return (
                        <div
                          key={item.github_org}
                          className="inline-flex items-center gap-1.5 rounded-[4px] border border-line-soft bg-surface-2 px-2.5 py-1.5 text-xs"
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedOrg(item.github_org)}
                            className="font-semibold text-ink transition hover:text-violet-ink"
                          >
                            {item.organization.display_name || item.github_org}
                          </button>
                          <span className="text-line-soft">·</span>
                          {itemCommitUrl ? (
                            <a
                              href={itemCommitUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 font-mono text-[11px] text-signal-ink transition hover:underline"
                            >
                              {item.github_org}/.osdi @ {shortSha(item.commit_sha)}
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          ) : (
                            <span className="font-mono text-[11px] text-signal-ink">
                              {item.github_org}/.osdi @ {shortSha(item.commit_sha)}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                  <InlineStat
                    label={t('governance.stat.members')}
                    value={formatNumber(aggregated.members.length)}
                  />
                  <InlineStat
                    label={t('governance.stat.groups')}
                    value={formatNumber(aggregated.groups.length)}
                  />
                  <InlineStat
                    label={t('governance.stat.repos')}
                    value={formatNumber(aggregated.repos.length)}
                  />
                  <InlineStat
                    label={t('governance.stat.sources')}
                    value={formatNumber(aggregated.sources.length)}
                  />
                  <InlineStat
                    label={t('governance.stat.labels')}
                    value={formatNumber(aggregated.labels.length)}
                  />
                </div>
              </div>
            </Panel>
          ) : singleSnapshot ? (
            <Panel className="overflow-hidden">
              <div className="h-1.5 w-full bg-gradient-to-r from-violet via-coral to-signal" />
              <div className="p-5 sm:p-6">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-xl font-bold tracking-tight text-ink sm:text-2xl">
                        {singleSnapshot.organization.display_name || singleSnapshot.github_org}
                      </h2>
                      <span className="rounded-full border border-line-soft bg-surface-2 px-2.5 py-0.5 font-mono text-[11px] text-muted">
                        {singleSnapshot.github_org}
                      </span>
                    </div>
                    {singleSnapshot.organization.description ? (
                      <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted">
                        {singleSnapshot.organization.description}
                      </p>
                    ) : null}
                    <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
                      {orgWebsiteUrl ? (
                        <a
                          href={orgWebsiteUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 text-violet-ink transition hover:text-coral-ink"
                        >
                          <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                          {orgWebsiteUrl.replace(/^https?:\/\//, '')}
                        </a>
                      ) : null}
                      {singleSnapshot.organization.discussion_repo ? (
                        <span className="inline-flex items-center gap-1.5">
                          <TagIcon className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                          {t('governance.discussions')}{' '}
                          <span className="font-mono text-ink">
                            {singleSnapshot.organization.discussion_repo}
                          </span>
                        </span>
                      ) : null}
                      <span className="text-line-soft">·</span>
                      <span title={formatDateTime(singleSnapshot.pushed_at, locale)}>
                        {t('governance.pushed', {
                          time: formatRelativeTime(singleSnapshot.pushed_at, locale),
                        })}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-col items-start gap-2 lg:items-end">
                    {commitUrl ? (
                      <a
                        href={commitUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-2 rounded-[4px] border border-line-soft bg-signal-soft px-3 py-1.5 font-mono text-[11px] text-signal-ink transition hover:border-signal"
                      >
                        <GitHubMark className="h-3.5 w-3.5" />
                        {singleSnapshot.github_org}/.osdi @ {shortSha(singleSnapshot.commit_sha)}
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="inline-flex items-center gap-2 rounded-[4px] border border-line-soft bg-signal-soft px-3 py-1.5 font-mono text-[11px] text-signal-ink">
                        <GitHubMark className="h-3.5 w-3.5" />
                        {singleSnapshot.github_org}/.osdi @ {shortSha(singleSnapshot.commit_sha)}
                      </span>
                    )}
                    <div className="flex flex-wrap gap-1.5 lg:justify-end">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                          singleSnapshot.organization.manage_org_members
                            ? 'border-line-soft bg-amber-soft text-amber'
                            : 'border-line-soft bg-surface-2 text-muted'
                        }`}
                        title={t('governance.manageMembersTitle')}
                      >
                        manage_org_members:{' '}
                        {String(Boolean(singleSnapshot.organization.manage_org_members))}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                          singleSnapshot.organization.prune_unmanaged_labels
                            ? 'border-line-soft bg-amber-soft text-amber'
                            : 'border-line-soft bg-surface-2 text-muted'
                        }`}
                        title={t('governance.pruneLabelsTitle')}
                      >
                        prune_unmanaged_labels:{' '}
                        {String(Boolean(singleSnapshot.organization.prune_unmanaged_labels))}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                  <InlineStat
                    label={t('governance.stat.members')}
                    value={formatNumber(singleSnapshot.members.length)}
                  />
                  <InlineStat
                    label={t('governance.stat.groups')}
                    value={formatNumber(singleSnapshot.groups.length)}
                  />
                  <InlineStat
                    label={t('governance.stat.repos')}
                    value={formatNumber(singleSnapshot.repos.length)}
                  />
                  <InlineStat
                    label={t('governance.stat.sources')}
                    value={formatNumber(singleSnapshot.sources.length)}
                  />
                  <InlineStat
                    label={t('governance.stat.labels')}
                    value={formatNumber(singleSnapshot.labels?.length ?? 0)}
                  />
                </div>
              </div>
            </Panel>
          ) : null}

          <Panel>
            <PanelHeader
              title={t('governance.groupsTitle')}
              subtitle={t('governance.groupsSubtitle')}
              icon={<Network className="h-4 w-4" aria-hidden="true" />}
              actions={
                <span className="rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-muted">
                  {aggregated.groups.length}
                </span>
              }
            />
            {aggregated.groups.length === 0 ? (
              <EmptyState
                title={t('governance.groupsEmptyTitle')}
                description={t('governance.groupsEmptyDesc')}
                icon={<Network className="h-5 w-5" aria-hidden="true" />}
              />
            ) : (
              <div className="grid gap-4 p-4 sm:p-5 lg:grid-cols-2">
                {aggregated.groups.map(({ org, group }) => (
                  <GroupCard
                    key={`${org}:${group.key}`}
                    group={group}
                    membersByLogin={aggregated.membersByLogin}
                    orgBadge={isAggregated ? org : undefined}
                  />
                ))}
              </div>
            )}
          </Panel>

          <Panel>
            <PanelHeader
              title={t('governance.membersTitle')}
              subtitle={t('governance.membersSubtitle')}
              icon={<Users className="h-4 w-4" aria-hidden="true" />}
              actions={
                <span className="rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-muted">
                  {aggregated.members.length}
                </span>
              }
            />
            {aggregated.members.length === 0 ? (
              <EmptyState
                title={t('governance.membersEmptyTitle')}
                description={t('governance.membersEmptyDesc')}
                icon={<Users className="h-5 w-5" aria-hidden="true" />}
              />
            ) : (
              <div className="grid gap-3 p-4 sm:grid-cols-2 sm:p-5 xl:grid-cols-3">
                {aggregated.members.map((member) => {
                  const login = member.github_login || member.key;
                  const identities = Object.entries(member.identities ?? {});
                  return (
                    <div
                      key={member.id}
                      className="flex items-start gap-3 rounded-[4px] border border-line-soft bg-surface-2 p-3.5"
                    >
                      <ContributorAvatar login={login} size="md" />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {member.github_login ? (
                            <Link
                              to={`/c/${encodeURIComponent(member.github_login)}`}
                              className="truncate text-sm font-semibold text-ink transition hover:text-violet-ink"
                            >
                              {member.name || member.github_login}
                            </Link>
                          ) : (
                            <span className="truncate text-sm font-semibold text-ink">
                              {member.name || member.key}
                            </span>
                          )}
                          {member.roles.map(({ org, role }) => (
                            <RoleBadge
                              key={`${org}:${role}`}
                              role={role}
                              org={isAggregated ? org : undefined}
                            />
                          ))}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted">
                          {member.github_login ? (
                            <span className="font-mono">@{member.github_login}</span>
                          ) : null}
                          {member.key ? <span className="font-mono">key:{member.key}</span> : null}
                        </div>
                        {member.bio ? (
                          <p className="mt-1.5 text-xs leading-relaxed text-muted">{member.bio}</p>
                        ) : null}
                        {identities.length > 0 ? (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {identities.map(([provider, handle]) => (
                              <span
                                key={provider}
                                className="rounded border border-line-soft bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted"
                              >
                                {provider}:{String(handle)}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Panel>

          <Panel>
            <PanelHeader
              title={t('governance.reposTitle')}
              subtitle={t('governance.reposSubtitle')}
              icon={<Boxes className="h-4 w-4" aria-hidden="true" />}
              actions={
                <span className="rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-muted">
                  {aggregated.repos.length}
                </span>
              }
            />
            {aggregated.repos.length === 0 ? (
              <EmptyState
                title={t('governance.reposEmptyTitle')}
                description={t('governance.reposEmptyDesc')}
                icon={<Boxes className="h-5 w-5" aria-hidden="true" />}
              />
            ) : (
              <div className="grid gap-4 p-4 sm:p-5 xl:grid-cols-2">
                {aggregated.repos.map(({ org, repo, groupMap }) => (
                  <RepoCard
                    key={`${org}:${repo.full_name || repo.name}`}
                    repo={repo}
                    groupLabel={(key) => formatGroupLabel(groupMap, key)}
                  />
                ))}
              </div>
            )}
          </Panel>

          <div className="grid items-start gap-5 lg:grid-cols-2">
            <Panel>
              <PanelHeader
                title={t('governance.sourcesTitle')}
                subtitle={t('governance.sourcesSubtitle')}
                icon={<Radio className="h-4 w-4" aria-hidden="true" />}
                actions={
                  <span className="rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-muted">
                    {aggregated.sources.length}
                  </span>
                }
              />
              {aggregated.sources.length === 0 ? (
                <EmptyState
                  title={t('governance.sourcesEmptyTitle')}
                  description={t('governance.sourcesEmptyDesc')}
                  icon={<Radio className="h-5 w-5" aria-hidden="true" />}
                />
              ) : (
                <div className="space-y-3 p-4 sm:p-5">
                  {aggregated.sources.map(({ org, source, groupMap }) => {
                    const group = source.group_key ? groupMap.get(source.group_key) : undefined;
                    const isSlack = source.provider.toLowerCase() === 'slack';
                    return (
                      <div
                        key={`${org}:${source.provider}:${source.space_id}:${source.channel_id}`}
                        className="rounded-[4px] border border-line-soft bg-surface-2 p-4"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex h-7 w-7 items-center justify-center rounded-[4px] border ${
                              isSlack
                                ? 'border-line-soft bg-signal-soft'
                                : 'border-line-soft bg-violet-soft text-violet'
                            }`}
                          >
                            {isSlack ? (
                              <SlackMark className="h-3.5 w-3.5" />
                            ) : (
                              <MessageCircle className="h-4 w-4" />
                            )}
                          </span>
                          <span className="text-sm font-semibold text-ink">{source.name}</span>
                          {isAggregated ? (
                            <span className="rounded-full border border-line-soft bg-surface px-2 py-0.5 font-mono text-[10px] text-muted">
                              {org}
                            </span>
                          ) : null}
                          <span className="rounded-[4px] border border-line-soft bg-surface px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted">
                            {source.provider}
                          </span>
                          <span className="rounded-[4px] border border-line-soft bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted">
                            {source.kind}
                          </span>
                        </div>
                        <dl className="mt-3 grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-2">
                          <div>
                            <dt className="text-muted">space_id</dt>
                            <dd className="mt-0.5 break-all font-mono text-ink">
                              {source.space_id}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted">channel_id</dt>
                            <dd className="mt-0.5 break-all font-mono text-ink">
                              {source.channel_id}
                            </dd>
                          </div>
                        </dl>
                        {source.group_key ? (
                          <div className="mt-3 flex items-center gap-2 text-[11px] text-muted">
                            <Layers className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                            {t('governance.sourcesAttributed')}
                            <span className="font-mono text-violet-ink">{source.group_key}</span>
                            {group?.kind ? (
                              <span className="text-muted">({group.kind})</span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </Panel>

            <Panel>
              <PanelHeader
                title={t('governance.labelsTitle')}
                subtitle={t('governance.labelsSubtitle')}
                icon={<TagIcon className="h-4 w-4" aria-hidden="true" />}
                actions={
                  <span className="rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-muted">
                    {aggregated.labels.length}
                  </span>
                }
              />
              {aggregated.labels.length === 0 ? (
                <EmptyState
                  title={t('governance.labelsEmptyTitle')}
                  description={t('governance.labelsEmptyDesc')}
                  icon={<TagIcon className="h-5 w-5" aria-hidden="true" />}
                />
              ) : (
                <div className="flex flex-wrap gap-2 p-4 sm:p-5">
                  {aggregated.labels.map((label) => (
                    <LabelChip
                      key={label.name}
                      name={label.name}
                      color={label.color}
                      title={label.description}
                      className="px-2.5 py-1 text-xs"
                    />
                  ))}
                </div>
              )}
            </Panel>
          </div>
        </div>
      ) : null}
    </div>
  );
}
