package dx

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func setupReleaseRepo(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	write := func(rel, content string) {
		t.Helper()
		p := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("pnpm-workspace.yaml", "packages:\n  - packages/*\n")
	write("spec/openapi.json", `{}`)
	write("terraform/cloudflare/main.tf", "# main tf\n")
	write("terraform/cloudflare/variables.tf", "# variables tf\n")
	write("terraform/cloudflare/README.md", "# readme\n")
	write("terraform/cloudflare/ignored.txt", "nope\n")
	write("packages/web/dist/index.html", "<html>ok</html>\n")
	write("packages/web/dist/assets/app.js", "console.log('ok')\n")
	write("packages/server/migrations/0001_init.sql", "CREATE TABLE t (id INTEGER);\n")
	write("packages/server/migrations/README.md", "ignored\n")
	return root
}

func readZipEntries(t *testing.T, path string) ([]string, map[string]string, []zip.FileHeader) {
	t.Helper()
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatalf("open zip: %v", err)
	}
	defer func() { _ = zr.Close() }()
	var names []string
	contents := map[string]string{}
	headers := make([]zip.FileHeader, 0, len(zr.File))
	for _, f := range zr.File {
		names = append(names, f.Name)
		headers = append(headers, f.FileHeader)
		rc, err := f.Open()
		if err != nil {
			t.Fatalf("open %s: %v", f.Name, err)
		}
		data, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatalf("read %s: %v", f.Name, err)
		}
		contents[f.Name] = string(data)
	}
	return names, contents, headers
}

