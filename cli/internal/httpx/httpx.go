// Package httpx provides small shared HTTP helpers used by the operations
// and diagnostics code paths.
package httpx

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"time"
)

// Request describes one outbound HTTP request.
type Request struct {
	Method  string
	URL     string
	Body    []byte
	Headers map[string]string
	Client  *http.Client
	MaxRead int64
}

// Response is a fully-read HTTP response.
type Response struct {
	Status int
	Header http.Header
	Body   []byte
}

// Do executes req and returns the response body regardless of status code.
func Do(ctx context.Context, req Request) (*Response, error) {
	client := req.Client
	if client == nil {
		client = &http.Client{Timeout: 60 * time.Second}
	}
	var body io.Reader
	if req.Body != nil {
		body = bytes.NewReader(req.Body)
	}
	httpReq, err := http.NewRequestWithContext(ctx, req.Method, req.URL, body)
	if err != nil {
		return nil, err
	}
	for k, v := range req.Headers {
		httpReq.Header.Set(k, v)
	}
	if httpReq.Header.Get("User-Agent") == "" {
		httpReq.Header.Set("User-Agent", "osdi-cli")
	}
	resp, err := client.Do(httpReq)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	limit := req.MaxRead
	if limit <= 0 {
		limit = 4 << 20
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit))
	if err != nil {
		return nil, err
	}
	return &Response{Status: resp.StatusCode, Header: resp.Header, Body: data}, nil
}

// StatusError returns a standardized non-2xx error string body snippet.
func StatusError(prefix string, status int, body []byte) error {
	msg := string(bytes.TrimSpace(body))
	if len(msg) > 400 {
		msg = msg[:400]
	}
	return fmt.Errorf("%s (%d): %s", prefix, status, msg)
}
