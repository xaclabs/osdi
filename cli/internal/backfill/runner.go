package backfill

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
	"github.com/xaclabs/osdi/cli/internal/github"
)

// Config configures a local backfill run.
type Config struct {
	Org                   string
	Since                 string // YYYY-MM-DD (optional)
	Repo                  string
	Discord               bool
	Endpoint              string
	Token                 string // admin token (or resolved OIDC JWT)
	CheckpointPath        string
	Resume                bool
	Dir                   string
	DiscordSources        []osdiconfig.Source
	GitHubToken           string
	GitHubGraphQLEndpoint string
	DiscordAPIURL         string
	DiscordToken          string
	HTTPClient            *http.Client
	MaxRateLimitWait      time.Duration
	SearchPaceDelay       time.Duration
	Sleep                 func(context.Context, time.Duration) error
}

// ProgressEvent reports coarse progress for human/UI consumers.
type ProgressEvent struct {
	Stage   string
	Message string
	Current int
	Total   int
}

// Runner executes a resumable backfill.
type Runner struct {
	cfg              Config
	githubToken      string
	adminToken       string
	discordToken     string
	githubGraphQLURL string
	discordAPI       string
	discordSources   []osdiconfig.Source
	githubHTTP       *http.Client
	discordHTTP      *http.Client
	endpointHTTP     *http.Client
	cp               *Checkpoint
	progress         func(ProgressEvent)
	maxRateLimitWait time.Duration
	searchPaceDelay  time.Duration
	sleepFn          func(context.Context, time.Duration) error
	sleep            func(context.Context, time.Duration) error
	searchPages      int
}

