package plugin

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

func handlerApp(model modelClient, tools toolExecutor) *App {
	return &App{config: Config{PrometheusURL: "http://prom", SarashinaEndpoint: "http://model", Model: "m", APIKey: "k"}, model: model, prometheus: tools, slots: make(chan struct{}, 2)}
}
func performResource(app *App, method, path, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req = req.WithContext(backend.WithUser(req.Context(), &backend.User{Role: "Editor"}))
	w := httptest.NewRecorder()
	app.resourceHandler().ServeHTTP(w, req)
	return w
}

func TestChatJSONMatchesLegacyContract(t *testing.T) {
	model := &fakeModel{responses: []Message{call("query", `{"query":"up"}`), final("CPUは10%です 実行したPromQL: up")}}
	app := handlerApp(model, &fakeTools{})
	w := performResource(app, http.MethodPost, "/chat", `{"question":" 状態 ","history":[]}`)
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("response: %d %v %s", w.Code, w.Header(), w.Body)
	}
	var payload map[string]any
	if json.Unmarshal(w.Body.Bytes(), &payload) != nil {
		t.Fatal(w.Body.String())
	}
	for _, key := range []string{"answer", "queries", "evidence", "elapsed_seconds", "history"} {
		if _, ok := payload[key]; !ok {
			t.Errorf("missing %s: %#v", key, payload)
		}
	}
	queries := payload["queries"].([]any)
	query := queries[0].(map[string]any)
	if query["expr"] != "up" || !strings.Contains(query["url"].(string), "/explore?schemaVersion=1&panes=") || strings.Contains(query["url"].(string), "localhost") {
		t.Fatalf("queries: %#v", queries)
	}
	if query["observed_at"] == nil || query["observed_at"] == "" {
		t.Fatalf("observation time missing: %#v", query)
	}
	history := payload["history"].([]any)
	if len(history) != 2 || history[0].(map[string]any)["content"] != "状態" {
		t.Fatalf("history: %#v", history)
	}
	if len(payload["evidence"].([]any)) != 2 {
		t.Fatalf("evidence: %#v", payload["evidence"])
	}
	if *model.messages[0][len(model.messages[0])-1].Content != "状態" {
		t.Fatal("question not trimmed")
	}
}

