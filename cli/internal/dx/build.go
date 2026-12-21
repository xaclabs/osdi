package dx

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// BuildOptions controls RunBuild.
type BuildOptions struct {
	Root     string
	Out      string
	SkipDocs bool
	Stdout   io.Writer
	Stderr   io.Writer
	Run      CommandRunner
}

// RunBuild builds the web app, the docs site and compiles the osdi CLI binary.
func RunBuild(ctx context.Context, opts BuildOptions) error {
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
	cliDir := filepath.Join(root, "cli")

	pnpm, err := ResolvePNPM()
	if err != nil {
		return err
	}

	if _, err := fmt.Fprintf(out, "==> pnpm --filter @osdi/web exec tsc --noEmit\n"); err != nil {
		return err
	}
	if err := run(ctx, root, pnpm, []string{"--filter", "@osdi/web", "exec", "tsc", "--noEmit"}, out, errOut); err != nil {
		return fmt.Errorf("typecheck @osdi/web: %w", err)
	}
	if _, err := fmt.Fprintf(out, "==> pnpm --filter @osdi/web exec vite build\n"); err != nil {
		return err
	}
	if err := run(ctx, root, pnpm, []string{"--filter", "@osdi/web", "exec", "vite", "build"}, out, errOut); err != nil {
		return fmt.Errorf("build @osdi/web: %w", err)
	}

	if !opts.SkipDocs {
		if _, err := fmt.Fprintf(out, "==> pnpm --filter @osdi/docs exec astro build\n"); err != nil {
			return err
		}
		if err := run(ctx, root, pnpm, []string{"--filter", "@osdi/docs", "exec", "astro", "build"}, out, errOut); err != nil {
			return fmt.Errorf("build @osdi/docs: %w", err)
		}
	}

	outPath := strings.TrimSpace(opts.Out)
	if outPath == "" {
		outPath = filepath.Join("cli", "bin", "osdi")
	}
	if !filepath.IsAbs(outPath) {
		outPath = filepath.Join(root, outPath)
	}
	if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
		return err
	}
	if _, err := fmt.Fprintf(out, "==> go build -o %s ./cmd/osdi\n", outPath); err != nil {
		return err
	}
	if err := run(ctx, cliDir, "go", []string{"build", "-o", outPath, "./cmd/osdi"}, out, errOut); err != nil {
		return fmt.Errorf("build osdi CLI: %w", err)
	}
	if _, err := fmt.Fprintf(out, "Built %s\n", outPath); err != nil {
		return err
	}
	return nil
}
