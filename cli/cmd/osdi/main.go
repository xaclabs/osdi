package main

import (
	"context"
	"os"

	"github.com/charmbracelet/fang"

	"github.com/xaclabs/osdi/cli/internal/cmd"
	"github.com/xaclabs/osdi/cli/internal/ops"
)

var (
	version = "dev"
	commit  = "unknown"
)

func main() {
	ops.SetDefaultOSDIVersion(version)
	root := cmd.NewRootCmd()
	if err := fang.Execute(context.Background(), root, fang.WithVersion(version), fang.WithCommit(commit)); err != nil {
		os.Exit(1)
	}
	if code := cmd.LastExitCode(); code != 0 {
		os.Exit(code)
	}
}