// NewRunner validates config and resolves tokens/endpoints.
func NewRunner(cfg Config) (*Runner, error) {
	cfg.Org = strings.ToLower(strings.TrimSpace(cfg.Org))
	if cfg.Org == "" {
		return nil, fmt.Errorf("--org is required")
	}
	cfg.Since = strings.TrimSpace(cfg.Since)
	if cfg.Since != "" {
		if _, err := parseSinceMs(cfg.Since); err != nil {
			return nil, fmt.Errorf("invalid --since %q: expected YYYY-MM-DD", cfg.Since)
		}
	}
	cfg.Repo = strings.TrimSpace(cfg.Repo)
	cfg.Endpoint = strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/")
	if cfg.Endpoint == "" {
		cfg.Endpoint = strings.TrimRight(strings.TrimSpace(os.Getenv("OSDI_ENDPOINT")), "/")
	}
	if cfg.Endpoint == "" {
		return nil, fmt.Errorf("OSDI endpoint is required: pass --endpoint or set OSDI_ENDPOINT")
	}
	if cfg.CheckpointPath == "" {
		safe := strings.NewReplacer("/", "-", "\\", "-", " ", "-").Replace(cfg.Org)
		cfg.CheckpointPath = ".osdi-backfill-" + safe + ".json"
	}

	ghToken := strings.TrimSpace(cfg.GitHubToken)
	if ghToken == "" {
		auth, err := github.ResolveAuthToken("")
		if err != nil {
			return nil, err
		}
		ghToken = auth.Token
	}
	adminToken := strings.TrimSpace(cfg.Token)
	if adminToken == "" {
		adminToken = strings.TrimSpace(os.Getenv("OSDI_ADMIN_TOKEN"))
	}
	if adminToken == "" {
		return nil, fmt.Errorf("admin token is required for backfill: pass --token, set OSDI_ADMIN_TOKEN, or use GitHub Actions OIDC")
	}

	httpClient := cfg.HTTPClient
	makeClient := func() *http.Client {
		if httpClient != nil {
			return httpClient
		}
		return &http.Client{Timeout: 90 * time.Second}
	}

	graphqlURL := strings.TrimSpace(cfg.GitHubGraphQLEndpoint)
	if graphqlURL == "" {
		if apiBase := strings.TrimRight(strings.TrimSpace(os.Getenv("GITHUB_API_URL")), "/"); apiBase != "" {
			graphqlURL = apiBase + "/graphql"
		} else {
			graphqlURL = "https://api.github.com/graphql"
		}
	}
	discordAPI := strings.TrimRight(strings.TrimSpace(cfg.DiscordAPIURL), "/")
	if discordAPI == "" {
		discordAPI = strings.TrimRight(strings.TrimSpace(os.Getenv("DISCORD_API_URL")), "/")
	}
	if discordAPI == "" {
		discordAPI = "https://discord.com/api/v10"
	}

	r := &Runner{
		cfg:              cfg,
		githubToken:      ghToken,
		adminToken:       adminToken,
		githubGraphQLURL: graphqlURL,
		discordAPI:       discordAPI,
		githubHTTP:       makeClient(),
		discordHTTP:      makeClient(),
		endpointHTTP:     makeClient(),
		maxRateLimitWait: 15 * time.Minute,
		searchPaceDelay:  250 * time.Millisecond,
	}
	if cfg.MaxRateLimitWait > 0 {
		r.maxRateLimitWait = cfg.MaxRateLimitWait
	}
	if cfg.SearchPaceDelay > 0 {
		r.searchPaceDelay = cfg.SearchPaceDelay
	}
	if cfg.Sleep != nil {
		r.sleepFn = cfg.Sleep
	}

	if cfg.Discord {
		discordToken := strings.TrimSpace(cfg.DiscordToken)
		if discordToken == "" {
			discordToken = strings.TrimSpace(os.Getenv("DISCORD_BOT_TOKEN"))
		}
		if discordToken == "" {
			return nil, fmt.Errorf("DISCORD_BOT_TOKEN is required for --discord")
		}
		r.discordToken = discordToken
		sources := cfg.DiscordSources
		if len(sources) == 0 {
			if gid, cid := strings.TrimSpace(os.Getenv("DISCORD_GUILD_ID")), strings.TrimSpace(os.Getenv("DISCORD_CHANNEL_ID")); gid != "" && cid != "" {
				sources = []osdiconfig.Source{{Provider: "discord", Name: "env", SpaceID: gid, ChannelID: cid, Kind: "forum"}}
			} else {
				dir := cfg.Dir
				if strings.TrimSpace(dir) == "" {
					dir = "."
				}
				ir, err := osdiconfig.CompileDir(dir, osdiconfig.CompileOptions{})
				if err != nil {
					return nil, fmt.Errorf("load Discord sources from %s: %w (declare provider discord in sources.yaml or set DISCORD_GUILD_ID/DISCORD_CHANNEL_ID)", dir, err)
				}
				sources = ir.Sources
			}
		}
		var discordOnly []osdiconfig.Source
		for _, s := range sources {
			if strings.EqualFold(s.Provider, "discord") {
				discordOnly = append(discordOnly, s)
			}
		}
		if len(discordOnly) == 0 {
			return nil, fmt.Errorf("no Discord sources configured (declare provider discord in sources.yaml)")
		}
		r.discordSources = discordOnly
	}
	return r, nil
}

func parseSinceMs(since string) (int64, error) {
	since = strings.TrimSpace(since)
	if since == "" {
		return 0, nil
	}
	if t, err := time.Parse("2006-01-02", since); err == nil {
		return t.UTC().UnixMilli(), nil
	}
	if t, err := time.Parse(time.RFC3339, since); err == nil {
		return t.UTC().UnixMilli(), nil
	}
	return 0, fmt.Errorf("unsupported date %q", since)
}

func (r *Runner) emit(ev ProgressEvent) {
	if r.progress != nil {
		r.progress(ev)
	}
}

