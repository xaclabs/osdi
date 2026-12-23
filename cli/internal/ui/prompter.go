package ui

import (
	"context"
	"fmt"
	"io"
	"os"
	"strings"

	"charm.land/huh/v2"
	"charm.land/huh/v2/spinner"
)

// SelectOption describes one choice for a Select or MultiSelect prompt.
type SelectOption struct {
	Label       string
	Value       string
	Description string
}

// FormInput describes one field in a multi-field huh.NewForm.
type FormInput struct {
	Key         string
	Title       string
	Description string
	Placeholder string
	Value       string
	Password    bool
	Validate    func(string) error
}

// Prompter is the interactive form interface used by setup flows. The
// production implementation is backed by charm.land/huh/v2; tests inject a
// deterministic fake.
type Prompter interface {
	Confirm(title, description string, defaultValue bool) (bool, error)
	Input(title, description, placeholder, defaultValue string, password bool, validate func(string) error) (string, error)
	Select(title, description string, options []SelectOption, defaultValue string) (string, error)
	MultiSelect(title, description string, options []SelectOption, defaults []string, validate func([]string) error) ([]string, error)
	FormInputs(title, description string, fields []FormInput) (map[string]string, error)
	Spinner(ctx context.Context, title string, action func(context.Context) error) error
}

// HuhPrompter implements Prompter with charm.land/huh/v2 forms.
type HuhPrompter struct {
	In  io.Reader
	Out io.Writer
}

// NewHuhPrompter returns a huh-backed Prompter bound to the given streams.
func NewHuhPrompter(in io.Reader, out io.Writer) *HuhPrompter {
	if in == nil {
		in = os.Stdin
	}
	if out == nil {
		out = os.Stdout
	}
	return &HuhPrompter{In: in, Out: out}
}

func (p *HuhPrompter) form(groups ...*huh.Group) *huh.Form {
	f := huh.NewForm(groups...).
		WithTheme(OSDITheme()).
		WithInput(p.In).
		WithOutput(p.Out)
	if !IsTTY(p.Out) || !IsTerminalReader(p.In) {
		f = f.WithAccessible(true)
	}
	return f
}

func (p *HuhPrompter) Confirm(title, description string, defaultValue bool) (bool, error) {
	value := defaultValue
	field := huh.NewConfirm().
		Title(title).
		Description(description).
		Affirmative("Continue").
		Negative("Cancel").
		Value(&value)
	if err := p.form(huh.NewGroup(field)).Run(); err != nil {
		return false, err
	}
	return value, nil
}

func (p *HuhPrompter) Input(title, description, placeholder, defaultValue string, password bool, validate func(string) error) (string, error) {
	value := defaultValue
	field := huh.NewInput().
		Title(title).
		Description(description).
		Placeholder(placeholder).
		Value(&value)
	if password {
		field = field.EchoMode(huh.EchoModePassword)
	}
	if validate != nil {
		field = field.Validate(validate)
	}
	if err := p.form(huh.NewGroup(field)).Run(); err != nil {
		return "", err
	}
	return strings.TrimSpace(value), nil
}

func (p *HuhPrompter) Select(title, description string, options []SelectOption, defaultValue string) (string, error) {
	value := defaultValue
	huhOptions := make([]huh.Option[string], 0, len(options))
	foundDefault := false
	for _, opt := range options {
		label := opt.Label
		if opt.Description != "" {
			label = label + " — " + opt.Description
		}
		if opt.Value == defaultValue {
			foundDefault = true
		}
		huhOptions = append(huhOptions, huh.NewOption(label, opt.Value))
	}
	field := huh.NewSelect[string]().
		Title(title).
		Description(description).
		Options(huhOptions...).
		Value(&value)
	if !foundDefault && len(options) > 0 {
		value = options[0].Value
	}
	if err := p.form(huh.NewGroup(field)).Run(); err != nil {
		return "", err
	}
	return value, nil
}

func (p *HuhPrompter) MultiSelect(title, description string, options []SelectOption, defaults []string, validate func([]string) error) ([]string, error) {
	selected := map[string]bool{}
	for _, d := range defaults {
		selected[d] = true
	}
	huhOptions := make([]huh.Option[string], 0, len(options))
	for _, opt := range options {
		label := opt.Label
		if opt.Description != "" {
			label = label + " — " + opt.Description
		}
		huhOptions = append(huhOptions, huh.NewOption(label, opt.Value).Selected(selected[opt.Value]))
	}
	values := make([]string, 0, len(defaults))
	field := huh.NewMultiSelect[string]().
		Title(title).
		Description(description).
		Options(huhOptions...).
		Value(&values)
	if validate != nil {
		field = field.Validate(validate)
	}
	if err := p.form(huh.NewGroup(field)).Run(); err != nil {
		return nil, err
	}
	return values, nil
}

func (p *HuhPrompter) FormInputs(title, description string, fields []FormInput) (map[string]string, error) {
	values := make([]string, len(fields))
	huhFields := make([]huh.Field, 0, len(fields))
	for i, spec := range fields {
		values[i] = spec.Value
		field := huh.NewInput().
			Key(spec.Key).
			Title(spec.Title).
			Description(spec.Description).
			Placeholder(spec.Placeholder).
			Value(&values[i])
		if spec.Password {
			field = field.EchoMode(huh.EchoModePassword)
		}
		if spec.Validate != nil {
			field = field.Validate(spec.Validate)
		}
		huhFields = append(huhFields, field)
	}
	group := huh.NewGroup(huhFields...).Title(title).Description(description)
	if err := p.form(group).Run(); err != nil {
		return nil, err
	}
	result := make(map[string]string, len(fields))
	for i, spec := range fields {
		result[spec.Key] = strings.TrimSpace(values[i])
	}
	return result, nil
}

func (p *HuhPrompter) Spinner(ctx context.Context, title string, action func(context.Context) error) error {
	if action == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if !IsTTY(p.Out) || !IsTerminalReader(p.In) {
		if strings.TrimSpace(title) != "" {
			_, _ = fmt.Fprintln(p.Out, title)
		}
		return action(ctx)
	}
	s := spinner.New().
		Type(spinner.Globe).
		Title(title).
		WithTheme(OSDISpinnerTheme()).
		WithOutput(p.Out).
		WithInput(p.In).
		Context(ctx).
		ActionWithErr(action)
	return s.Run()
}
