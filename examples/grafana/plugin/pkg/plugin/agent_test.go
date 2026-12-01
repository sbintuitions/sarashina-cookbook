package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeModel struct {
	mu        sync.Mutex
	responses []Message
	calls     int
	messages  [][]Message
	choices   []string
}

func (f *fakeModel) Chat(_ context.Context, messages []Message, _ []ToolDefinition, choice string) (Message, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	copyMessages := append([]Message(nil), messages...)
	f.messages = append(f.messages, copyMessages)
	f.choices = append(f.choices, choice)
	if len(f.responses) == 0 {
		return Message{}, errors.New("unexpected model call")
	}
	f.calls++
	response := f.responses[0]
	f.responses = f.responses[1:]
	return response, nil
}

type fakeTools struct {
	results map[string]any
	names   []string
}

func (f *fakeTools) Dispatch(_ context.Context, name string, args map[string]any, options ToolOptions) (any, error) {
	f.names = append(f.names, name)
	if name == "query_range" && options.OnObservation != nil {
		options.OnObservation(Query{Expr: args["query"].(string), Start: 1, End: 61, Step: 1})
	}
	if name == "query" && options.OnObservation != nil {
		end := float64(options.now().UnixNano()) / 1e9
		options.OnObservation(Query{Expr: args["query"].(string), Start: end - 1800, End: end})
	}
	if name == "bad" {
		return nil, userError("bad tool")
	}
	if result, ok := f.results[name]; ok {
		return result, nil
	}
	return map[string]any{"resultType": "vector", "result": []any{}}, nil
}
func call(name, arguments string) Message {
	return Message{Role: "assistant", ToolCalls: []ToolCall{{ID: "one", Function: FunctionCall{Name: name, Arguments: arguments}}}}
}
func final(content string) Message {
	return Message{Role: "assistant", Content: stringPtr(content), ToolCalls: []ToolCall{}}
}

func TestDecodeArgumentsRejectsTrailingData(t *testing.T) {
	for _, raw := range []string{`{}garbage`, `{}{}`, `{} null`} {
		var arguments map[string]any
		if err := decodeArguments(raw, &arguments); err == nil || !strings.Contains(err.Error(), "JSON") {
			t.Errorf("raw=%q err=%v", raw, err)
		}
	}
	var arguments map[string]any
	if err := decodeArguments("{} \n\t", &arguments); err != nil || len(arguments) != 0 {
		t.Fatalf("valid arguments rejected: %#v %v", arguments, err)
	}
}