func TestRunReleaseBundleWithPrebuiltWorkerIsDeterministic(t *testing.T) {
	root := setupReleaseRepo(t)
	worker := filepath.Join(t.TempDir(), "index.js")
	if err := os.WriteFile(worker, []byte("export default { fetch() {} };\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	opts := ReleaseBundleOptions{
		Root:       root,
		Version:    "v0.1.0-test",
		SkipBuild:  true,
		WorkerFile: worker,
		Stdout:     &out,
		Stderr:     &out,
	}
	if err := RunReleaseBundle(context.Background(), opts); err != nil {
		t.Fatalf("RunReleaseBundle: %v\n%s", err, out.String())
	}
	zipPath := filepath.Join(root, "dist", "osdi-cloudflare-v0.1.0-test.zip")
	names, contents, headers := readZipEntries(t, zipPath)
	wantNames := []string{
		"README.md",
		"dist/assets/assets/app.js",
		"dist/assets/index.html",
		"dist/migrations/0001_init.sql",
		"dist/worker.js",
		"main.tf",
		"variables.tf",
	}
	if strings.Join(names, "|") != strings.Join(wantNames, "|") {
		t.Fatalf("zip entries = %v, want %v", names, wantNames)
	}
	if contents["dist/worker.js"] != "export default { fetch() {} };\n" {
		t.Fatalf("worker.js = %q", contents["dist/worker.js"])
	}
	if contents["dist/assets/index.html"] != "<html>ok</html>\n" {
		t.Fatalf("dist/assets/index.html = %q", contents["dist/assets/index.html"])
	}
	if contents["dist/migrations/0001_init.sql"] == "" {
		t.Fatal("missing migration content")
	}
	if _, ok := contents["ignored.txt"]; ok {
		t.Fatal("unexpected non-tf terraform file included")
	}
	if _, ok := contents["dist/assets/README.md"]; ok {
		t.Fatal("unexpected non-sql migration file included")
	}
	for _, h := range headers {
		if h.Modified.IsZero() {
			t.Fatalf("entry %s has zero modified time", h.Name)
		}
		if h.Modified.Year() != 1980 || h.Modified.Month() != 1 || h.Modified.Day() != 1 {
			t.Fatalf("entry %s timestamp = %v, want fixed 1980-01-01", h.Name, h.Modified)
		}
	}

	data, err := os.ReadFile(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(data)
	hexSum := hex.EncodeToString(sum[:])
	checksum, err := os.ReadFile(zipPath + ".sha256")
	if err != nil {
		t.Fatal(err)
	}
	wantChecksum := hexSum + "  osdi-cloudflare-v0.1.0-test.zip\n"
	if string(checksum) != wantChecksum {
		t.Fatalf("checksum file = %q, want %q", checksum, wantChecksum)
	}
	if !strings.Contains(out.String(), hexSum) || !strings.Contains(out.String(), "bytes") {
		t.Fatalf("output missing sha256/size: %q", out.String())
	}

	// Rebuild into a second path and ensure byte-identical output.
	second := filepath.Join(root, "dist", "second.zip")
	opts.Out = second
	opts.Stdout = &bytes.Buffer{}
	opts.Stderr = opts.Stdout
	if err := RunReleaseBundle(context.Background(), opts); err != nil {
		t.Fatalf("second RunReleaseBundle: %v", err)
	}
	secondData, err := os.ReadFile(second)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(data, secondData) {
		t.Fatal("release zip is not deterministic across runs")
	}
}

func TestRunReleaseBundleRunsExpectedBuildCommands(t *testing.T) {
	root := setupReleaseRepo(t)
	type call struct {
		dir  string
		name string
		args []string
	}
	var calls []call
	fakeRun := func(ctx context.Context, dir, name string, args []string, stdout, stderr io.Writer) error {
		calls = append(calls, call{dir: dir, name: name, args: append([]string(nil), args...)})
		for i := 0; i < len(args); i++ {
			if args[i] == "--outdir" && i+1 < len(args) {
				if err := os.WriteFile(filepath.Join(args[i+1], "index.js"), []byte("fake-worker"), 0o644); err != nil {
					return err
				}
			}
		}
		return nil
	}
	var out bytes.Buffer
	if err := RunReleaseBundle(context.Background(), ReleaseBundleOptions{
		Root:    root,
		Version: "v1.2.3",
		Run:     fakeRun,
		Stdout:  &out,
		Stderr:  &out,
	}); err != nil {
		t.Fatalf("RunReleaseBundle: %v\n%s", err, out.String())
	}
	if len(calls) != 3 {
		t.Fatalf("expected 3 commands, got %d: %+v", len(calls), calls)
	}
	wantArgs := [][]string{
		{"--filter", "@osdi/web", "exec", "tsc", "--noEmit"},
		{"--filter", "@osdi/web", "exec", "vite", "build"},
		{"--filter", "@osdi/server", "exec", "wrangler", "deploy", "--dry-run", "--outdir"},
	}
	for i, want := range wantArgs {
		if strings.Join(calls[i].args[:len(want)], " ") != strings.Join(want, " ") {
			t.Fatalf("call %d args = %v, want prefix %v", i, calls[i].args, want)
		}
		if calls[i].dir != root {
			t.Fatalf("call %d dir = %q, want %q", i, calls[i].dir, root)
		}
	}
	if len(calls[2].args) != len(wantArgs[2])+1 {
		t.Fatalf("wrangler outdir arg missing: %v", calls[2].args)
	}
	if _, err := os.Stat(filepath.Join(root, "dist", "osdi-cloudflare-v1.2.3.zip.sha256")); err != nil {
		t.Fatalf("checksum file missing: %v", err)
	}
}

func TestRunReleaseBundleSkipBuildRequiresWorker(t *testing.T) {
	root := setupReleaseRepo(t)
	var out bytes.Buffer
	err := RunReleaseBundle(context.Background(), ReleaseBundleOptions{
		Root:      root,
		Version:   "v0.1.0",
		SkipBuild: true,
		Stdout:    &out,
		Stderr:    &out,
	})
	if err == nil || !strings.Contains(err.Error(), "--worker-file") {
		t.Fatalf("expected clear missing worker error, got %v", err)
	}
}

func TestRunReleaseBundleDefaultOutAtRoot(t *testing.T) {
	root := setupReleaseRepo(t)
	worker := filepath.Join(t.TempDir(), "index.js")
	if err := os.WriteFile(worker, []byte("w"), 0o644); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := RunReleaseBundle(context.Background(), ReleaseBundleOptions{
		Root:       root,
		Version:    "v9.9.9",
		SkipBuild:  true,
		WorkerFile: worker,
		Stdout:     &out,
		Stderr:     &out,
	}); err != nil {
		t.Fatalf("RunReleaseBundle: %v", err)
	}
	zipPath := filepath.Join(root, "dist", "osdi-cloudflare-v9.9.9.zip")
	if _, err := os.Stat(zipPath); err != nil {
		t.Fatalf("default output not at repo root dist: %v", err)
	}
}
