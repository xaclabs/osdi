package dx

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// CheckOptions controls RunCheck.
type CheckOptions struct {
	Root   string
	SkipTS bool
	SkipGo bool
	SkipTF bool
	Stdout io.Writer
	Stderr io.Writer
	Run    CommandRunner
}

// CommandRunner executes a command in dir with output wired to the provided
// streams. It is injectable for tests.
type CommandRunner func(ctx context.Context, dir, name string, args []string, stdout, stderr io.Writer) error

func defaultRunner(ctx context.Context, dir, name string, args []string, stdout, stderr io.Writer) error {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = dir
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	cmd.Stdin = os.Stdin
	if filepath.IsAbs(name) {
		binDir := filepath.Dir(name)
		env := os.Environ()
		updated := false
		for i, entry := range env {
			if strings.HasPrefix(entry, "PATH=") {
				env[i] = "PATH=" + binDir + string(os.PathListSeparator) + strings.TrimPrefix(entry, "PATH=")
				updated = true
				break
			}
		}
		if !updated {
			env = append(env, "PATH="+binDir)
		}
		cmd.Env = env
	}
	return cmd.Run()
}

// RunCheck runs the unified contributor verification suite in sequence.
func RunCheck(ctx context.Context, opts CheckOptions) error {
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

	section := func(name string) error {
		_, err := fmt.Fprintf(out, "\n==> %s\n", name)
		return err
	}

	if err := section("dx codegen --check"); err != nil {
		return err
	}
	if err := RunCodegen(ctx, CodegenOptions{
		Root:   root,
		Check:  true,
		Stdout: out,
		Stderr: errOut,
		RunCommand: func(ctx context.Context, dir, name string, args ...string) error {
			return run(ctx, dir, name, args, out, errOut)
		},
	}); err != nil {
		return err
	}

	if err := section("dx docs-gen --check"); err != nil {
		return err
	}
	if err := RunDocsGen(ctx, DocsGenOptions{
		Root:   root,
		Check:  true,
		Stdout: out,
		Stderr: errOut,
	}); err != nil {
		return err
	}

	if !opts.SkipTS {
		pnpm, err := ResolvePNPM()
		if err != nil {
			return err
		}
		if err := section("biome check"); err != nil {
			return err
		}
		biomeArgs := []string{
			"check",
			"packages/shared/src",
			"packages/server/src",
			"packages/server/scripts",
			"packages/server/tests",
			"packages/web/src",
			"packages/docs/src",
			"packages/docs/scripts",
		}
		if err := run(ctx, root, "biome", biomeArgs, out, errOut); err != nil {
			return fmt.Errorf("biome check: %w", err)
		}
		typecheckCommands := [][]string{
			{"--filter", "@osdi/shared", "exec", "tsc", "--noEmit"},
			{"--filter", "@osdi/server", "exec", "tsc", "--noEmit"},
			{"--filter", "@osdi/server", "exec", "tsc", "--noEmit", "-p", "tsconfig.test.json"},
			{"--filter", "@osdi/web", "exec", "tsc", "--noEmit"},
			{"--filter", "@osdi/docs", "exec", "astro", "check"},
		}
		for _, args := range typecheckCommands {
			if err := section("pnpm " + strings.Join(args, " ")); err != nil {
				return err
			}
			if err := run(ctx, root, pnpm, args, out, errOut); err != nil {
				return fmt.Errorf("pnpm %s: %w", strings.Join(args, " "), err)
			}
		}
		testCommands := [][]string{
			{"--filter", "@osdi/server", "exec", "vitest", "run"},
			{"--filter", "@osdi/web", "exec", "vitest", "run"},
		}
		for _, args := range testCommands {
			if err := section("pnpm " + strings.Join(args, " ")); err != nil {
				return err
			}
			if err := run(ctx, root, pnpm, args, out, errOut); err != nil {
				return fmt.Errorf("pnpm %s: %w", strings.Join(args, " "), err)
			}
		}
	}

	if !opts.SkipGo {
		if err := section("gofmt -s -l cli/"); err != nil {
			return err
		}
		var unformatted strings.Builder
		if err := run(ctx, root, "gofmt", []string{"-s", "-l", "cli/"}, &unformatted, errOut); err != nil {
			return fmt.Errorf("gofmt -s -l cli/: %w", err)
		}
		if files := strings.TrimSpace(unformatted.String()); files != "" {
			return fmt.Errorf("gofmt found unformatted Go files:\n%s", files)
		}
		if err := section("go vet ./..."); err != nil {
			return err
		}
		if err := run(ctx, cliDir, "go", []string{"vet", "./..."}, out, errOut); err != nil {
			return fmt.Errorf("go vet ./...: %w", err)
		}
		if err := section("golangci-lint run"); err != nil {
			return err
		}
		if err := run(ctx, cliDir, "golangci-lint", []string{"run", "--config", ".golangci.yml", "./..."}, out, errOut); err != nil {
			return fmt.Errorf("golangci-lint run: %w", err)
		}
		if err := section("go test -race ./..."); err != nil {
			return err
		}
		if err := run(ctx, cliDir, "go", []string{"test", "-race", "./..."}, out, errOut); err != nil {
			return fmt.Errorf("go test -race ./...: %w", err)
		}
		if err := section("osdi validate examples/dot-osdi"); err != nil {
			return err
		}
		if err := run(ctx, cliDir, "go", []string{"run", "./cmd/osdi", "validate", "../examples/dot-osdi"}, out, errOut); err != nil {
			return fmt.Errorf("osdi validate: %w", err)
		}
	}

	if !opts.SkipTF {
		if err := section("terraform fmt -check -recursive terraform/"); err != nil {
			return err
		}
		tf, err := lookPathWorking("terraform", "version")
		if err != nil {
			if _, err := fmt.Fprintf(out, "skipping terraform fmt check: terraform/mise is unavailable (%v)\n", err); err != nil {
				return err
			}
		} else if err := run(ctx, root, tf, []string{"fmt", "-check", "-recursive", "terraform/"}, out, errOut); err != nil {
			return fmt.Errorf("terraform fmt -check terraform/: %w", err)
		}
	}

	if _, err := fmt.Fprintf(out, "\nAll checks passed.\n"); err != nil {
		return err
	}
	return nil
}

func lookPathWorking(name string, versionArgs ...string) (string, error) {
	path, err := exec.LookPath(name)
	if err != nil || strings.TrimSpace(path) == "" {
		return "", fmt.Errorf("%s not found on PATH", name)
	}
	cmd := exec.Command(path, versionArgs...)
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("%s at %s failed to run: %w", name, path, err)
	}
	return path, nil
}