func TestRunAgentDoesNotDispatchToolWithTrailingArguments(t *testing.T) {
	model := &fakeModel{responses: []Message{call("alerts", `{}garbage`), final("引数を確認してください")}}
	tools := &fakeTools{}
	result, err := runAgent(context.Background(), model, tools, "q", nil, nil, AgentOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if len(tools.names) != 0 || len(result.Evidence) == 0 || result.Evidence[0]["status"] != "error" {
		t.Fatalf("dispatched=%v evidence=%#v", tools.names, result.Evidence)
	}
	var toolMessage string
	for _, message := range model.messages[1] {
		if message.Role == "tool" && message.Content != nil {
			toolMessage = *message.Content
		}
	}
	if !strings.Contains(toolMessage, "JSON") || !strings.Contains(toolMessage, "trailing") {
		t.Fatalf("tool message=%q", toolMessage)
	}
}

func TestRunAgentUsesFreshToolObservationAndPreservesEvidence(t *testing.T) {
	model := &fakeModel{responses: []Message{call("query_range", `{"query":"up"}`), final("upは1です\n実行したPromQL: up")}}
	tools := &fakeTools{}
	result, err := runAgent(context.Background(), model, tools, "status", nil, nil, AgentOptions{Now: func() time.Time { return time.Unix(100, 0) }})
	if err != nil {
		t.Fatal(err)
	}
	if result.Answer != "upは1です\n実行したPromQL: up" || len(result.Queries) != 1 || result.Queries[0].Start != 1 || result.Queries[0].End != 61 {
		t.Fatalf("result: %+v", result)
	}
	if model.choices[0] != "required" || model.choices[1] != "auto" {
		t.Fatalf("choices: %v", model.choices)
	}
	if len(result.Evidence) != 2 || result.Evidence[0]["name"] != "query_range" || result.Evidence[1]["name"] != "validate_final_answer" {
		t.Fatalf("evidence: %#v", result.Evidence)
	}
	system := *model.messages[0][0].Content
	for _, marker := range []string{"回答例", "DCGM_FI_DEV_GPU_TEMP", "tool確認済み", "設定変更は実行しない"} {
		if !strings.Contains(system, marker) {
			t.Errorf("SYSTEM missing %q", marker)
		}
	}
	if strings.Contains(system, "grafana_") || strings.Contains(system, "PrometheusとGrafana") {
		t.Fatal("Grafana-tool reference remains")
	}
}

func TestRunAgentRecordsInstantQueryAtInjectedObservationTime(t *testing.T) {
	model := &fakeModel{responses: []Message{call("query", `{"query":"up"}`), final("upは1です\n実行したPromQL: up")}}
	now := time.Unix(1700000000, 250000000)
	result, err := runAgent(context.Background(), model, &fakeTools{}, "q", nil, nil, AgentOptions{Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	end := float64(now.UnixNano()) / 1e9
	if len(result.Queries) != 1 || result.Queries[0].Start != end-1800 || result.Queries[0].End != end {
		t.Fatalf("instant query time came from wall clock: %#v", result.Queries)
	}
}

func TestRunAgentRetriesExactlyOneHardViolationButNotWarnings(t *testing.T) {
	model := &fakeModel{responses: []Message{call("query", `{"query":"up"}`), final("gpu_temperature_c は42℃ up"), final("upは42℃ 実行したPromQL: up")}}
	result, err := runAgent(context.Background(), model, &fakeTools{}, "q", nil, nil, AgentOptions{})
	if err != nil || model.calls != 3 || !strings.Contains(*model.messages[2][len(model.messages[2])-1].Content, "禁止事項") {
		t.Fatalf("calls=%d result=%+v err=%v", model.calls, result, err)
	}
	warningModel := &fakeModel{responses: []Message{call("query", `{"query":"up"}`), final("CPUは10%です")}}
	if _, err = runAgent(context.Background(), warningModel, &fakeTools{}, "q", nil, nil, AgentOptions{}); err != nil || warningModel.calls != 2 {
		t.Fatalf("warning retried: %d %v", warningModel.calls, err)
	}
}

func TestRunAgentRetriesUnexecutedMetricNumericalAssertion(t *testing.T) {
	model := &fakeModel{responses: []Message{
		call("query", `{"query":"up"}`),
		final("node_cpu_seconds_total は 42 です。実行したPromQL: up"),
		final("up は 1 です。実行したPromQL: up"),
	}}
	result, err := runAgent(context.Background(), model, &fakeTools{}, "q", nil, nil, AgentOptions{})
	if err != nil || model.calls != 3 || result.Answer != "up は 1 です。実行したPromQL: up" {
		t.Fatalf("calls=%d result=%+v err=%v", model.calls, result, err)
	}
}

func TestRunAgentRetriesUnexecutedBareMetricNumericalAssertion(t *testing.T) {
	model := &fakeModel{responses: []Message{
		call("query", `{"query":"node_cpu_seconds_total"}`),
		final("up は 42 です。実行したPromQL: node_cpu_seconds_total"),
		final("node_cpu_seconds_total は 0 です。実行したPromQL: node_cpu_seconds_total"),
	}}
	result, err := runAgent(context.Background(), model, &fakeTools{}, "q", nil, nil, AgentOptions{})
	if err != nil || model.calls != 3 || result.Answer != "node_cpu_seconds_total は 0 です。実行したPromQL: node_cpu_seconds_total" {
		t.Fatalf("calls=%d result=%+v err=%v", model.calls, result, err)
	}
}

func TestRunAgentRejectsRepeatedUnexecutedBareMetricNumericalAssertion(t *testing.T) {
	model := &fakeModel{responses: []Message{
		call("query", `{"query":"node_cpu_seconds_total"}`),
		final("up は 42 です。実行したPromQL: node_cpu_seconds_total"),
		final("up は 43 です。実行したPromQL: node_cpu_seconds_total"),
	}}
	if _, err := runAgent(context.Background(), model, &fakeTools{}, "q", nil, nil, AgentOptions{}); err == nil || model.calls != 3 {
		t.Fatalf("calls=%d err=%v", model.calls, err)
	}
}

func TestRunAgentAlertsOnlyAnswerDoesNotCitePromQL(t *testing.T) {
	answer := "現在発火中のアラートは0件です\nPromQLは実行していません（alertsのみを使用）"
	model := &fakeModel{responses: []Message{call("alerts", `{}`), final(answer), final("不要な再試行")}}
	tools := &fakeTools{results: map[string]any{"alerts": map[string]any{"alerts": []any{}}}}
	result, err := runAgent(context.Background(), model, tools, "アラート出てる?", nil, nil, AgentOptions{})
	if err != nil || model.calls != 2 || result.Answer != answer || len(result.Queries) != 0 {
		t.Fatalf("calls=%d queries=%#v answer=%q err=%v", model.calls, result.Queries, result.Answer, err)
	}
	if len(tools.names) != 1 || tools.names[0] != "alerts" || len(result.Evidence) != 2 {
		t.Fatalf("tools=%v evidence=%#v", tools.names, result.Evidence)
	}
	system := *model.messages[0][0].Content
	if strings.Contains(system, `ALERTS{alertstate="firing"}`) || !strings.Contains(system, "PromQLは実行していません") {
		t.Fatalf("alerts exemplar fabricates PromQL: %s", system)
	}
}

func TestRunAgentReturnsToolErrorsToModel(t *testing.T) {
	model := &fakeModel{responses: []Message{call("bad", `{}`), final("取得できませんでした")}}
	result, err := runAgent(context.Background(), model, &fakeTools{}, "q", nil, nil, AgentOptions{})
	if err != nil {
		t.Fatal(err)
	}
	var toolMessage *Message
	for i := range model.messages[1] {
		if model.messages[1][i].Role == "tool" {
			toolMessage = &model.messages[1][i]
		}
	}
	if toolMessage == nil || !strings.Contains(*toolMessage.Content, "bad tool") || result.Evidence[0]["status"] != "error" {
		t.Fatalf("tool error not reported: %+v", model.messages[1])
	}
	if _, ok := result.Evidence[0]["arguments"].(map[string]any); !ok {
		t.Fatalf("arguments not normalized: %#v", result.Evidence[0])
	}
}

func TestRunAgentSystemStatusUsesActualObservationTimes(t *testing.T) {
	var requests []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests = append(requests, r.URL.Query().Get("time"))
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[]}}`))
	}))
	defer upstream.Close()
	client := &PrometheusClient{BaseURL: upstream.URL, HTTPClient: upstream.Client()}
	model := &fakeModel{responses: []Message{call("system_status", `{}`), final("状態を報告します")}}
	base := int64(1700000000)
	nowCalls := 0
	result, err := runAgent(context.Background(), model, client, "状態は?", nil, nil, AgentOptions{Now: func() time.Time {
		nowCalls++
		return time.Unix(base+int64((nowCalls-1)*60), 250000000)
	}})
	if err != nil {
		t.Fatal(err)
	}
	if nowCalls != len(statusQueries)+1 || len(requests) != len(statusQueries) || len(result.Queries) != len(statusQueries) {
		t.Fatalf("nowCalls=%d requests=%d queries=%#v", nowCalls, len(requests), result.Queries)
	}
	for i, observation := range result.Queries {
		instant := time.Unix(base+int64((i+1)*60), 250000000)
		end := float64(instant.UnixNano()) / 1e9
		if observation.Expr != statusQueries[i].expr || observation.Start != end-1800 || observation.End != end {
			t.Errorf("query %d=%#v", i, observation)
		}
		if requests[i] != formatFloat(end) {
			t.Errorf("request %d time=%s End=%v", i, requests[i], observation.End)
		}
	}
	if result.Queries[0].End == float64(time.Unix(base, 250000000).UnixNano())/1e9 {
		t.Fatal("agent start time reused as observation End")
	}
}

func TestRunAgentAllFailedSystemStatusHasErrorEvidence(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer upstream.Close()
	client := &PrometheusClient{BaseURL: upstream.URL, HTTPClient: upstream.Client()}
	model := &fakeModel{responses: []Message{call("system_status", `{}`), final("取得できませんでした")}}
	result, err := runAgent(context.Background(), model, client, "q", nil, nil, AgentOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Evidence) == 0 || result.Evidence[0]["name"] != "system_status" || result.Evidence[0]["status"] != "error" {
		t.Fatalf("all-failed system_status evidence: %#v", result.Evidence)
	}
	if len(result.Queries) != 0 {
		t.Fatalf("all-failed system_status produced query evidence: %#v", result.Queries)
	}
}

func TestSerializeToolResultRetainsObservedAtWhenReducingLargeQueryResult(t *testing.T) {
	observedAt := "2023-11-14T22:13:20.25Z"
	encoded := serializeToolResult(map[string]any{
		"ObservedAt": observedAt,
		"resultType": "vector",
		"result": []any{map[string]any{
			"metric": map[string]any{"__name__": "up", "padding": strings.Repeat("x", maxToolResultBytes)},
			"value":  []any{float64(1700000000), "1"},
		}},
	})
	var result map[string]any
	if err := json.Unmarshal([]byte(encoded), &result); err != nil {
		t.Fatal(err)
	}
	if result["ObservedAt"] != observedAt {
		t.Fatalf("ObservedAt=%v want=%s serialized=%s", result["ObservedAt"], observedAt, encoded)
	}
}

func TestRunAgentRoundExhaustionIsAnError(t *testing.T) {
	model := &fakeModel{}
	for i := 0; i < 8; i++ {
		model.responses = append(model.responses, call("alerts", "{}"))
	}
	_, err := runAgent(context.Background(), model, &fakeTools{}, "q", nil, nil, AgentOptions{})
	if err == nil || model.calls != 8 || !strings.Contains(err.Error(), "ステップ上限") {
		t.Fatalf("calls=%d err=%v", model.calls, err)
	}
}

func TestRunAgentInitialNoToolFallbackOnlyOnce(t *testing.T) {
	model := &fakeModel{responses: []Message{final("no observation"), final("still none")}}
	_, err := runAgent(context.Background(), model, &fakeTools{}, "q", nil, nil, AgentOptions{})
	if err == nil || model.calls != 2 || !strings.Contains(err.Error(), "観測なし") {
		t.Fatalf("calls=%d err=%v", model.calls, err)
	}
}
