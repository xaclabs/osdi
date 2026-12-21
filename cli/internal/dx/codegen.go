// Package dx implements the internal developer-experience workflows for the
// OSDI repository (OpenAPI codegen, repository checks, builds and doctor).
package dx

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"go/format"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
)

// CodegenOptions controls RunCodegen.
type CodegenOptions struct {
	Root       string
	Check      bool
	SkipExport bool
	Stdout     io.Writer
	Stderr     io.Writer
	// RunCommand is an injectable command runner (used by tests). When nil
	// commands are executed with exec.CommandContext.
	RunCommand func(ctx context.Context, dir, name string, args ...string) error
}

// FindRepoRoot walks up from start until it finds the repository root
// (identified by pnpm-workspace.yaml and/or spec/openapi.json).
func FindRepoRoot(start string) (string, error) {
	if strings.TrimSpace(start) == "" {
		wd, err := os.Getwd()
		if err != nil {
			return "", err
		}
		start = wd
	}
	abs, err := filepath.Abs(start)
	if err != nil {
		return "", err
	}
	if info, err := os.Stat(abs); err == nil && !info.IsDir() {
		abs = filepath.Dir(abs)
	}
	var candidate string
	for {
		hasWorkspace := fileExists(filepath.Join(abs, "pnpm-workspace.yaml"))
		hasSpec := fileExists(filepath.Join(abs, "spec", "openapi.json"))
		if hasWorkspace && hasSpec {
			return abs, nil
		}
		if candidate == "" && (hasWorkspace || hasSpec) {
			candidate = abs
		}
		parent := filepath.Dir(abs)
		if parent == abs {
			break
		}
		abs = parent
	}
	if candidate != "" {
		return candidate, nil
	}
	return "", fmt.Errorf("repository root not found from %q (looking for pnpm-workspace.yaml or spec/openapi.json)", start)
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

// ResolvePNPM locates a working pnpm binary. It checks PATH first and then the
// mise pnpm installs under ~/.local/share/mise/installs/pnpm/*/pnpm.
func ResolvePNPM() (string, error) {
	if path, err := exec.LookPath("pnpm"); err == nil && path != "" {
		if pnpmWorks(path) {
			return path, nil
		}
	}
	home, err := os.UserHomeDir()
	if err == nil && home != "" {
		matches, _ := filepath.Glob(filepath.Join(home, ".local", "share", "mise", "installs", "pnpm", "*", "pnpm"))
		sort.Sort(sort.Reverse(sort.StringSlice(matches)))
		for _, candidate := range matches {
			info, err := os.Stat(candidate)
			if err != nil || info.IsDir() || info.Mode()&0o111 == 0 {
				continue
			}
			if pnpmWorks(candidate) {
				return candidate, nil
			}
		}
		// Fall back to any existing candidate even if --version did not work.
		for _, candidate := range matches {
			if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
				return candidate, nil
			}
		}
	}
	if path, err := exec.LookPath("pnpm"); err == nil && path != "" {
		return path, nil
	}
	return "", fmt.Errorf("pnpm not found in PATH or ~/.local/share/mise/installs/pnpm/*/pnpm")
}

func pnpmWorks(path string) bool {
	cmd := exec.Command(path, "--version")
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard
	return cmd.Run() == nil
}