func (r *Runner) initCheckpoint() error {
	fresh := &Checkpoint{
		Org:            r.cfg.Org,
		Since:          r.cfg.Since,
		Repo:           r.cfg.Repo,
		IncludeDiscord: r.cfg.Discord,
		Endpoint:       r.cfg.Endpoint,
		DiscordSources: map[string]DiscordSourceState{},
	}
	if r.cfg.Resume {
		cp, err := LoadCheckpoint(r.cfg.CheckpointPath)
		if err == nil {
			if cp.Org != fresh.Org || cp.Since != fresh.Since || cp.Repo != fresh.Repo || cp.IncludeDiscord != fresh.IncludeDiscord {
				return fmt.Errorf("checkpoint %s does not match current backfill arguments (org=%s since=%s repo=%s discord=%v)", r.cfg.CheckpointPath, cp.Org, cp.Since, cp.Repo, cp.IncludeDiscord)
			}
			if cp.DiscordSources == nil {
				cp.DiscordSources = map[string]DiscordSourceState{}
			}
			cp.Endpoint = fresh.Endpoint
			r.cp = cp
			return nil
		}
		if !os.IsNotExist(err) {
			return err
		}
	}
	r.cp = fresh
	return SaveCheckpoint(r.cfg.CheckpointPath, r.cp)
}

func (r *Runner) save() error {
	return SaveCheckpoint(r.cfg.CheckpointPath, r.cp)
}

func (r *Runner) addTouched(threads []ThreadRecord, comments []CommentRecord) {
	threadSet := map[string]bool{}
	loginSet := map[string]bool{}
	daySet := map[string]bool{}
	repoByURI := map[string]string{}
	for _, u := range r.cp.TouchedThreads {
		threadSet[u] = true
	}
	for _, l := range r.cp.TouchedLogins {
		loginSet[l] = true
	}
	for _, d := range r.cp.TouchedDays {
		daySet[d] = true
	}
	addDay := func(ms int64, repoFull string) {
		if ms <= 0 {
			return
		}
		day := time.UnixMilli(ms).UTC().Format("2006-01-02")
		repo := strings.ToLower(strings.TrimSpace(repoFull))
		daySet[day+"|"+repo] = true
	}
	trimLogin := func(s string) string {
		s = strings.ToLower(strings.TrimSpace(s))
		if strings.HasSuffix(s, "[bot]") {
			return ""
		}
		return s
	}
	for _, t := range threads {
		if u := strings.ToLower(strings.TrimSpace(t.URI)); u != "" {
			threadSet[u] = true
			repoByURI[u] = strings.ToLower(strings.TrimSpace(t.RepoFullName))
		}
		if l := trimLogin(t.AuthorGitHubLogin); l != "" && !t.IsBot {
			loginSet[l] = true
		}
		addDay(t.CreatedAt, t.RepoFullName)
		addDay(t.UpdatedAt, t.RepoFullName)
		if t.ClosedAt != nil {
			addDay(*t.ClosedAt, t.RepoFullName)
		}
		if t.PrDetails != nil && t.PrDetails.MergedAt != nil {
			addDay(*t.PrDetails.MergedAt, t.RepoFullName)
		}
	}
	for _, c := range comments {
		u := strings.ToLower(strings.TrimSpace(c.ThreadURI))
		if u != "" {
			threadSet[u] = true
		}
		repo := repoByURI[u]
		if l := trimLogin(c.AuthorGitHubLogin); l != "" && !c.IsBot {
			loginSet[l] = true
		}
		addDay(c.CreatedAt, repo)
		addDay(c.UpdatedAt, repo)
	}
	r.cp.TouchedThreads = sortedKeysSet(threadSet)
	r.cp.TouchedLogins = sortedKeysSet(loginSet)
	r.cp.TouchedDays = sortedKeysSet(daySet)
}

