package deploy

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	goruntime "runtime"
	"strings"
	"time"

	"github.com/xaclabs/osdi/cli/internal/ops"
	"github.com/xaclabs/osdi/cli/internal/ui"
)

// ExecSpec describes one external command run by a setup flow.
type ExecSpec struct {
	Name string
	Args []string
	Dir  string
	Env  []string // appended to the inherited process environment
	TTY  bool     // stream stdin/stdout/stderr directly
}

// ExecFunc runs an external command and returns its stdout (when !TTY).
type ExecFunc func(ctx context.Context, spec ExecSpec) ([]byte, error)

type runtime struct {
	dir            string
	org            string
	endpoint       string
	nonInteractive bool
	noBrowser      bool
	out            io.Writer
	errOut         io.Writer
	in             io.Reader
	http           *http.Client
	getenv         func(string) string
	prompter       ui.Prompter
	lookPath       func(string) (string, error)
	execFn         ExecFunc
	openBrowser    func(string) error
	manifestFlow   func(context.Context, ops.GitHubAppManifestOptions) (*ops.GitHubAppCredentials, error)
	sleepFn        func(context.Context, time.Duration) error

	cloudflareAPIBase string
	githubAPIBase     string
	discordAPIBase    string

	retryDelay     time.Duration
	healthWaitMax  time.Duration
	verifyWaitMax  time.Duration
	installWaitMax time.Duration
	pollInterval   time.Duration
	backupPath     string
	defaults       ops.ProjectDefaults
	cp             *ui.CheckPrinter
}

func defaultExec(in io.Reader, out, errOut io.Writer) ExecFunc {
	return func(ctx context.Context, spec ExecSpec) ([]byte, error) {
		cmd := exec.CommandContext(ctx, spec.Name, spec.Args...)
		if strings.TrimSpace(spec.Dir) != "" {
			cmd.Dir = spec.Dir
		}
		if len(spec.Env) > 0 {
			cmd.Env = append(os.Environ(), spec.Env...)
		}
		if spec.TTY {
			cmd.Stdin = in
			cmd.Stdout = out
			cmd.Stderr = errOut
			if err := cmd.Run(); err != nil {
				return nil, fmt.Errorf("%s %s: %w", spec.Name, strings.Join(spec.Args, " "), err)
			}
			return nil, nil
		}
		var stdout, stderr bytes.Buffer
		cmd.Stdout = &stdout
		cmd.Stderr = &stderr
		if err := cmd.Run(); err != nil {
			msg := strings.TrimSpace(stderr.String())
			if msg == "" {
				msg = strings.TrimSpace(stdout.String())
			}
			if msg != "" {
				return stdout.Bytes(), fmt.Errorf("%s %s: %w: %s", spec.Name, strings.Join(spec.Args, " "), err, msg)
			}
			return stdout.Bytes(), fmt.Errorf("%s %s: %w", spec.Name, strings.Join(spec.Args, " "), err)
		}
		return stdout.Bytes(), nil
	}
}

func defaultSleep(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return nil
	}
	if ctx == nil {
		time.Sleep(d)
		return nil
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// defaultOpenBrowser opens targetURL with the platform's default browser.
func defaultOpenBrowser(targetURL string) error {
	var cmd *exec.Cmd
	switch goruntime.GOOS {
	case "darwin":
		cmd = exec.Command("open", targetURL)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", targetURL)
	default:
		cmd = exec.Command("xdg-open", targetURL)
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func normalizeCommonDefaults(
	dir string,
	in io.Reader,
	out, errOut io.Writer,
	hc *http.Client,
	getenv func(string) string,
	prompter ui.Prompter,
	execFn ExecFunc,
	sleepFn func(context.Context, time.Duration) error,
	pollInterval, healthWaitMax, verifyWaitMax time.Duration,
) (string, io.Reader, io.Writer, io.Writer, *http.Client, func(string) string, ui.Prompter, ExecFunc, func(context.Context, time.Duration) error, time.Duration, time.Duration, time.Duration) {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		dir = "."
	}
	if in == nil {
		in = os.Stdin
	}
	if out == nil {
		out = os.Stdout
	}
	if errOut == nil {
		errOut = os.Stderr
	}
	if hc == nil {
		hc = &http.Client{Timeout: 60 * time.Second}
	}
	if getenv == nil {
		getenv = os.Getenv
	}
	if prompter == nil {
		prompter = ui.NewHuhPrompter(in, out)
	}
	if execFn == nil {
		execFn = defaultExec(in, out, errOut)
	}
	if sleepFn == nil {
		sleepFn = defaultSleep
	}
	if pollInterval <= 0 {
		pollInterval = time.Second
	}
	if healthWaitMax <= 0 {
		healthWaitMax = 60 * time.Second
	}
	if verifyWaitMax <= 0 {
		verifyWaitMax = 30 * time.Second
	}
	return dir, in, out, errOut, hc, getenv, prompter, execFn, sleepFn, pollInterval, healthWaitMax, verifyWaitMax
}

func githubAPIBaseOrDefault(getenv func(string) string, configured string) string {
	base := strings.TrimRight(strings.TrimSpace(configured), "/")
	if base != "" {
		return base
	}
	if envBase := strings.TrimRight(strings.TrimSpace(getenv("GITHUB_API_URL")), "/"); envBase != "" {
		return envBase
	}
	return "https://api.github.com"
}

type toolchain struct {
	useMise bool
}

func (tc toolchain) command(tool string, args []string) (string, []string) {
	if tc.useMise {
		full := make([]string, 0, len(args)+3)
		full = append(full, "exec", "--", tool)
		full = append(full, args...)
		return "mise", full
	}
	return tool, append([]string(nil), args...)
}

func (rt *runtime) execTool(ctx context.Context, tc toolchain, tool string, args []string, env []string, tty bool) ([]byte, error) {
	name, fullArgs := tc.command(tool, args)
	return rt.execFn(ctx, ExecSpec{Name: name, Args: fullArgs, Dir: rt.dir, Env: env, TTY: tty})
}

func displayToolCommand(tool string, args ...string) string {
	parts := append([]string{"mise", "exec", "--", tool}, args...)
	return strings.Join(parts, " ")
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func conciseError(err error) string {
	if err == nil {
		return ""
	}
	msg := strings.TrimSpace(err.Error())
	if msg == "" {
		return "unknown error"
	}
	if idx := strings.IndexByte(msg, '\n'); idx >= 0 {
		msg = msg[:idx]
	}
	if len(msg) > 240 {
		msg = msg[:240] + "…"
	}
	return msg
}

func (rt *runtime) discoverDefaults() {
	rt.defaults = ops.DiscoverProjectDefaults(rt.dir)
	if strings.TrimSpace(rt.org) == "" {
		rt.org = rt.defaults.GitHubOrg
	}
	if strings.TrimSpace(rt.endpoint) == "" && rt.defaults.Endpoint != "" {
		rt.endpoint = rt.defaults.Endpoint
	}
	if strings.TrimSpace(rt.endpoint) == "" && rt.defaults.Domain != "" {
		rt.endpoint = "https://" + rt.defaults.Domain
	}
	rt.endpoint = strings.TrimRight(strings.TrimSpace(rt.endpoint), "/")
	rt.org = strings.TrimSpace(rt.org)
}
