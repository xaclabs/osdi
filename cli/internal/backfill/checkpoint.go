package backfill

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// DiscordSourceState tracks progress for one Discord source.
type DiscordSourceState struct {
	Done             bool     `json:"done"`
	CompletedThreads []string `json:"completed_threads,omitempty"`
}

// Checkpoint is the slim local resumable JSON checkpoint file. It stores
// cursors, completed thread IDs and touched recompute targets; it never stores
// pending batch payloads.
type Checkpoint struct {
	Org            string                        `json:"org"`
	Since          string                        `json:"since"`
	Repo           string                        `json:"repo,omitempty"`
	IncludeDiscord bool                          `json:"discord"`
	Endpoint       string                        `json:"endpoint"`
	GitHubPhase    string                        `json:"github_phase,omitempty"`
	GitHubWindowed bool                          `json:"github_windowed,omitempty"`
	GitHubCursor   string                        `json:"github_cursor,omitempty"`
	GitHubWindows  []string                      `json:"github_windows,omitempty"`
	GitHubDone     bool                          `json:"github_done"`
	DiscordSources map[string]DiscordSourceState `json:"discord_sources,omitempty"`
	BatchesSent    int                           `json:"batches_sent"`
	TouchedThreads []string                      `json:"touched_threads,omitempty"`
	TouchedLogins  []string                      `json:"touched_logins,omitempty"`
	TouchedDays    []string                      `json:"touched_days,omitempty"` // "YYYY-MM-DD|repo_full_name" (or legacy "YYYY-MM-DD")
	RecomputeDone  bool                          `json:"recompute_done"`
	UpdatedAt      int64                         `json:"updated_at"`
}

// LoadCheckpoint reads a checkpoint JSON file.
func LoadCheckpoint(path string) (*Checkpoint, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var cp Checkpoint
	if err := json.Unmarshal(data, &cp); err != nil {
		return nil, fmt.Errorf("parse checkpoint %s: %w", path, err)
	}
	if cp.DiscordSources == nil {
		cp.DiscordSources = map[string]DiscordSourceState{}
	}
	return &cp, nil
}

// SaveCheckpoint atomically writes a checkpoint JSON file.
func SaveCheckpoint(path string, cp *Checkpoint) error {
	if path == "" {
		return fmt.Errorf("checkpoint path is empty")
	}
	cp.UpdatedAt = time.Now().UnixMilli()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(cp, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
