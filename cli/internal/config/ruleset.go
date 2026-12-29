package config

import (
	"reflect"
	"sort"
	"strings"
)

// DefaultRulesetInclude is the ref include default for branch rulesets when
// include is omitted.
var DefaultRulesetInclude = []string{"~DEFAULT_BRANCH"}

var canonicalActorTypes = map[string]string{
	"repositoryrole":    "RepositoryRole",
	"team":              "Team",
	"integration":       "Integration",
	"organizationadmin": "OrganizationAdmin",
}

// CanonicalRulesetActorType returns the canonical GitHub actor_type spelling
// for a recognised value, or the trimmed input when unrecognised.
func CanonicalRulesetActorType(value string) string {
	trimmed := strings.TrimSpace(value)
	if canonical, ok := canonicalActorTypes[strings.ToLower(trimmed)]; ok {
		return canonical
	}
	return trimmed
}

// IsValidRulesetActorType reports whether value is one of GitHub's supported
// ruleset bypass actor types.
func IsValidRulesetActorType(value string) bool {
	_, ok := canonicalActorTypes[strings.ToLower(strings.TrimSpace(value))]
	return ok
}

func canonicalStringList(in []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, value := range in {
		value = strings.TrimSpace(value)
		if value == "" || seen[value] {
			continue
		}
		seen[value] = true
		out = append(out, value)
	}
	sort.Strings(out)
	return out
}

// CanonicalizeRepoRuleset normalizes a ruleset deterministically. It is used
// for both compiled IR and live GitHub API state so equality comparisons are
// stable regardless of field/list ordering.
func CanonicalizeRepoRuleset(rs RepoRuleset) RepoRuleset {
	rs.Name = strings.TrimSpace(rs.Name)
	rs.Target = strings.ToLower(strings.TrimSpace(rs.Target))
	if rs.Target == "" {
		rs.Target = "branch"
	}
	rs.Enforcement = strings.ToLower(strings.TrimSpace(rs.Enforcement))
	if rs.Enforcement == "" {
		rs.Enforcement = "active"
	}
	rs.Include = canonicalStringList(rs.Include)
	rs.Exclude = canonicalStringList(rs.Exclude)

	actors := make([]RulesetBypassActor, 0, len(rs.BypassActors))
	for _, actor := range rs.BypassActors {
		actor.ActorType = CanonicalRulesetActorType(actor.ActorType)
		actor.BypassMode = strings.ToLower(strings.TrimSpace(actor.BypassMode))
		if actor.BypassMode == "" {
			actor.BypassMode = "always"
		}
		actors = append(actors, actor)
	}
	sort.SliceStable(actors, func(i, j int) bool {
		if actors[i].ActorType != actors[j].ActorType {
			return actors[i].ActorType < actors[j].ActorType
		}
		if actors[i].ActorID != actors[j].ActorID {
			return actors[i].ActorID < actors[j].ActorID
		}
		return actors[i].BypassMode < actors[j].BypassMode
	})
	rs.BypassActors = actors

	if rs.Rules.PullRequest != nil {
		pr := *rs.Rules.PullRequest
		rs.Rules.PullRequest = &pr
	}
	if rs.Rules.RequiredStatusChecks != nil {
		sc := *rs.Rules.RequiredStatusChecks
		sc.Checks = canonicalStringList(sc.Checks)
		rs.Rules.RequiredStatusChecks = &sc
	}
	return rs
}

// EqualRepoRulesets reports whether two rulesets are canonically identical.
func EqualRepoRulesets(a, b RepoRuleset) bool {
	return reflect.DeepEqual(CanonicalizeRepoRuleset(a), CanonicalizeRepoRuleset(b))
}

// RulesetReviewCount returns the required approving review count, treating a
// missing pull_request rule as zero.
func RulesetReviewCount(rs RepoRuleset) int {
	if rs.Rules.PullRequest == nil {
		return 0
	}
	return rs.Rules.PullRequest.RequiredApprovingReviewCount
}

// RulesetEnforcementRank orders enforcement strength from weakest to strongest.
func RulesetEnforcementRank(enforcement string) int {
	switch strings.ToLower(strings.TrimSpace(enforcement)) {
	case "active":
		return 2
	case "evaluate":
		return 1
	default:
		return 0
	}
}

// RulesetIncludeDefault returns the default include patterns for a target.
func RulesetIncludeDefault(target string) []string {
	if strings.EqualFold(strings.TrimSpace(target), "tag") {
		return []string{}
	}
	return append([]string{}, DefaultRulesetInclude...)
}
