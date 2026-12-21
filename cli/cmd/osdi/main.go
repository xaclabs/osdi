package main

import (
	"context"
	"os"

	"github.com/charmbracelet/fang"

	"github.com/osdi-dev/osdi/cli/internal/cmd"
)

var (
	version = "dev"
	commit  = "unknown"
)

func main() {
	root := cmd.NewRootCmd()
	if err := fang.Execute(context.Background(), root, fang.WithVersion(version), fang.WithCommit(commit)); err != nil {
		os.Exit(1)
	}
	if code := cmd.LastExitCode(); code != 0 {
		os.Exit(code)
	}
}