func sortedKeysSet(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func (r *Runner) sleepFor(ctx context.Context, delay time.Duration) error {
	if delay <= 0 {
		return nil
	}
	if r.sleepFn != nil {
		return r.sleepFn(ctx, delay)
	}
	if r.sleep != nil {
		return r.sleep(ctx, delay)
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func parseRetryAfterDelay(value string, fallback time.Duration) time.Duration {
	value = strings.TrimSpace(value)
	if value == "" {
		return fallback
	}
	if secs, err := strconv.ParseFloat(value, 64); err == nil && secs >= 0 {
		return time.Duration(secs * float64(time.Second))
	}
	if when, err := http.ParseTime(value); err == nil {
		if delay := time.Until(when); delay > 0 {
			return delay
		}
		return 0
	}
	return fallback
}

func (r *Runner) postBatch(ctx context.Context, batch BatchRequest) error {
	payload, err := json.Marshal(batch)
	if err != nil {
		return err
	}
	url := r.cfg.Endpoint + "/api/internal/ingest/batch"
	const maxAttempts = 4
	for attempt := 0; ; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(payload))
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+r.adminToken)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json")
		req.Header.Set("User-Agent", "osdi-cli-backfill")
		resp, err := r.endpointHTTP.Do(req)
		if err != nil {
			return err
		}
		data, readErr := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		_ = resp.Body.Close()
		if readErr != nil {
			return readErr
		}
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			return nil
		}
		retryable := resp.StatusCode == http.StatusTooManyRequests ||
			resp.StatusCode == http.StatusBadGateway ||
			resp.StatusCode == http.StatusServiceUnavailable ||
			resp.StatusCode == http.StatusGatewayTimeout
		if retryable && attempt < maxAttempts-1 {
			delay := parseRetryAfterDelay(
				resp.Header.Get("Retry-After"),
				time.Duration(1<<attempt)*time.Second,
			)
			if err := r.sleepFor(ctx, delay); err != nil {
				return err
			}
			continue
		}
		msg := strings.TrimSpace(string(data))
		if len(msg) > 300 {
			msg = msg[:300]
		}
		return fmt.Errorf("ingest batch failed (%d): %s", resp.StatusCode, msg)
	}
}

func (r *Runner) sendBatches(ctx context.Context, batches []BatchRequest) error {
	for _, batch := range batches {
		if batch.Mode == "" || batch.Mode == "batch" {
			batch.Mode = "ingest"
		}
		if err := r.postBatch(ctx, batch); err != nil {
			return err
		}
		r.cp.BatchesSent++
		r.emit(ProgressEvent{
			Stage:   "batch",
			Message: fmt.Sprintf("posted %s (%d threads, %d comments)", batch.Mode, len(batch.Threads), len(batch.Comments)),
			Current: r.cp.BatchesSent,
		})
	}
	return nil
}

func (r *Runner) processGitHubPage(ctx context.Context, page *githubPage) error {
	if page == nil {
		return nil
	}
	batches := BuildBatches(r.cfg.Org, page.Threads, page.Comments)
	if len(batches) > 0 {
		if err := r.sendBatches(ctx, batches); err != nil {
			return err
		}
		r.addTouched(page.Threads, page.Comments)
	}
	r.emit(ProgressEvent{
		Stage:   "github",
		Message: fmt.Sprintf("fetched %d GitHub thread(s) into %d batch(es)", len(page.Threads), len(batches)),
		Current: len(page.Threads),
	})
	return nil
}

