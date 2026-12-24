package backfill

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
)

type discordHTTPError struct {
	Status int
	Body   string
}

func (e *discordHTTPError) Error() string {
	return fmt.Sprintf("Discord API failed (%d): %s", e.Status, strings.TrimSpace(e.Body))
}

type discordAuthor struct {
	ID         string `json:"id"`
	Username   string `json:"username"`
	GlobalName string `json:"global_name"`
	Bot        bool   `json:"bot"`
}

type discordThread struct {
	ID             string   `json:"id"`
	ParentID       string   `json:"parent_id"`
	Name           string   `json:"name"`
	LastMessageID  string   `json:"last_message_id"`
	MessageCount   int      `json:"message_count"`
	AppliedTags    []string `json:"applied_tags"`
	ThreadMetadata struct {
		CreateTimestamp  string `json:"create_timestamp"`
		ArchiveTimestamp string `json:"archive_timestamp"`
	} `json:"thread_metadata"`
}

type discordThreadList struct {
	Threads []discordThread `json:"threads"`
	HasMore bool            `json:"has_more"`
}

type discordMessage struct {
	ID              string        `json:"id"`
	ChannelID       string        `json:"channel_id"`
	Author          discordAuthor `json:"author"`
	Content         string        `json:"content"`
	Timestamp       string        `json:"timestamp"`
	EditedTimestamp *string       `json:"edited_timestamp"`
}

func (m discordMessage) createdAt() int64 { return parseDiscordTime(m.Timestamp) }
func (m discordMessage) updatedAt() int64 {
	if m.EditedTimestamp != nil && strings.TrimSpace(*m.EditedTimestamp) != "" {
		if v := parseDiscordTime(*m.EditedTimestamp); v > 0 {
			return v
		}
	}
	return m.createdAt()
}

func parseDiscordTime(s string) int64 {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05.000Z"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UnixMilli()
		}
	}
	return 0
}

func (r *Runner) discordGET(ctx context.Context, path string, out any) error {
	const maxAttempts = 5
	for attempt := 0; ; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, r.discordAPI+path, nil)
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bot "+r.discordToken)
		req.Header.Set("Accept", "application/json")
		req.Header.Set("User-Agent", "osdi-cli-backfill")
		resp, err := r.discordHTTP.Do(req)
		if err != nil {
			return err
		}
		data, readErr := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
		_ = resp.Body.Close()
		if readErr != nil {
			return readErr
		}
		if resp.StatusCode == http.StatusTooManyRequests && attempt < maxAttempts-1 {
			delay := time.Duration(1<<attempt) * time.Second
			if ra := strings.TrimSpace(resp.Header.Get("Retry-After")); ra != "" {
				if secs, err := strconv.ParseFloat(ra, 64); err == nil && secs >= 0 {
					delay = time.Duration(secs * float64(time.Second))
				}
			} else {
				var body struct {
					RetryAfter float64 `json:"retry_after"`
				}
				if json.Unmarshal(data, &body) == nil && body.RetryAfter >= 0 {
					delay = time.Duration(body.RetryAfter * float64(time.Second))
				}
			}
			if delay > 60*time.Second {
				delay = 60 * time.Second
			}
			if delay > 0 {
				timer := time.NewTimer(delay)
				select {
				case <-ctx.Done():
					timer.Stop()
					return ctx.Err()
				case <-timer.C:
				}
			}
			continue
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return &discordHTTPError{Status: resp.StatusCode, Body: string(data)}
		}
		if out != nil && len(data) > 0 {
			if err := json.Unmarshal(data, out); err != nil {
				return fmt.Errorf("decode Discord response for %s: %w", path, err)
			}
		}
		return nil
	}
}

type discordSource struct {
	source osdiconfig.Source
	key    string
}

func discordSourceList(sources []osdiconfig.Source) []discordSource {
	seen := map[string]bool{}
	var out []discordSource
	for _, s := range sources {
		if strings.ToLower(s.Provider) != "discord" {
			continue
		}
		key := "discord:" + s.SpaceID + ":" + s.ChannelID
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, discordSource{source: s, key: key})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].key < out[j].key })
	return out
}