// RunCodegen optionally exports the OpenAPI spec from the server, then
// generates cli/internal/client/gen_types.go. In check mode it fails if the
// generated types (or exported spec) differ from what is on disk.
func RunCodegen(ctx context.Context, opts CodegenOptions) error {
	out := opts.Stdout
	if out == nil {
		out = os.Stdout
	}
	errOut := opts.Stderr
	if errOut == nil {
		errOut = os.Stderr
	}
	root := opts.Root
	if strings.TrimSpace(root) == "" {
		wd, err := os.Getwd()
		if err != nil {
			return err
		}
		root = wd
	}
	root, err := FindRepoRoot(root)
	if err != nil {
		return err
	}
	specPath := filepath.Join(root, "spec", "openapi.json")
	genPath := filepath.Join(root, "cli", "internal", "client", "gen_types.go")

	runCmd := opts.RunCommand
	if runCmd == nil {
		runCmd = func(ctx context.Context, dir, name string, args ...string) error {
			cmd := exec.CommandContext(ctx, name, args...)
			cmd.Dir = dir
			cmd.Stdout = out
			cmd.Stderr = errOut
			return cmd.Run()
		}
	}

	var specDrift bool
	if !opts.SkipExport {
		oldSpec, _ := os.ReadFile(specPath)
		pnpm, err := ResolvePNPM()
		if err != nil {
			return err
		}
		if _, err := fmt.Fprintf(out, "Exporting OpenAPI spec: pnpm --filter @osdi/server exec tsx scripts/export-openapi.ts\n"); err != nil {
			return err
		}
		if err := runCmd(ctx, root, pnpm, "--filter", "@osdi/server", "exec", "tsx", "scripts/export-openapi.ts"); err != nil {
			return fmt.Errorf("export OpenAPI spec: %w", err)
		}
		newSpec, err := os.ReadFile(specPath)
		if err != nil {
			return fmt.Errorf("read %s: %w", specPath, err)
		}
		if !bytes.Equal(oldSpec, newSpec) {
			specDrift = true
		}
	}

	spec, err := os.ReadFile(specPath)
	if err != nil {
		return fmt.Errorf("read %s: %w", specPath, err)
	}
	generated, err := GenerateTypes(spec)
	if err != nil {
		return err
	}

	var problems []string
	if specDrift {
		problems = append(problems, "spec/openapi.json is out of sync with `pnpm --filter @osdi/server exec tsx scripts/export-openapi.ts`")
	}
	current, _ := os.ReadFile(genPath)
	genDrift := !bytes.Equal(current, generated)

	if opts.Check {
		if genDrift {
			problems = append(problems, "cli/internal/client/gen_types.go is out of sync with spec/openapi.json")
		}
		if len(problems) > 0 {
			for _, p := range problems {
				if _, err := fmt.Fprintf(errOut, "drift: %s\n", p); err != nil {
					return err
				}
			}
			return fmt.Errorf("OpenAPI codegen drift detected: %s; run `mise run codegen` (or `go -C cli run ./cmd/dx codegen`) to regenerate", strings.Join(problems, "; "))
		}
		if _, err := fmt.Fprintf(out, "OpenAPI codegen is up to date (%s).\n", filepath.ToSlash(filepath.Join("cli", "internal", "client", "gen_types.go"))); err != nil {
			return err
		}
		return nil
	}

	if genDrift {
		if err := os.MkdirAll(filepath.Dir(genPath), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(genPath, generated, 0o644); err != nil {
			return err
		}
		if _, err := fmt.Fprintf(out, "Generated %s\n", filepath.ToSlash(filepath.Join("cli", "internal", "client", "gen_types.go"))); err != nil {
			return err
		}
	} else {
		if _, err := fmt.Fprintf(out, "OpenAPI codegen is already up to date.\n"); err != nil {
			return err
		}
	}
	return nil
}

// GenerateTypes deterministically generates Go types for every schema under
// components.schemas in an OpenAPI 3.1 document.
func GenerateTypes(specJSON []byte) ([]byte, error) {
	var doc struct {
		Components struct {
			Schemas map[string]map[string]any `json:"schemas"`
		} `json:"components"`
	}
	if err := json.Unmarshal(specJSON, &doc); err != nil {
		return nil, fmt.Errorf("parse OpenAPI spec: %w", err)
	}
	if len(doc.Components.Schemas) == 0 {
		return nil, fmt.Errorf("OpenAPI spec has no components.schemas")
	}
	names := make([]string, 0, len(doc.Components.Schemas))
	for name := range doc.Components.Schemas {
		names = append(names, name)
	}
	sort.Strings(names)

	var buf bytes.Buffer
	buf.WriteString("// Code generated by cmd/dx codegen; DO NOT EDIT.\n\n")
	buf.WriteString("package client\n\n")
	for _, name := range names {
		schema := doc.Components.Schemas[name]
		renderNamedType(&buf, name, schema, doc.Components.Schemas)
		buf.WriteString("\n")
	}
	formatted, err := format.Source(buf.Bytes())
	if err != nil {
		return nil, fmt.Errorf("format generated Go code: %w", err)
	}
	return formatted, nil
}

func renderNamedType(buf *bytes.Buffer, name string, schema map[string]any, schemas map[string]map[string]any) {
	schema = mergeAllOf(schema, schemas)
	if isObjectWithProperties(schema) || schemaIsTopLevelStruct(schema, schemas) {
		fmt.Fprintf(buf, "type %s struct {\n", name)
		renderStructFields(buf, schema, schemas, "  ", map[string]bool{})
		buf.WriteString("}\n")
		return
	}
	fmt.Fprintf(buf, "type %s %s\n", name, goType(schema, schemas, "", map[string]bool{}))
}

func schemaIsTopLevelStruct(schema map[string]any, schemas map[string]map[string]any) bool {
	merged := mergeAllOf(schema, schemas)
	return isObjectWithProperties(merged)
}

func isObjectWithProperties(schema map[string]any) bool {
	if schema == nil {
		return false
	}
	if _, ok := schema["properties"]; ok {
		return true
	}
	return false
}

func renderStructFields(buf *bytes.Buffer, schema map[string]any, schemas map[string]map[string]any, indent string, seen map[string]bool) {
	props, _ := schema["properties"].(map[string]any)
	required := requiredSet(schema["required"])
	names := make([]string, 0, len(props))
	for name := range props {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, propName := range names {
		propSchema, _ := props[propName].(map[string]any)
		fieldName := goFieldName(propName)
		fieldType := goType(propSchema, schemas, indent, seen)
		tag := propName
		if !required[propName] {
			tag += ",omitempty"
		}
		fmt.Fprintf(buf, "%s%s %s `json:\"%s\"`\n", indent, fieldName, fieldType, tag)
	}
}

func requiredSet(v any) map[string]bool {
	out := map[string]bool{}
	if arr, ok := v.([]any); ok {
		for _, item := range arr {
			if s, ok := item.(string); ok {
				out[s] = true
			}
		}
	}
	return out
}

func mergeAllOf(schema map[string]any, schemas map[string]map[string]any) map[string]any {
	rawAll, ok := schema["allOf"].([]any)
	if !ok || len(rawAll) == 0 {
		return schema
	}
	merged := map[string]any{}
	props := map[string]any{}
	var required []any
	for _, item := range rawAll {
		part, _ := item.(map[string]any)
		part = resolveRef(part, schemas)
		part = mergeAllOf(part, schemas)
		if pp, ok := part["properties"].(map[string]any); ok {
			for k, v := range pp {
				props[k] = v
			}
		}
		if req, ok := part["required"].([]any); ok {
			required = append(required, req...)
		}
		for k, v := range part {
			if k == "properties" || k == "required" || k == "allOf" {
				continue
			}
			if _, exists := merged[k]; !exists {
				merged[k] = v
			}
		}
	}
	if len(props) > 0 {
		merged["properties"] = props
		merged["type"] = "object"
	}
	if len(required) > 0 {
		merged["required"] = required
	}
	// Preserve any properties directly alongside allOf.
	if direct, ok := schema["properties"].(map[string]any); ok {
		for k, v := range direct {
			props[k] = v
		}
		merged["properties"] = props
		merged["type"] = "object"
	}
	return merged
}

func resolveRef(schema map[string]any, schemas map[string]map[string]any) map[string]any {
	if schema == nil {
		return nil
	}
	ref, ok := schema["$ref"].(string)
	if !ok || ref == "" {
		return schema
	}
	const prefix = "#/components/schemas/"
	if strings.HasPrefix(ref, prefix) {
		name := strings.TrimPrefix(ref, prefix)
		if target, ok := schemas[name]; ok {
			return target
		}
	}
	return schema
}

func goType(raw map[string]any, schemas map[string]map[string]any, indent string, seen map[string]bool) string {
	if raw == nil {
		return "any"
	}
	if ref, ok := raw["$ref"].(string); ok && ref != "" {
		const prefix = "#/components/schemas/"
		if strings.HasPrefix(ref, prefix) {
			return strings.TrimPrefix(ref, prefix)
		}
	}
	if _, hasAllOf := raw["allOf"]; hasAllOf {
		raw = mergeAllOf(raw, schemas)
	}
	types := schemaTypes(raw)
	nullable := false
	baseType := ""
	for _, t := range types {
		if t == "null" {
			nullable = true
			continue
		}
		if baseType == "" {
			baseType = t
		}
	}
	var out string
	switch baseType {
	case "string":
		out = "string"
	case "integer":
		out = "int64"
	case "number":
		out = "float64"
	case "boolean":
		out = "bool"
	case "array":
		itemSchema, _ := raw["items"].(map[string]any)
		out = "[]" + goType(itemSchema, schemas, indent, seen)
	case "object", "":
		if props, ok := raw["properties"].(map[string]any); ok {
			var b strings.Builder
			b.WriteString("struct {\n")
			renderStructFieldsTo(&b, props, raw["required"], schemas, indent+"  ", seen)
			b.WriteString(indent + "}")
			out = b.String()
		} else if additional, ok := raw["additionalProperties"]; ok {
			switch ap := additional.(type) {
			case bool:
				if ap {
					out = "map[string]any"
				} else {
					out = "any"
				}
			case map[string]any:
				if len(ap) == 0 {
					out = "map[string]any"
				} else {
					out = "map[string]" + goType(ap, schemas, indent, seen)
				}
			default:
				out = "map[string]any"
			}
		} else {
			out = "any"
		}
	default:
		out = "any"
	}
	if nullable && out != "any" {
		return "*" + out
	}
	return out
}

func renderStructFieldsTo(b *strings.Builder, props map[string]any, requiredRaw any, schemas map[string]map[string]any, indent string, seen map[string]bool) {
	required := requiredSet(requiredRaw)
	names := make([]string, 0, len(props))
	for name := range props {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, propName := range names {
		propSchema, _ := props[propName].(map[string]any)
		fieldName := goFieldName(propName)
		fieldType := goType(propSchema, schemas, indent, seen)
		tag := propName
		if !required[propName] {
			tag += ",omitempty"
		}
		fmt.Fprintf(b, "%s%s %s `json:\"%s\"`\n", indent, fieldName, fieldType, tag)
	}
}

func schemaTypes(schema map[string]any) []string {
	switch t := schema["type"].(type) {
	case string:
		return []string{t}
	case []any:
		out := make([]string, 0, len(t))
		for _, item := range t {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
		return out
	default:
		if _, ok := schema["properties"]; ok {
			return []string{"object"}
		}
		if _, ok := schema["items"]; ok {
			return []string{"array"}
		}
		if _, ok := schema["additionalProperties"]; ok {
			return []string{"object"}
		}
		return nil
	}
}

var initialisms = map[string]string{
	"id":     "ID",
	"ids":    "IDs",
	"url":    "URL",
	"urls":   "URLs",
	"uri":    "URI",
	"uris":   "URIs",
	"sha":    "SHA",
	"api":    "API",
	"http":   "HTTP",
	"https":  "HTTPS",
	"json":   "JSON",
	"sql":    "SQL",
	"pr":     "PR",
	"prs":    "PRs",
	"ttfr":   "TTFR",
	"ms":     "MS",
	"d1":     "D1",
	"jwk":    "JWK",
	"jwt":    "JWT",
	"svg":    "SVG",
	"html":   "HTML",
	"osdi":   "OSDI",
	"github": "GitHub",
}

func goFieldName(raw string) string {
	parts := strings.FieldsFunc(raw, func(r rune) bool {
		return r == '_' || r == '-' || r == '.' || r == ' '
	})
	var b strings.Builder
	for _, part := range parts {
		if part == "" {
			continue
		}
		lower := strings.ToLower(part)
		if init, ok := initialisms[lower]; ok {
			b.WriteString(init)
			continue
		}
		b.WriteString(strings.ToUpper(part[:1]) + part[1:])
	}
	if b.Len() == 0 {
		return "Field"
	}
	name := b.String()
	if r := name[0]; r >= '0' && r <= '9' {
		name = "F" + name
	}
	return name
}