// Run executes the resumable GitHub/Discord backfill and final recompute.
func (r *Runner) Run(ctx context.Context, progress func(ProgressEvent)) (*Checkpoint, error) {
	r.progress = progress
	if err := r.initCheckpoint(); err != nil {
		return nil, err
	}
	if r.cp.RecomputeDone {
		return r.cp, nil
	}
	if !r.cp.GitHubDone && (len(r.cp.GitHubWindows) > 0 || r.cp.GitHubCursor != "") {
		r.emit(ProgressEvent{Stage: "resume", Message: "resuming GitHub backfill from checkpoint"})
	}

	// GitHub GraphQL backfill (issues/PRs + discussions).
	if !r.cp.GitHubDone {
		if err := r.runGitHubPhase(ctx); err != nil {
			return r.cp, err
		}
	}

	// Discord REST backfill.
	if r.cfg.Discord {
		for _, src := range discordSourceList(r.discordSources) {
			if err := r.processDiscordSource(ctx, src); err != nil {
				return r.cp, err
			}
		}
	}

	// Bounded chunked recompute of only touched contributor/day buckets.
	if !r.cp.RecomputeDone {
		if err := r.runRecompute(ctx); err != nil {
			return r.cp, err
		}
		r.cp.RecomputeDone = true
		if err := r.save(); err != nil {
			return r.cp, err
		}
	}
	return r.cp, nil
}

func (r *Runner) runGitHubPhase(ctx context.Context) error {
	if r.cp.GitHubPhase == "" {
		r.cp.GitHubPhase = "issues"
	}
	for {
		switch r.cp.GitHubPhase {
		case "issues":
			if err := r.runSearchPhase(ctx, false); err != nil {
				return err
			}
			r.cp.GitHubPhase = "discussions"
			r.cp.GitHubWindowed = false
			r.cp.GitHubCursor = ""
			r.cp.GitHubWindows = nil
			if err := r.save(); err != nil {
				return err
			}
		case "discussions":
			if err := r.runSearchPhase(ctx, true); err != nil {
				return err
			}
			r.cp.GitHubPhase = ""
			r.cp.GitHubWindowed = false
			r.cp.GitHubCursor = ""
			r.cp.GitHubWindows = nil
			r.cp.GitHubDone = true
			return r.save()
		default:
			r.cp.GitHubDone = true
			return r.save()
		}
	}
}

func (r *Runner) fetchSearchByKind(ctx context.Context, discussion bool, qualifier, cursor string) (*githubPage, error) {
	if discussion {
		return r.fetchGitHubDiscussionPage(ctx, qualifier, cursor)
	}
	return r.fetchSearchPage(ctx, githubSearchQuery, qualifier, cursor, false)
}

func (r *Runner) runSearchPhase(ctx context.Context, discussion bool) error {
	for {
		if r.cp.GitHubWindowed && len(r.cp.GitHubWindows) == 0 {
			return nil
		}
		if len(r.cp.GitHubWindows) > 0 {
			window := r.cp.GitHubWindows[0]
			qualifier := r.githubWindowQualifier(window)
			page, err := r.fetchSearchByKind(ctx, discussion, qualifier, r.cp.GitHubCursor)
			if err != nil {
				return err
			}
			if r.cp.GitHubCursor == "" && page.IssueCount >= 950 {
				if first, second, ok := splitDateWindow(window); ok {
					r.cp.GitHubWindows = append([]string{first, second}, r.cp.GitHubWindows[1:]...)
					r.cp.GitHubCursor = ""
					if err := r.save(); err != nil {
						return err
					}
					r.emit(ProgressEvent{Stage: "github", Message: fmt.Sprintf("splitting %s into %s and %s", window, first, second)})
					continue
				}
			}
			if err := r.processGitHubPage(ctx, page); err != nil {
				return err
			}
			if !page.HasNext || page.NextCursor == "" {
				r.cp.GitHubWindows = r.cp.GitHubWindows[1:]
				r.cp.GitHubCursor = ""
			} else {
				r.cp.GitHubCursor = page.NextCursor
			}
			if err := r.save(); err != nil {
				return err
			}
			continue
		}

		qualifier := r.githubSearchQualifier()
		page, err := r.fetchSearchByKind(ctx, discussion, qualifier, r.cp.GitHubCursor)
		if err != nil {
			return err
		}
		if !r.cp.GitHubWindowed && r.cp.GitHubCursor == "" && page.IssueCount >= 950 {
			if windows := r.initialDateWindows(); len(windows) > 0 {
				r.cp.GitHubWindows = windows
				r.cp.GitHubWindowed = true
				r.cp.GitHubCursor = ""
				if err := r.save(); err != nil {
					return err
				}
				r.emit(ProgressEvent{Stage: "github", Message: fmt.Sprintf("result count %d exceeds 950; slicing into date windows: %s", page.IssueCount, strings.Join(windows, ", "))})
				continue
			}
		}
		if err := r.processGitHubPage(ctx, page); err != nil {
			return err
		}
		if !page.HasNext || page.NextCursor == "" {
			r.cp.GitHubCursor = ""
			if err := r.save(); err != nil {
				return err
			}
			return nil
		}
		r.cp.GitHubCursor = page.NextCursor
		if err := r.save(); err != nil {
			return err
		}
	}
}

