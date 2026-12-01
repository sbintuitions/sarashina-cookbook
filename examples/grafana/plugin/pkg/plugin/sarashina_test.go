package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSarashinaChatUsesOpenAIContractAndSanitizesMessage(t *testing.T) {
	var payload map[string]any
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer secret" {
			t.Errorf("bad request: %s %v", r.URL.Path, r.Header)
		}
		body, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(body, &payload); err != nil {
			t.Error(err)
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"ok","reasoning":"private","tool_calls":[]}}]}`))
	}))
	defer upstream.Close()
	client := &SarashinaClient{Endpoint: upstream.URL + "/v1", APIKey: "secret", Model: "model-x", HTTPClient: upstream.Client()}
	message, err := client.Chat(context.Background(), []Message{{Role: "user", Content: stringPtr("q")}}, toolDefinitions(), "required")
	if err != nil {
		t.Fatal(err)
	}
	if message.Content == nil || *message.Content != "ok" {
		t.Fatalf("message: %+v", message)
	}
	if payload["model"] != "model-x" || payload["reasoning_effort"] != "low" || payload["tool_choice"] != "required" || payload["max_completion_tokens"] != float64(4096) {
		t.Fatalf("payload: %#v", payload)
	}
	if _, found := payload["max_tokens"]; found {
		t.Fatal("legacy max_tokens sent")
	}
	if _, found := payload["tools"]; !found {
		t.Fatal("tools missing")
	}
	if _, found := payload["reasoning"]; found {
		t.Fatal("unexpected request reasoning")
	}
	encoded, _ := json.Marshal(message)
	if string(encoded) != `{"role":"assistant","content":"ok","tool_calls":[]}` {
		t.Fatalf("unsanitized message: %s", encoded)
	}
}

func TestSarashinaChatNormalizesUpstreamErrors(t *testing.T) {
	for _, tc := range []struct {
		upstream, want int
		category       string
	}{{401, 400, ""}, {429, 429, "rate_limit"}, {500, 502, "upstream_unavailable"}, {503, 503, "upstream_unavailable"}, {504, 504, "timeout"}} {
		t.Run(http.StatusText(tc.upstream), func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Retry-After", "0")
				w.WriteHeader(tc.upstream)
				_, _ = w.Write([]byte(`secret body`))
			}))
			defer upstream.Close()
			client := &SarashinaClient{Endpoint: upstream.URL, APIKey: "secret", Model: "m", HTTPClient: upstream.Client()}
			_, err := client.Chat(context.Background(), nil, nil, "")
			var public *PublicError
			if !errors.As(err, &public) || public.Status != tc.want || public.Category != tc.category {
				t.Fatalf("error=%T %#v", err, err)
			}
			if strings.Contains(err.Error(), "secret body") {
				t.Fatalf("secret leaked: %v", err)
			}
		})
	}
}

func TestSarashinaChatRetriesRateLimit(t *testing.T) {
	calls := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if calls < 3 {
			w.Header().Set("Retry-After", "0")
			w.WriteHeader(429)
			return
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"done"}}]}`))
	}))
	defer upstream.Close()
	client := &SarashinaClient{Endpoint: upstream.URL, APIKey: "k", Model: "m", HTTPClient: upstream.Client()}
	if _, err := client.Chat(context.Background(), nil, nil, ""); err != nil || calls != 3 {
		t.Fatalf("calls=%d err=%v", calls, err)
	}
}
