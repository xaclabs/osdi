package dx

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

type doctorTool struct {
	Name    string
	Args    []string
	Hint    string
	Resolve func() (string, error)
}

// DoctorOptions controls RunDoctor.
type DoctorOptions struct {
	Stdout io.Writer
	Stderr io.Writer
	// Lookup is injectable for tests; it returns the binary path to execute.
	Lookup func(name string) (string, error)
}

// RunDoctor checks the local contributor toolchain and prints versions or
// installation hints for missing tools.
func RunDoctor(opts DoctorOptions) error {
	out := opts.Stdout
	if out == nil {
		out = os.Stdout
	}
	lookup := opts.Lookup
	if lookup == nil {
		lookup = exec.LookPath
	}
	tools := []doctorTool{
		{Name: "mise", Args: []string{"--version"}, Hint: "https://mise.jdx.dev/getting-started.html"},
		{Name: "go", Args: []string{"version"}, Hint: "`mise install go` (or https://go.dev/dl/)"},
		{Name: "node", Args: []string{"--version"}, Hint: "`mise install node` (or https://nodejs.org/)"},
		{
			Name: "pnpm",
			Args: []string{"--version"},
			Hint: "`mise install pnpm` (or https://pnpm.io/installation)",
			Resolve: func() (string, error) {
				return ResolvePNPM()
			},
		},
		{Name: "gh", Args: []string{"--version"}, Hint: "https://cli.github.com/ (or install the `gh` package)"},
		{
			Name: "wrangler",
			Args: []string{"--version"},
			Hint: "run `pnpm install` (workspace devDependency) or `npm install -g wrangler`",
			Resolve: func() (string, error) {
				if path, err := resolveLocalWrangler(); err == nil {
					return path, nil
				}
				if path, err := lookup("wrangler"); err == nil && strings.TrimSpace(path) != "" {
					return path, nil
				}
				return "", fmt.Errorf("wrangler not found on PATH or in packages/server/node_modules/.bin")
			},
		},
		{Name: "terraform", Args: []string{"version"}, Hint: "`mise install terraform` (or https://developer.hashicorp.com/terraform/install)"},
		{Name: "actionlint", Args: []string{"--version"}, Hint: "`mise install actionlint` (or https://github.com/rhysd/actionlint)"},
		{Name: "biome", Args: []string{"--version"}, Hint: "`mise install biome` (or https://biomejs.dev/)"},
		{Name: "golangci-lint", Args: []string{"--version"}, Hint: "`mise install golangci-lint` (or https://golangci-lint.run/)"},
		{Name: "goreleaser", Args: []string{"--version"}, Hint: "`mise install goreleaser` (or https://goreleaser.com/)"},
		{Name: "git-lfs", Args: []string{"version"}, Hint: "`mise install git-lfs` (or https://git-lfs.com/)"},
		{Name: "shellcheck", Args: []string{"--version"}, Hint: "`mise install shellcheck` (or https://www.shellcheck.net/)"},
	}
	missing := 0
	for _, tool := range tools {
		var path string
		var err error
		if tool.Resolve != nil {
			path, err = tool.Resolve()
		} else {
			path, err = lookup(tool.Name)
		}
		if err != nil || strings.TrimSpace(path) == "" {
			missing++
			_, _ = fmt.Fprintf(out, "%-10s MISSING  install: %s\n", tool.Name, tool.Hint)
			continue
		}
		version := toolVersion(path, tool.Args)
		if version == "" {
			version = "(unknown version)"
		}
		_, _ = fmt.Fprintf(out, "%-10s OK       %s (%s)\n", tool.Name, version, path)
	}
	if missing > 0 {
		_, _ = fmt.Fprintf(out, "\n%d tool(s) missing. Install the tools above to run the full contributor workflow.\n", missing)
	} else {
		_, _ = fmt.Fprintln(out, "\nAll contributor tools are available.")
	}
	return nil
}

// resolveLocalWrangler finds the workspace-local Wrangler binary in
// packages/server/node_modules/.bin/wrangler, walking up from the current
// working directory to the repository root.
func resolveLocalWrangler() (string, error) {
	if root, err := FindRepoRoot(""); err == nil {
		if path := localWranglerPath(root); path != "" {
			return path, nil
		}
	}
	if wd, err := os.Getwd(); err == nil {
		abs, err := filepath.Abs(wd)
		if err == nil {
			for {
				if path := localWranglerPath(abs); path != "" {
					return path, nil
				}
				parent := filepath.Dir(abs)
				if parent == abs {
					break
				}
				abs = parent
			}
		}
	}
	return "", fmt.Errorf("wrangler not found on PATH or in packages/server/node_modules/.bin")
}

func localWranglerPath(root string) string {
	path := filepath.Join(root, "packages", "server", "node_modules", ".bin", "wrangler")
	info, err := os.Stat(path)
	if err != nil || info.IsDir() || info.Mode()&0o111 == 0 {
		return ""
	}
	return path
}

func toolVersion(path string, args []string) string {
	cmd := exec.Command(path, args...)
	cmd.Stderr = io.Discard
	out, err := cmd.Output()
	if err != nil && len(out) == 0 {
		return ""
	}
	line := strings.TrimSpace(string(out))
	if idx := strings.IndexByte(line, '\n'); idx >= 0 {
		line = strings.TrimSpace(line[:idx])
	}
	return line
}
