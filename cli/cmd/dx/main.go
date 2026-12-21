package main

import (
	"context"
	"os"

	"github.com/charmbracelet/fang"
	"github.com/spf13/cobra"

	"github.com/osdi-dev/osdi/cli/internal/dx"
)

var (
	version = "dev"
	commit  = "unknown"
)

func main() {
	root := newRootCmd()
	if err := fang.Execute(context.Background(), root, fang.WithVersion(version), fang.WithCommit(commit)); err != nil {
		os.Exit(1)
	}
}

func newRootCmd() *cobra.Command {
	root := &cobra.Command{
		Use:          "dx",
		Short:        "Internal developer-experience workflows for the OSDI repository",
		Long:         "dx consolidates contributor workflows: OpenAPI codegen, unified checks, local builds, deployments and environment diagnostics.",
		SilenceUsage: true,
	}

	codegenCmd := &cobra.Command{
		Use:   "codegen",
		Short: "Export OpenAPI 3.1 and generate cli/internal/client/gen_types.go",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			check, _ := cmd.Flags().GetBool("check")
			skipExport, _ := cmd.Flags().GetBool("skip-export")
			dir, _ := cmd.Flags().GetString("dir")
			return dx.RunCodegen(cmd.Context(), dx.CodegenOptions{
				Root:       dir,
				Check:      check,
				SkipExport: skipExport,
				Stdout:     cmd.OutOrStdout(),
				Stderr:     cmd.ErrOrStderr(),
			})
		},
	}
	codegenCmd.Flags().Bool("check", false, "Fail if gen_types.go or exported spec/openapi.json is out of sync")
	codegenCmd.Flags().Bool("skip-export", false, "Skip running the OpenAPI export script and use the existing spec/openapi.json")
	codegenCmd.Flags().String("dir", "", "Repository root override (default: auto-discover)")

	docsGenCmd := &cobra.Command{
		Use:   "docs-gen",
		Short: "Generate CLI reference MDX from the osdi Cobra commands",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			check, _ := cmd.Flags().GetBool("check")
			dir, _ := cmd.Flags().GetString("dir")
			return dx.RunDocsGen(cmd.Context(), dx.DocsGenOptions{
				Root:   dir,
				Check:  check,
				Stdout: cmd.OutOrStdout(),
				Stderr: cmd.ErrOrStderr(),
			})
		},
	}
	docsGenCmd.Flags().Bool("check", false, "Fail if generated CLI reference MDX is out of sync")
	docsGenCmd.Flags().String("dir", "", "Repository root override (default: auto-discover)")

	checkCmd := &cobra.Command{
		Use:   "check",
		Short: "Run the unified contributor verification suite",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			skipTS, _ := cmd.Flags().GetBool("skip-ts")
			skipGo, _ := cmd.Flags().GetBool("skip-go")
			skipTF, _ := cmd.Flags().GetBool("skip-tf")
			return dx.RunCheck(cmd.Context(), dx.CheckOptions{
				Root:   "",
				SkipTS: skipTS,
				SkipGo: skipGo,
				SkipTF: skipTF,
				Stdout: cmd.OutOrStdout(),
				Stderr: cmd.ErrOrStderr(),
			})
		},
	}
	checkCmd.Flags().Bool("skip-ts", false, "Skip TypeScript typechecks and tests")
	checkCmd.Flags().Bool("skip-go", false, "Skip go vet, go test -race and osdi validate")
	checkCmd.Flags().Bool("skip-tf", false, "Skip terraform fmt -check")

	buildCmd := &cobra.Command{
		Use:   "build",
		Short: "Build @osdi/web, @osdi/docs and compile the cli/cmd/osdi binary",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			out, _ := cmd.Flags().GetString("out")
			dir, _ := cmd.Flags().GetString("dir")
			skipDocs, _ := cmd.Flags().GetBool("skip-docs")
			return dx.RunBuild(cmd.Context(), dx.BuildOptions{
				Root:     dir,
				Out:      out,
				SkipDocs: skipDocs,
				Stdout:   cmd.OutOrStdout(),
				Stderr:   cmd.ErrOrStderr(),
			})
		},
	}
	buildCmd.Flags().String("out", "", "Output path for the osdi binary (default: cli/bin/osdi)")
	buildCmd.Flags().String("dir", "", "Repository root override (default: auto-discover)")
	buildCmd.Flags().Bool("skip-docs", false, "Skip building the @osdi/docs static site")

	doctorCmd := &cobra.Command{
		Use:   "doctor",
		Short: "Check local contributor tools and print versions or install hints",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			return dx.RunDoctor(dx.DoctorOptions{Stdout: cmd.OutOrStdout(), Stderr: cmd.ErrOrStderr()})
		},
	}

	releaseBundleCmd := &cobra.Command{
		Use:   "release-bundle",
		Short: "Build a self-contained Cloudflare Terraform release zip into dist/",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			version, _ := cmd.Flags().GetString("version")
			out, _ := cmd.Flags().GetString("out")
			skipBuild, _ := cmd.Flags().GetBool("skip-build")
			workerFile, _ := cmd.Flags().GetString("worker-file")
			dir, _ := cmd.Flags().GetString("dir")
			return dx.RunReleaseBundle(cmd.Context(), dx.ReleaseBundleOptions{
				Root:       dir,
				Version:    version,
				Out:        out,
				SkipBuild:  skipBuild,
				WorkerFile: workerFile,
				Stdout:     cmd.OutOrStdout(),
				Stderr:     cmd.ErrOrStderr(),
			})
		},
	}
	releaseBundleCmd.Flags().String("version", "dev", "Release version (for example v0.1.0)")
	releaseBundleCmd.Flags().String("out", "", "Output zip path (default: dist/osdi-cloudflare-<version>.zip)")
	releaseBundleCmd.Flags().Bool("skip-build", false, "Skip rebuilding @osdi/web and bundling the Worker if already built")
	releaseBundleCmd.Flags().String("worker-file", "", "Use an existing bundled Worker JS file instead of running Wrangler")
	releaseBundleCmd.Flags().String("dir", "", "Repository root override (default: auto-discover)")

	root.AddCommand(codegenCmd, docsGenCmd, checkCmd, buildCmd, doctorCmd, releaseBundleCmd)
	root.SetOut(os.Stdout)
	root.SetErr(os.Stderr)
	return root
}