func (r *Runner) fetchDiscordThreads(ctx context.Context, src discordSource, archived bool) ([]discordThread, error) {
	var threads []discordThread
	if !archived {
		var list discordThreadList
		if err := r.discordGET(ctx, "/guilds/"+url.PathEscape(src.source.SpaceID)+"/threads/active", &list); err != nil {
			return nil, err
		}
		threads = append(threads, list.Threads...)
	} else {
		before := ""
		seenBefore := map[string]bool{}
		for page := 0; page < 1000; page++ {
			path := "/channels/" + url.PathEscape(src.source.ChannelID) + "/threads/archived/public?limit=100"
			if before != "" {
				path += "&before=" + url.QueryEscape(before)
			}
			var list discordThreadList
			err := r.discordGET(ctx, path, &list)
			if err != nil {
				if page == 0 {
					if derr, ok := err.(*discordHTTPError); ok && (derr.Status == http.StatusNotFound || derr.Status == http.StatusForbidden) {
						return nil, nil
					}
				}
				return nil, err
			}
			threads = append(threads, list.Threads...)
			if !list.HasMore || len(list.Threads) == 0 {
				break
			}
			last := list.Threads[len(list.Threads)-1]
			nextBefore := last.ThreadMetadata.ArchiveTimestamp
			if nextBefore == "" || seenBefore[nextBefore] {
				break
			}
			seenBefore[nextBefore] = true
			before = nextBefore
		}
	}
	// Filter to the configured channel (tolerate mocks that omit parent_id).
	var filtered []discordThread
	seen := map[string]bool{}
	for _, t := range threads {
		if t.ParentID != "" && t.ParentID != src.source.ChannelID {
			continue
		}
		if seen[t.ID] {
			continue
		}
		seen[t.ID] = true
		filtered = append(filtered, t)
	}
	return filtered, nil
}

func (r *Runner) fetchDiscordStarter(ctx context.Context, threadID string) (*discordMessage, error) {
	var msg discordMessage
	path := "/channels/" + url.PathEscape(threadID) + "/messages/" + url.PathEscape(threadID)
	if err := r.discordGET(ctx, path, &msg); err != nil {
		if derr, ok := err.(*discordHTTPError); ok && (derr.Status == http.StatusNotFound || derr.Status == http.StatusForbidden) {
			return nil, nil
		}
		return nil, err
	}
	if msg.ID == "" {
		return nil, nil
	}
	return &msg, nil
}

func (r *Runner) fetchDiscordMessages(ctx context.Context, threadID string, sinceMs int64) ([]discordMessage, error) {
	var all []discordMessage
	before := ""
	seenBefore := map[string]bool{}
	for page := 0; page < 1000; page++ {
		path := "/channels/" + url.PathEscape(threadID) + "/messages?limit=100"
		if before != "" {
			path += "&before=" + url.QueryEscape(before)
		}
		var msgs []discordMessage
		if err := r.discordGET(ctx, path, &msgs); err != nil {
			return nil, err
		}
		if len(msgs) == 0 {
			break
		}
		all = append(all, msgs...)
		oldest := msgs[len(msgs)-1]
		if sinceMs > 0 && oldest.createdAt() > 0 && oldest.createdAt() < sinceMs {
			break
		}
		if len(msgs) < 100 {
			break
		}
		next := oldest.ID
		if next == "" || seenBefore[next] {
			break
		}
		seenBefore[next] = true
		before = next
	}
	// Discord returns newest first; normalize to chronological order.
	sort.SliceStable(all, func(i, j int) bool {
		if all[i].CreatedAtLess(all[j]) {
			return true
		}
		if all[j].CreatedAtLess(all[i]) {
			return false
		}
		return all[i].ID < all[j].ID
	})
	return all, nil
}

func (m discordMessage) CreatedAtLess(o discordMessage) bool {
	a, b := m.createdAt(), o.createdAt()
	if a != b {
		return a < b
	}
	ai, _ := strconv.ParseUint(m.ID, 10, 64)
	bi, _ := strconv.ParseUint(o.ID, 10, 64)
	return ai < bi
}

