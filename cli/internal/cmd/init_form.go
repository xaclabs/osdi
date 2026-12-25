package cmd

import (
	"fmt"
	"io"
	"strings"

	"charm.land/huh/v2"

	"github.com/xaclabs/osdi/cli/internal/ops"
	"github.com/xaclabs/osdi/cli/internal/ui"
)

func runInitHuhForm(in io.Reader, out io.Writer, opts *ops.InitOptions, orgSpecified bool) error {
	deploy := opts.Deploy
	if deploy == "" {
		deploy = "none"
	}
	org := opts.Org
	displayName := opts.DisplayName
	website := opts.Website
	domain := opts.Domain
	endpoint := opts.Endpoint
	explicitEndpoint := strings.TrimSpace(opts.Endpoint) != ""
	guildID := opts.DiscordGuildID
	channelID := opts.DiscordChannelID

	if orgSpecified && strings.TrimSpace(org) != "" {
		if displayName == "" {
			displayName = org
		}
		if website == "" {
			website = "https://github.com/" + org
		}
	}
	if deploy == "cloudflare" && domain == "" && strings.TrimSpace(org) != "" {
		domain = "contrib." + org + ".dev"
	}
	if deploy == "none" && endpoint == "" && strings.TrimSpace(org) != "" {
		endpoint = "https://" + strings.TrimSpace(org) + ".osdi.cloud"
	}

	orgField := huh.NewInput().
		Title("GitHub organization").
		Description("Lowercase GitHub organization login.").
		Placeholder("acme-core").
		Value(&org).
		Validate(func(v string) error {
			v = strings.ToLower(strings.TrimSpace(v))
			if v == "" {
				return fmt.Errorf("organization is required")
			}
			if !ops.ValidOrgName(v) {
				return fmt.Errorf("invalid GitHub organization name")
			}
			return nil
		})

	detailFields := make([]huh.Field, 0, 3)
	if !orgSpecified {
		detailFields = append(detailFields, orgField)
	}
	detailFields = append(detailFields,
		huh.NewInput().
			Title("Display name").
			Description("Shown in the OSDI UI and metadata.").
			Placeholder("Defaults to the organization name").
			Value(&displayName),
		huh.NewInput().
			Title("Website").
			Description("Organization website URL.").
			Placeholder("https://github.com/<org>").
			Value(&website),
	)

	groups := []*huh.Group{
		huh.NewGroup(
			huh.NewSelect[string]().
				Title("How do you want to use OSDI?").
				Description("Generates only public, git-committable files. OSDI Cloud needs zero secrets; self-hosted credentials live in `osdi setup`.").
				Options(
					huh.NewOption("OSDI Cloud / existing hub (YAML only)", "none"),
					huh.NewOption("Self-hosted (Cloudflare)", "cloudflare"),
				).
				Value(&deploy),
		),
		huh.NewGroup(detailFields...).Title("Public organization profile"),
		huh.NewGroup(
			huh.NewInput().
				Title("Custom domain").
				Description("Bare hostname served by the Cloudflare Worker (no scheme).").
				Placeholder("contrib.<org>.dev").
				Value(&domain),
		).WithHideFunc(func() bool { return deploy != "cloudflare" }),
		huh.NewGroup(
			huh.NewInput().
				Title("OSDI endpoint URL").
				Description("Public URL of your OSDI Cloud hub or existing OSDI server.").
				Placeholder("https://<org>.osdi.cloud").
				Value(&endpoint),
		).WithHideFunc(func() bool { return deploy != "none" }),
		huh.NewGroup(
			huh.NewInput().
				Title("Discord Guild ID (optional)").
				Placeholder("123456789012345678").
				Value(&guildID),
			huh.NewInput().
				Title("Discord Channel ID (optional)").
				Description("Written to sources.yaml only when a Guild ID is set.").
				Placeholder("234567890123456789").
				Value(&channelID),
		).Title("Discord sources (optional)"),
	}

	form := huh.NewForm(groups...).
		WithTheme(ui.OSDITheme()).
		WithInput(in).
		WithOutput(out)
	if err := form.Run(); err != nil {
		return err
	}

	opts.Deploy = strings.ToLower(strings.TrimSpace(deploy))
	if opts.Deploy == "" {
		opts.Deploy = "none"
	}
	opts.Org = strings.ToLower(strings.TrimSpace(org))
	opts.DisplayName = strings.TrimSpace(displayName)
	opts.Website = strings.TrimSpace(website)
	opts.Domain = strings.ToLower(strings.TrimSpace(domain))
	opts.Endpoint = strings.TrimSpace(endpoint)
	opts.DiscordGuildID = strings.TrimSpace(guildID)
	opts.DiscordChannelID = strings.TrimSpace(channelID)
	if opts.DiscordGuildID == "" {
		opts.DiscordChannelID = ""
	}
	if opts.Deploy == "cloudflare" {
		if opts.Domain == "" && opts.Org != "" {
			opts.Domain = "contrib." + opts.Org + ".dev"
		}
		if !explicitEndpoint && opts.Domain != "" {
			opts.Endpoint = "https://" + opts.Domain
		}
	} else {
		opts.Domain = ""
		opts.Backend = ""
		if opts.Endpoint == "" && opts.Org != "" {
			opts.Endpoint = "https://" + opts.Org + ".osdi.cloud"
		}
	}
	if opts.OSDIVersion == "" {
		opts.OSDIVersion = ops.DefaultOSDIVersion()
	}
	return nil
}