func (r *Runner) initialDateWindows() []string {
	start := time.Date(2008, 1, 1, 0, 0, 0, 0, time.UTC)
	if strings.TrimSpace(r.cfg.Since) != "" {
		if ms, err := parseSinceMs(r.cfg.Since); err == nil && ms > 0 {
			start = time.UnixMilli(ms).UTC().Truncate(24 * time.Hour)
		}
	}
	end := time.Now().UTC().Truncate(24 * time.Hour)
	if start.After(end) {
		start = end
	}
	return []string{start.Format("2006-01-02") + ".." + end.Format("2006-01-02")}
}

func splitDateWindow(window string) (string, string, bool) {
	parts := strings.SplitN(strings.TrimSpace(window), "..", 2)
	if len(parts) != 2 {
		return "", "", false
	}
	start, err1 := time.Parse("2006-01-02", strings.TrimSpace(parts[0]))
	end, err2 := time.Parse("2006-01-02", strings.TrimSpace(parts[1]))
	if err1 != nil || err2 != nil || !start.Before(end) {
		return "", "", false
	}
	totalDays := int(end.Sub(start).Hours()/24) + 1
	if totalDays < 2 {
		return "", "", false
	}
	half := totalDays / 2
	if half < 1 {
		half = 1
	}
	mid := start.AddDate(0, 0, half-1)
	secondStart := mid.AddDate(0, 0, 1)
	return start.Format("2006-01-02") + ".." + mid.Format("2006-01-02"),
		secondStart.Format("2006-01-02") + ".." + end.Format("2006-01-02"), true
}

func (r *Runner) runRecompute(ctx context.Context) error {
	var threads []string
	for _, uri := range r.cp.TouchedThreads {
		if u := strings.ToLower(strings.TrimSpace(uri)); u != "" {
			threads = append(threads, u)
		}
	}
	var contributors []RecomputeContributor
	for _, login := range r.cp.TouchedLogins {
		if strings.TrimSpace(login) == "" {
			continue
		}
		contributors = append(contributors, RecomputeContributor{GitHubLogin: login, GitHubOrg: r.cfg.Org})
	}
	var days []RecomputeDay
	for _, entry := range r.cp.TouchedDays {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		day, repo, _ := strings.Cut(entry, "|")
		day = strings.TrimSpace(day)
		if day == "" {
			continue
		}
		days = append(days, RecomputeDay{
			Day:          day,
			GitHubOrg:    r.cfg.Org,
			RepoFullName: strings.ToLower(strings.TrimSpace(repo)),
		})
	}
	if len(threads) == 0 && len(contributors) == 0 && len(days) == 0 {
		r.emit(ProgressEvent{Stage: "recompute", Message: "no touched targets; skipping recompute"})
		return nil
	}
	ti, ci, di := 0, 0, 0
	requests := 0
	for ti < len(threads) || ci < len(contributors) || di < len(days) {
		var tChunk []string
		if ti < len(threads) {
			end := ti + MaxThreadsPerBatch
			if end > len(threads) {
				end = len(threads)
			}
			tChunk = append([]string{}, threads[ti:end]...)
			ti = end
		}
		var cChunk []RecomputeContributor
		if ci < len(contributors) {
			end := ci + MaxRecomputeTargets
			if end > len(contributors) {
				end = len(contributors)
			}
			cChunk = append([]RecomputeContributor{}, contributors[ci:end]...)
			ci = end
		}
		var dChunk []RecomputeDay
		if di < len(days) {
			end := di + MaxRecomputeTargets
			if end > len(days) {
				end = len(days)
			}
			dChunk = append([]RecomputeDay{}, days[di:end]...)
			di = end
		}
		if cChunk == nil {
			cChunk = []RecomputeContributor{}
		}
		if dChunk == nil {
			dChunk = []RecomputeDay{}
		}
		batch := BatchRequest{
			Org:       r.cfg.Org,
			Mode:      "recompute",
			Recompute: true,
			Targets: &RecomputeTargets{
				Threads:      tChunk,
				Contributors: cChunk,
				Days:         dChunk,
			},
		}
		if err := r.postBatch(ctx, batch); err != nil {
			return err
		}
		requests++
		r.emit(ProgressEvent{Stage: "recompute", Message: fmt.Sprintf("recompute chunk %d (%d threads, %d contributors, %d days)", requests, len(tChunk), len(cChunk), len(dChunk)), Current: requests})
	}
	return nil
}

