package dx

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// ReleaseBundleOptions controls RunReleaseBundle.
type ReleaseBundleOptions struct {
	Root       string
	Version    string
	Out        string
	SkipBuild  bool
	WorkerFile string
	Stdout     io.Writer
	Stderr     io.Writer
	Run        CommandRunner
}

// RunReleaseBundle assembles a self-contained Cloudflare Terraform release
// archive from the repository sources:
//   - top-level *.tf and README.md from terraform/cloudflare/
//   - bundled Worker script at dist/worker.js
//   - built web assets at dist/assets/**
//   - D1 migrations at dist/migrations/*.sql
//
// The archive is deterministic (sorted entry names, fixed timestamps) so the
// same inputs produce the same SHA-256 digest.
func RunReleaseBundle(ctx context.Context, opts ReleaseBundleOptions) error {
	out := opts.Stdout
	if out == nil {
		out = os.Stdout
	}
	errOut := opts.Stderr
	if errOut == nil {
		errOut = os.Stderr
	}
	run := opts.Run
	if run == nil {
		run = defaultRunner
	}

	root, err := FindRepoRoot(opts.Root)
	if err != nil {
		return err
	}

	version := strings.TrimSpace(opts.Version)
	if version == "" {
		version = "dev"
	}
	if strings.ContainsAny(version, `/\`) || version == "." || version == ".." {
		return fmt.Errorf("invalid release version %q", version)
	}

	outPath := strings.TrimSpace(opts.Out)
	if outPath == "" {
		outPath = filepath.Join("dist", fmt.Sprintf("osdi-cloudflare-%s.zip", version))
	}
	if !filepath.IsAbs(outPath) {
		outPath = filepath.Join(root, outPath)
	}

	var pnpm string
	resolvePNPM := func() (string, error) {
		if pnpm != "" {
			return pnpm, nil
		}
		resolved, err := ResolvePNPM()
		if err != nil {
			return "", err
		}
		pnpm = resolved
		return pnpm, nil
	}

	if !opts.SkipBuild {
		bin, err := resolvePNPM()
		if err != nil {
			return err
		}
		if _, err := fmt.Fprintf(out, "==> pnpm --filter @osdi/web exec tsc --noEmit\n"); err != nil {
			return err
		}
		if err := run(ctx, root, bin, []string{"--filter", "@osdi/web", "exec", "tsc", "--noEmit"}, out, errOut); err != nil {
			return fmt.Errorf("typecheck @osdi/web: %w", err)
		}
		if _, err := fmt.Fprintf(out, "==> pnpm --filter @osdi/web exec vite build\n"); err != nil {
			return err
		}
		if err := run(ctx, root, bin, []string{"--filter", "@osdi/web", "exec", "vite", "build"}, out, errOut); err != nil {
			return fmt.Errorf("build @osdi/web: %w", err)
		}
	}

	workerPath := strings.TrimSpace(opts.WorkerFile)
	var tempDir string
	if workerPath != "" {
		if !filepath.IsAbs(workerPath) {
			workerPath = filepath.Join(root, workerPath)
		}
	} else if !opts.SkipBuild {
		bin, err := resolvePNPM()
		if err != nil {
			return err
		}
		tempDir, err = os.MkdirTemp("", "osdi-release-worker-*")
		if err != nil {
			return fmt.Errorf("create worker bundle temp dir: %w", err)
		}
		defer func() { _ = os.RemoveAll(tempDir) }()
		if _, err := fmt.Fprintf(out, "==> pnpm --filter @osdi/server exec wrangler deploy --dry-run --outdir %s\n", tempDir); err != nil {
			return err
		}
		if err := run(ctx, root, bin, []string{"--filter", "@osdi/server", "exec", "wrangler", "deploy", "--dry-run", "--outdir", tempDir}, out, errOut); err != nil {
			return fmt.Errorf("bundle @osdi/server worker: %w", err)
		}
		workerPath = filepath.Join(tempDir, "index.js")
	} else {
		candidates := []string{
			filepath.Join(root, "packages", "server", "dist", "index.js"),
			filepath.Join(root, "packages", "server", ".wrangler", "deploy", "index.js"),
		}
		for _, candidate := range candidates {
			if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
				workerPath = candidate
				break
			}
		}
		if workerPath == "" {
			return fmt.Errorf("--skip-build requires --worker-file or a prebuilt Worker bundle at packages/server/dist/index.js")
		}
	}

	entries, err := collectReleaseEntries(root, workerPath)
	if err != nil {
		return err
	}

	if err := writeReleaseZip(outPath, entries); err != nil {
		return err
	}

	sum, size, err := fileSHA256(outPath)
	if err != nil {
		return err
	}
	checksumPath := outPath + ".sha256"
	if err := os.WriteFile(checksumPath, []byte(fmt.Sprintf("%s  %s\n", sum, filepath.Base(outPath))), 0o644); err != nil {
		return fmt.Errorf("write %s: %w", checksumPath, err)
	}

	if _, err := fmt.Fprintf(out, "Wrote %s (%d bytes)\nSHA256: %s\nWrote %s\n", outPath, size, sum, checksumPath); err != nil {
		return err
	}
	return nil
}

type releaseEntry struct {
	Name string
	Data []byte
}

func collectReleaseEntries(root, workerPath string) ([]releaseEntry, error) {
	entries := map[string][]byte{}
	add := func(name string, data []byte) error {
		if _, exists := entries[name]; exists {
			return fmt.Errorf("duplicate release entry %s", name)
		}
		entries[name] = data
		return nil
	}

	tfDir := filepath.Join(root, "terraform", "cloudflare")
	tfEntries, err := os.ReadDir(tfDir)
	if err != nil {
		return nil, fmt.Errorf("read terraform/cloudflare: %w", err)
	}
	tfCount := 0
	for _, entry := range tfEntries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if !strings.HasSuffix(name, ".tf") && name != "README.md" {
			continue
		}
		data, err := os.ReadFile(filepath.Join(tfDir, name))
		if err != nil {
			return nil, fmt.Errorf("read terraform/cloudflare/%s: %w", name, err)
		}
		if err := add(name, data); err != nil {
			return nil, err
		}
		if strings.HasSuffix(name, ".tf") {
			tfCount++
		}
	}
	if tfCount == 0 {
		return nil, fmt.Errorf("terraform/cloudflare contains no .tf files")
	}

	workerData, err := os.ReadFile(workerPath)
	if err != nil {
		return nil, fmt.Errorf("read Worker bundle %s: %w", workerPath, err)
	}
	if len(workerData) == 0 {
		return nil, fmt.Errorf("worker bundle %s is empty", workerPath)
	}
	if err := add("dist/worker.js", workerData); err != nil {
		return nil, err
	}

	webDist := filepath.Join(root, "packages", "web", "dist")
	webCount := 0
	err = filepath.WalkDir(webDist, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		rel, err := filepath.Rel(webDist, path)
		if err != nil {
			return err
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		name := "dist/assets/" + filepath.ToSlash(rel)
		if err := add(name, data); err != nil {
			return err
		}
		webCount++
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("collect packages/web/dist: %w", err)
	}
	if webCount == 0 {
		return nil, fmt.Errorf("packages/web/dist contains no built assets; run the web build first")
	}

	migrationsDir := filepath.Join(root, "packages", "server", "migrations")
	migrationEntries, err := os.ReadDir(migrationsDir)
	if err != nil {
		return nil, fmt.Errorf("read packages/server/migrations: %w", err)
	}
	migrationCount := 0
	for _, entry := range migrationEntries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".sql") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(migrationsDir, entry.Name()))
		if err != nil {
			return nil, fmt.Errorf("read migration %s: %w", entry.Name(), err)
		}
		if err := add("dist/migrations/"+entry.Name(), data); err != nil {
			return nil, err
		}
		migrationCount++
	}
	if migrationCount == 0 {
		return nil, fmt.Errorf("packages/server/migrations contains no .sql files")
	}

	names := make([]string, 0, len(entries))
	for name := range entries {
		names = append(names, name)
	}
	sort.Strings(names)
	result := make([]releaseEntry, 0, len(names))
	for _, name := range names {
		result = append(result, releaseEntry{Name: name, Data: entries[name]})
	}
	return result, nil
}

func writeReleaseZip(outPath string, entries []releaseEntry) error {
	if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
		return fmt.Errorf("create release output directory: %w", err)
	}
	tmp, err := os.CreateTemp(filepath.Dir(outPath), ".osdi-release-*.zip")
	if err != nil {
		return fmt.Errorf("create temporary release zip: %w", err)
	}
	tmpPath := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
	}()

	zw := zip.NewWriter(tmp)
	// Fixed DOS timestamp (1980-01-01 00:00:00 UTC) for reproducible archives.
	fixed := time.Date(1980, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, entry := range entries {
		hdr := &zip.FileHeader{
			Name:     entry.Name,
			Method:   zip.Deflate,
			Modified: fixed,
		}
		hdr.SetMode(0o644)
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			return fmt.Errorf("create zip entry %s: %w", entry.Name, err)
		}
		if _, err := w.Write(entry.Data); err != nil {
			return fmt.Errorf("write zip entry %s: %w", entry.Name, err)
		}
	}
	if err := zw.Close(); err != nil {
		return fmt.Errorf("finalize release zip: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		return fmt.Errorf("sync release zip: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close release zip: %w", err)
	}
	if err := os.Chmod(tmpPath, 0o644); err != nil {
		return fmt.Errorf("chmod release zip: %w", err)
	}
	if err := os.Rename(tmpPath, outPath); err != nil {
		return fmt.Errorf("write %s: %w", outPath, err)
	}
	return nil
}

func fileSHA256(path string) (string, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}
