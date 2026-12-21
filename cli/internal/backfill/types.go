// Package backfill implements local historical backfill via GitHub GraphQL and
// Discord REST, with strict batch chunking, checkpointing and final recompute.
package backfill

import (
	"crypto/sha256"
	"encoding/hex"
)

const (
	MaxThreadsPerBatch  = 25
	MaxCommentsPerBatch = 100
	MaxRecomputeTargets = 20
)

// PrDetailsRecord is the PR-specific metadata accompanying a ThreadRecord.
type PrDetailsRecord struct {
	AuthorLogin  string `json:"author_login,omitempty"`
	IsDraft      bool   `json:"is_draft"`
	Merged       bool   `json:"merged"`
	MergedAt     *int64 `json:"merged_at,omitempty"`
	MergedBy     string `json:"merged_by,omitempty"`
	Additions    int    `json:"additions"`
	Deletions    int    `json:"deletions"`
	ChangedFiles int    `json:"changed_files"`
	HeadRef      string `json:"head_ref,omitempty"`
	BaseRef      string `json:"base_ref,omitempty"`
}

// ThreadRecord is the normalized thread payload accepted by the ingest API.
type ThreadRecord struct {
	URI               string           `json:"uri"`
	Kind              string           `json:"kind"`
	GitHubOrg         string           `json:"github_org"`
	RepoFullName      string           `json:"repo_full_name,omitempty"`
	ChannelID         string           `json:"channel_id,omitempty"`
	ExternalID        string           `json:"external_id"`
	Number            *int             `json:"number,omitempty"`
	Title             string           `json:"title"`
	Body              string           `json:"body"`
	State             string           `json:"state"`
	AuthorHandle      string           `json:"author_handle"`
	AuthorGitHubLogin string           `json:"author_github_login,omitempty"`
	IsBot             bool             `json:"is_bot"`
	Labels            []string         `json:"labels"`
	CommentCount      int              `json:"comment_count"`
	URL               string           `json:"url"`
	Meta              map[string]any   `json:"meta,omitempty"`
	ContentHash       string           `json:"content_hash"`
	CreatedAt         int64            `json:"created_at"`
	UpdatedAt         int64            `json:"updated_at"`
	ClosedAt          *int64           `json:"closed_at,omitempty"`
	PrDetails         *PrDetailsRecord `json:"pr_details,omitempty"`
}

// CommentRecord is one normalized comment/reply payload.
type CommentRecord struct {
	ID                string `json:"id"`
	ThreadURI         string `json:"thread_uri"`
	Kind              string `json:"kind"`
	AuthorHandle      string `json:"author_handle"`
	AuthorGitHubLogin string `json:"author_github_login,omitempty"`
	IsBot             bool   `json:"is_bot"`
	Body              string `json:"body"`
	ReviewState       string `json:"review_state,omitempty"`
	IsAnswer          bool   `json:"is_answer"`
	URL               string `json:"url,omitempty"`
	ContentHash       string `json:"content_hash"`
	CreatedAt         int64  `json:"created_at"`
	UpdatedAt         int64  `json:"updated_at"`
}

// RecomputeContributor identifies one contributor bucket to recompute.
type RecomputeContributor struct {
	GitHubLogin string `json:"github_login"`
	GitHubOrg   string `json:"github_org"`
}

// RecomputeDay identifies one activity rollup day bucket to recompute.
type RecomputeDay struct {
	Day          string `json:"day"`
	GitHubOrg    string `json:"github_org"`
	RepoFullName string `json:"repo_full_name,omitempty"`
}

// RecomputeTargets is the bounded targets payload for mode="recompute".
type RecomputeTargets struct {
	Threads      []string               `json:"threads,omitempty"`
	Contributors []RecomputeContributor `json:"contributors"`
	Days         []RecomputeDay         `json:"days"`
}

// BatchRequest is the body of POST /api/internal/ingest/batch.
// The server's BatchSchema expects mode "ingest" (normal batches) or
// "recompute" (final aggregation pass), plus a top-level lowercase org.
type BatchRequest struct {
	Org       string            `json:"org"`
	Mode      string            `json:"mode"` // "ingest" or "recompute"
	Recompute bool              `json:"recompute"`
	Threads   []ThreadRecord    `json:"threads,omitempty"`
	Comments  []CommentRecord   `json:"comments,omitempty"`
	Targets   *RecomputeTargets `json:"targets,omitempty"`
}

// ContentHash returns a deterministic truncated SHA-256 fingerprint.
func ContentHash(parts ...string) string {
	h := sha256.New()
	for i, p := range parts {
		if i > 0 {
			h.Write([]byte{0})
		}
		h.Write([]byte(p))
	}
	return hex.EncodeToString(h.Sum(nil))[:32]
}
