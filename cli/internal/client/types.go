package client

// The wire types for the OSDI public API live in gen_types.go and are
// generated deterministically from spec/openapi.json by `dx codegen`.

// AllLinks returns outbound links followed by inbound links for a context
// bundle. The API separates them; most renderers want a flat list.
func (r *ContextResponse) AllLinks() []ThreadLink {
	if r == nil {
		return nil
	}
	out := make([]ThreadLink, 0, len(r.Links.Outbound)+len(r.Links.Inbound))
	out = append(out, r.Links.Outbound...)
	out = append(out, r.Links.Inbound...)
	return out
}
