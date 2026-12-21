import { parseJson } from './util';

export interface ThreadRow {
  uri: string;
  kind: string;
  github_org: string;
  repo_full_name: string | null;
  channel_id: string | null;
  external_id: string;
  number: number | null;
  title: string;
  body: string;
  state: string;
  author_handle: string;
  author_github_login: string | null;
  is_bot: number;
  labels_json: string;
  comment_count: number;
  url: string;
  meta_json: string | null;
  content_hash: string;
  created_at: number;
  updated_at: number;
  closed_at: number | null;
}

export interface CommentRow {
  id: string;
  thread_uri: string;
  kind: string;
  author_handle: string;
  author_github_login: string | null;
  is_bot: number;
  body: string;
  review_state: string | null;
  is_answer: number;
  url: string | null;
  content_hash: string;
  created_at: number;
  updated_at: number;
}

export function serializeThread(row: ThreadRow) {
  return {
    uri: row.uri,
    kind: row.kind,
    github_org: row.github_org,
    repo_full_name: row.repo_full_name,
    channel_id: row.channel_id,
    external_id: row.external_id,
    number: row.number,
    title: row.title,
    body: row.body,
    state: row.state,
    author_handle: row.author_handle,
    author_github_login: row.author_github_login,
    is_bot: row.is_bot === 1,
    labels: parseJson<string[]>(row.labels_json, []),
    comment_count: Number(row.comment_count ?? 0),
    url: row.url,
    meta: parseJson<Record<string, unknown> | null>(row.meta_json, null),
    created_at: row.created_at,
    updated_at: row.updated_at,
    closed_at: row.closed_at,
  };
}

export function serializeComment(row: CommentRow) {
  return {
    id: row.id,
    thread_uri: row.thread_uri,
    kind: row.kind,
    author_handle: row.author_handle,
    author_github_login: row.author_github_login,
    is_bot: row.is_bot === 1,
    body: row.body,
    review_state: row.review_state,
    is_answer: row.is_answer === 1,
    url: row.url,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export interface EventRow {
  id: string;
  source: string;
  github_org: string;
  event_type: string;
  repo_full_name: string | null;
  actor: string | null;
  target_uri: string | null;
  summary: string;
  payload_json: string | null;
  occurred_at: number;
}

export function serializeEvent(row: EventRow) {
  return {
    id: row.id,
    source: row.source,
    github_org: row.github_org,
    event_type: row.event_type,
    repo_full_name: row.repo_full_name,
    actor: row.actor,
    target_uri: row.target_uri,
    summary: row.summary,
    payload: parseJson<unknown>(row.payload_json, null),
    occurred_at: row.occurred_at,
  };
}

export interface ReleaseRow {
  id: string;
  github_org: string;
  repo_full_name: string;
  tag_name: string;
  name: string | null;
  body: string | null;
  author_login: string | null;
  is_prerelease: number;
  url: string;
  published_at: number;
}

export function serializeRelease(row: ReleaseRow) {
  return {
    id: row.id,
    github_org: row.github_org,
    repo_full_name: row.repo_full_name,
    tag_name: row.tag_name,
    name: row.name,
    body: row.body,
    author_login: row.author_login,
    is_prerelease: row.is_prerelease === 1,
    url: row.url,
    published_at: row.published_at,
  };
}