func TestChatJSONUsesConfiguredExploreDatasource(t *testing.T) {
	model := &fakeModel{responses: []Message{call("query", `{"query":"up"}`), final("up は1です 実行したPromQL: up")}}
	app := handlerApp(model, &fakeTools{})
	app.config.PrometheusDatasourceUID = "custom-uid"
	w := performResource(app, http.MethodPost, "/chat", `{"question":"状態"}`)
	var payload struct {
		Queries []Query `json:"queries"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if w.Code != 200 || len(payload.Queries) != 1 || !strings.Contains(payload.Queries[0].URL, "custom-uid") {
		t.Fatalf("status=%d queries=%#v body=%s", w.Code, payload.Queries, w.Body)
	}
}

func TestChatValidatesBodyHistoryAndLimitBeforeModel(t *testing.T) {
	for _, tc := range []struct{ name, body, want string }{
		{"empty", `{"question":" "}`, "質問を入力"},
		{"json", `[1]`, "JSON が不正"},
		{"history type", `{"question":"q","history":["bad"]}`, "会話履歴"},
		{"history extra field", `{"question":"q","history":[{"role":"user","content":"x","name":"bad"}]}`, "会話履歴"},
		{"history too long", `{"question":"q","history":[` + strings.TrimSuffix(strings.Repeat(`{"role":"user","content":"x"},`, 17), ",") + `]}`, "会話履歴"},
		{"dashboard type", `{"question":"q","dashboard_uid":3}`, "dashboard_uid"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			model := &fakeModel{}
			w := performResource(handlerApp(model, &fakeTools{}), http.MethodPost, "/chat", tc.body)
			if w.Code != 400 || !strings.Contains(w.Body.String(), tc.want) || model.calls != 0 {
				t.Fatalf("%d %s calls=%d", w.Code, w.Body, model.calls)
			}
		})
	}
	model := &fakeModel{}
	w := performResource(handlerApp(model, &fakeTools{}), http.MethodPost, "/chat", strings.Repeat("x", 262145))
	if w.Code != 400 || model.calls != 0 {
		t.Fatalf("large body: %d calls=%d", w.Code, model.calls)
	}
}

func TestChatRejectsTrailingJSONAndInvalidUTF8BeforeModel(t *testing.T) {
	invalidUTF8 := `{"question":"` + string([]byte{0xff}) + `"}`
	for _, path := range []string{"/chat", "/chat/stream"} {
		for _, body := range []string{
			`{"question":"q"}{"question":"another"}`,
			`{"question":"q"}garbage`,
			`{"question":"q"} null`,
			invalidUTF8,
		} {
			t.Run(path, func(t *testing.T) {
				model := &fakeModel{responses: []Message{final("model must not be called")}}
				tools := &fakeTools{}
				w := performResource(handlerApp(model, tools), http.MethodPost, path, body)
				if w.Code != 400 || !strings.Contains(w.Body.String(), "JSON が不正") || model.calls != 0 || len(tools.names) != 0 {
					t.Fatalf("body=%q status=%d response=%q model=%d tools=%v", body, w.Code, w.Body, model.calls, tools.names)
				}
			})
		}
	}
}

func TestChatErrorsExposeLegacyPublicShapeOnly(t *testing.T) {
	model := &fakeModel{responses: []Message{call("query", `{"query":"up"}`)}}
	model.responses = append(model.responses, Message{})
	// An exhausted response sequence is an internal error and must not leak the fake's detail.
	w := performResource(handlerApp(model, &fakeTools{}), http.MethodPost, "/chat", `{"question":"q"}`)
	if w.Code != 500 || strings.Contains(w.Body.String(), "unexpected model call") {
		t.Fatalf("internal error leaked: %d %s", w.Code, w.Body)
	}
	publicModel := &errorModel{err: upstreamError(requestTimeoutMessage, 504)}
	w = performResource(handlerApp(publicModel, &fakeTools{}), http.MethodPost, "/chat", `{"question":"q"}`)
	var payload map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &payload)
	if w.Code != 504 || payload["message"] != requestTimeoutMessage || payload["category"] != "timeout" {
		t.Fatalf("public error: %d %#v", w.Code, payload)
	}
	if _, exists := payload["_public_message"]; exists {
		t.Fatalf("unused frontend-only marker emitted: %#v", payload)
	}
	if errorObject, ok := payload["error"].(map[string]any); !ok || errorObject["category"] != "timeout" {
		t.Fatalf("category object: %#v", payload)
	}
}

func TestChatPublicErrorUsesConfiguredExploreDatasource(t *testing.T) {
	public := upstreamError(requestTimeoutMessage, 504)
	public.Queries = []Query{{Expr: "up", Start: 1, End: 2}}
	app := handlerApp(&errorAfterObservationModel{err: public}, &fakeTools{})
	app.config.PrometheusDatasourceUID = "custom-uid"
	w := performResource(app, http.MethodPost, "/chat", `{"question":"q"}`)
	var payload struct {
		Queries []Query `json:"queries"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if w.Code != 504 || len(payload.Queries) != 1 || !strings.Contains(payload.Queries[0].URL, "custom-uid") {
		t.Fatalf("status=%d queries=%#v body=%s", w.Code, payload.Queries, w.Body)
	}
}

type errorModel struct{ err error }

func (e *errorModel) Chat(context.Context, []Message, []ToolDefinition, string) (Message, error) {
	return Message{}, e.err
}

type errorAfterObservationModel struct {
	err   error
	calls int
}

func (m *errorAfterObservationModel) Chat(context.Context, []Message, []ToolDefinition, string) (Message, error) {
	m.calls++
	if m.calls == 1 {
		return call("query", `{"query":"up"}`), nil
	}
	return Message{}, m.err
}

func TestChatStreamEmitsProgressAndCompleteSSE(t *testing.T) {
	model := &fakeModel{responses: []Message{call("alerts", "{}"), final("アラート0件")}}
	app := handlerApp(model, &fakeTools{})
	w := performResource(app, http.MethodPost, "/chat/stream", `{"question":"q"}`)
	if w.Code != 200 || w.Header().Get("Content-Type") != "text/event-stream; charset=utf-8" {
		t.Fatalf("headers: %d %v", w.Code, w.Header())
	}
	scanner := bufio.NewScanner(bytes.NewReader(w.Body.Bytes()))
	events := []string{}
	for scanner.Scan() {
		if strings.HasPrefix(scanner.Text(), "event: ") {
			events = append(events, strings.TrimPrefix(scanner.Text(), "event: "))
		}
	}
	if strings.Join(events, ",") != "progress,progress,complete" {
		t.Fatalf("events=%v body=%s", events, w.Body)
	}
	if !strings.Contains(w.Body.String(), `"content":"アラート0件"`) {
		t.Fatalf("complete: %s", w.Body)
	}
}

func TestStreamErrorsAreEventsAndHealthUsesGET(t *testing.T) {
	w := performResource(handlerApp(&errorModel{err: userError("入力が不正")}, &fakeTools{}), http.MethodPost, "/chat/stream", `{"question":"q"}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "event: error") || !strings.Contains(w.Body.String(), "入力が不正") {
		t.Fatalf("stream error: %d %s", w.Code, w.Body)
	}
	w = performResource(handlerApp(&fakeModel{}, &fakeTools{}), http.MethodGet, "/health", "")
	if w.Code != 200 || strings.TrimSpace(w.Body.String()) != `{"status":"ok"}` {
		t.Fatalf("health: %d %s", w.Code, w.Body)
	}
}