func (r *Runner) convertDiscordThread(src discordSource, th discordThread, messages []discordMessage, sinceMs int64, archived bool) (ThreadRecord, []CommentRecord, bool) {
	var starter *discordMessage
	for i := range messages {
		if messages[i].ID == th.ID {
			starter = &messages[i]
			break
		}
	}
	if starter != nil && (starter.Author.Bot || isBotLogin(starter.Author.Username)) {
		return ThreadRecord{}, nil, false
	}
	filtered := make([]discordMessage, 0, len(messages))
	for _, m := range messages {
		if starter != nil && m.ID == starter.ID {
			continue
		}
		if sinceMs > 0 && m.createdAt() > 0 && m.createdAt() < sinceMs {
			continue
		}
		filtered = append(filtered, m)
	}
	starterInWindow := starter != nil && (sinceMs == 0 || starter.createdAt() == 0 || starter.createdAt() >= sinceMs || len(filtered) > 0)
	if starter == nil && len(filtered) == 0 {
		return ThreadRecord{}, nil, false
	}
	if sinceMs > 0 && starter != nil && !starterInWindow {
		return ThreadRecord{}, nil, false
	}

	uri := "discord:" + th.ID
	title := th.Name
	if strings.TrimSpace(title) == "" {
		title = "Discord thread " + th.ID
	}
	body := ""
	authorHandle := ""
	authorID := ""
	isBot := false
	if starter != nil {
		body = starter.Content
		authorHandle = starter.Author.Username
		authorID = starter.Author.ID
		isBot = starter.Author.Bot
	}
	createdAt := parseDiscordTime(th.ThreadMetadata.CreateTimestamp)
	if createdAt == 0 && starter != nil {
		createdAt = starter.createdAt()
	}
	updatedAt := createdAt
	if starter != nil && starter.updatedAt() > updatedAt {
		updatedAt = starter.updatedAt()
	}
	if len(filtered) > 0 {
		last := filtered[len(filtered)-1]
		if last.updatedAt() > updatedAt {
			updatedAt = last.updatedAt()
		}
	}
	state := "open"
	if archived {
		state = "archived"
	}
	urlStr := fmt.Sprintf("https://discord.com/channels/%s/%s", src.source.SpaceID, th.ID)
	meta := map[string]any{
		"space_id":        src.source.SpaceID,
		"channel_id":      src.source.ChannelID,
		"last_message_id": th.LastMessageID,
		"group_key":       src.source.GroupKey,
	}
	if authorID != "" {
		meta["author_id"] = authorID
	}
	comments := make([]CommentRecord, 0, len(filtered))
	for _, m := range filtered {
		if m.Author.Bot || isBotLogin(m.Author.Username) {
			continue
		}
		cBody := m.Content
		cHash := ContentHash(cBody, m.Author.Username, m.Timestamp)
		comments = append(comments, CommentRecord{
			ID:           "discord-msg:" + m.ID,
			ThreadURI:    uri,
			Kind:         "discord_reply",
			AuthorHandle: m.Author.Username,
			IsBot:        m.Author.Bot,
			Body:         cBody,
			URL:          fmt.Sprintf("https://discord.com/channels/%s/%s/%s", src.source.SpaceID, th.ID, m.ID),
			ContentHash:  cHash,
			CreatedAt:    m.createdAt(),
			UpdatedAt:    m.updatedAt(),
		})
	}
	thread := ThreadRecord{
		URI:          uri,
		Kind:         "discord_post",
		GitHubOrg:    strings.ToLower(r.cfg.Org),
		ChannelID:    src.source.ChannelID,
		ExternalID:   th.ID,
		Title:        title,
		Body:         body,
		State:        state,
		AuthorHandle: authorHandle,
		IsBot:        isBot,
		Labels:       []string{},
		CommentCount: len(comments),
		URL:          urlStr,
		Meta:         meta,
		ContentHash:  ContentHash(title, body, authorHandle, strconv.FormatInt(updatedAt, 10)),
		CreatedAt:    createdAt,
		UpdatedAt:    updatedAt,
	}
	return thread, comments, true
}