func (r *Runner) processDiscordSource(ctx context.Context, src discordSource) error {
	state := r.cp.DiscordSources[src.key]
	if state.Done {
		return nil
	}
	completed := map[string]bool{}
	for _, id := range state.CompletedThreads {
		completed[id] = true
	}
	sinceMs, err := parseSinceMs(r.cfg.Since)
	if err != nil {
		return err
	}
	active, err := r.fetchDiscordThreads(ctx, src, false)
	if err != nil {
		return err
	}
	archived, err := r.fetchDiscordThreads(ctx, src, true)
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	type workItem struct {
		thread   discordThread
		archived bool
	}
	var items []workItem
	for _, th := range active {
		if seen[th.ID] {
			continue
		}
		seen[th.ID] = true
		items = append(items, workItem{thread: th})
	}
	for _, th := range archived {
		if seen[th.ID] {
			continue
		}
		seen[th.ID] = true
		items = append(items, workItem{thread: th, archived: true})
	}
	for _, item := range items {
		th := item.thread
		if completed[th.ID] {
			continue
		}
		msgs, err := r.fetchDiscordMessages(ctx, th.ID, sinceMs)
		if err != nil {
			return err
		}
		hasStarter := false
		for i := range msgs {
			if msgs[i].ID == th.ID {
				hasStarter = true
				break
			}
		}
		if !hasStarter && th.ID != "" {
			starter, err := r.fetchDiscordStarter(ctx, th.ID)
			if err != nil {
				return err
			}
			if starter != nil {
				msgs = append(msgs, *starter)
			}
		}
		thread, comments, keep := r.convertDiscordThread(src, th, msgs, sinceMs, item.archived)
		if keep {
			batches := BuildBatches(r.cfg.Org, []ThreadRecord{thread}, comments)
			if len(batches) > 0 {
				if err := r.sendBatches(ctx, batches); err != nil {
					return err
				}
				r.addTouched([]ThreadRecord{thread}, comments)
			}
		}
		state.CompletedThreads = append(state.CompletedThreads, th.ID)
		completed[th.ID] = true
		r.cp.DiscordSources[src.key] = state
		if err := r.save(); err != nil {
			return err
		}
		r.emit(ProgressEvent{Stage: "discord", Message: fmt.Sprintf("processed Discord thread %s", th.ID), Current: len(state.CompletedThreads)})
	}
	state.Done = true
	r.cp.DiscordSources[src.key] = state
	return r.save()
}
