package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestToolDefinitionsExposeExactlySixReadOnlyPrometheusTools(t *testing.T) {
	defs := toolDefinitions()
	if len(defs) != 6 {
		t.Fatalf("got %d tools", len(defs))
	}
	for _, def := range defs {
		if strings.HasPrefix(def.Function.Name, "grafana_") {
			t.Fatalf("Grafana tool exposed: %s", def.Function.Name)
		}
	}
}

func TestPrometheusToolsAreGETOnlyAndValidateIdentifiers(t *testing.T) {
	var mu sync.Mutex
	var requests []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		requests = append(requests, r.Method+" "+r.URL.RequestURI())
		mu.Unlock()
		if r.Method != http.MethodGet {
			t.Errorf("non-GET %s", r.Method)
		}
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.URL.Path, "/metadata") {
			_, _ = w.Write([]byte(`{"status":"success","data":{"up":[{"type":"gauge"}],"other":[]}}`))
			return
		}
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[]}}`))
	}))
	defer upstream.Close()
	client := &PrometheusClient{BaseURL: upstream.URL, HTTPClient: upstream.Client()}
	for _, tc := range []struct {
		name string
		args map[string]any
	}{
		{"query", map[string]any{"query": "up"}}, {"describe_metric", map[string]any{"metric": "up"}},
		{"label_values", map[string]any{"label": "instance"}}, {"alerts", map[string]any{}},
	} {
		if _, err := client.Dispatch(context.Background(), tc.name, tc.args, ToolOptions{}); err != nil {
			t.Errorf("%s: %v", tc.name, err)
		}
	}
	for _, invalid := range []struct{ name, key, value string }{{"describe_metric", "metric", "up;rate(x)"}, {"describe_metric", "metric", "../up"}, {"label_values", "label", "instance/name"}, {"label_values", "label", ""}} {
		before := len(requests)
		if _, err := client.Dispatch(context.Background(), invalid.name, map[string]any{invalid.key: invalid.value}, ToolOptions{}); err == nil || len(requests) != before {
			t.Errorf("accepted %s=%q", invalid.key, invalid.value)
		}
	}
	if _, err := client.Dispatch(context.Background(), "delete", map[string]any{}, ToolOptions{}); err == nil || !strings.Contains(err.Error(), "不明なツール") {
		t.Fatalf("unknown tool: %v", err)
	}
}

func TestQueryRangeBoundsAndNaturalPeriod(t *testing.T) {
	var query url.Values
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query = r.URL.Query()
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"matrix","result":[]}}`))
	}))
	defer upstream.Close()
	client := &PrometheusClient{BaseURL: upstream.URL, HTTPClient: upstream.Client()}
	now := float64(8 * 3600)
	_, err := client.Dispatch(context.Background(), "query_range", map[string]any{"query": "up"}, ToolOptions{Question: "過去8時間を調べて", Now: func() time.Time { return time.Unix(int64(now), 0) }})
	if err != nil {
		t.Fatal(err)
	}
	if query.Get("start") != "0" || query.Get("end") != "28800" || query.Get("step") != "300s" {
		t.Fatalf("range: %v", query)
	}
	if _, err = client.Dispatch(context.Background(), "query_range", map[string]any{"query": "up", "start": 0, "end": 8 * 86400}, ToolOptions{}); err == nil || !strings.Contains(err.Error(), "7日") {
		t.Fatalf("long range accepted: %v", err)
	}
}

func TestRangeResultsKeepSummaryAndLatestPoint(t *testing.T) {
	values := make([]any, 501)
	for i := range values {
		values[i] = []any{float64(1700000000 + i), fmt.Sprint(i)}
	}
	values[500] = []any{float64(1700000500), "-42"}
	input := map[string]any{"resultType": "matrix", "result": []any{map[string]any{"metric": map[string]any{}, "values": values}}}
	got := boundedPrometheusResult(input).(map[string]any)
	item := got["result"].([]any)[0].(map[string]any)
	if len(item["values"].([]any)) != 500 || item["truncated_values"] != 1 {
		t.Fatalf("bounds: %+v", item)
	}
	summary := item["summary"].(map[string]any)
	if summary["sample_count"] != 501 || summary["latest"].([]any)[1] != "-42" || summary["min"].([]any)[1] != "-42" || summary["max"].([]any)[1] != "499" {
		t.Fatalf("summary: %#v", summary)
	}
	boundValues := item["values"].([]any)
	if boundValues[len(boundValues)-1].([]any)[1] != "-42" {
		t.Fatal("latest dropped")
	}
	if len(values) != 501 {
		t.Fatal("input mutated")
	}
}

func TestPrometheusRejectsInvalidEnvelope(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"weird","result":{}}}`))
	}))
	defer upstream.Close()
	client := &PrometheusClient{BaseURL: upstream.URL, HTTPClient: upstream.Client()}
	if _, err := client.Dispatch(context.Background(), "query", map[string]any{"query": "up"}, ToolOptions{}); err == nil {
		t.Fatal("invalid response accepted")
	}
	_ = json.Valid
}

func TestDescribeMetricRejectsInvalidMetadataWithoutPanicking(t *testing.T) {
	for _, tc := range []struct {
		name string
		body string
	}{
		{"array", `{"status":"success","data":[],"private":"upstream-body-must-not-leak"}`},
		{"null", `{"status":"success","data":null,"private":"upstream-body-must-not-leak"}`},
		{"string", `{"status":"success","data":"upstream-body-must-not-leak"}`},
		{"number", `{"status":"success","data":42}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(tc.body))
			}))
			defer upstream.Close()
			client := &PrometheusClient{BaseURL: upstream.URL, HTTPClient: upstream.Client()}
			defer func() {
				if recovered := recover(); recovered != nil {
					t.Fatalf("describe_metric panicked: %v", recovered)
				}
			}()
			value, err := client.Dispatch(context.Background(), "describe_metric", map[string]any{"metric": "up"}, ToolOptions{})
			if err == nil || value != nil {
				t.Fatalf("invalid metadata accepted: value=%#v err=%v", value, err)
			}
			if !strings.Contains(err.Error(), "応答形式が不正") || strings.Contains(err.Error(), "upstream-body-must-not-leak") {
				t.Fatalf("unsafe tool error: %v", err)
			}
		})
	}
}

func TestSystemStatusRecordsEachSuccessfulInstantObservation(t *testing.T) {
	var requests []url.Values
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests = append(requests, r.URL.Query())
		if len(requests) == 2 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[]}}`))
	}))
	defer upstream.Close()
	client := &PrometheusClient{BaseURL: upstream.URL, HTTPClient: upstream.Client()}
	base := int64(1700000000)
	nowCalls := 0
	var observations []Query
	value, err := client.Dispatch(context.Background(), "system_status", map[string]any{}, ToolOptions{
		Now: func() time.Time {
			nowCalls++
			return time.Unix(base+int64(nowCalls*60), 250000000)
		},
		OnObservation: func(query Query) { observations = append(observations, query) },
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(requests) != len(statusQueries) || nowCalls != len(statusQueries) || len(observations) != len(statusQueries)-1 {
		t.Fatalf("requests=%d nowCalls=%d observations=%#v", len(requests), nowCalls, observations)
	}
	observationIndex := 0
	for requestIndex, request := range requests {
		instant := base + int64((requestIndex+1)*60)
		if request.Get("time") != formatFloat(float64(time.Unix(instant, 250000000).UnixNano())/1e9) {
			t.Errorf("request %d time=%v", requestIndex, request.Get("time"))
		}
		if requestIndex == 1 {
			continue
		}
		observation := observations[observationIndex]
		end := float64(time.Unix(instant, 250000000).UnixNano()) / 1e9
		if observation.Expr != statusQueries[requestIndex].expr || observation.Start != end-1800 || observation.End != end {
			t.Errorf("observation %d=%#v", observationIndex, observation)
		}
		observationIndex++
	}
	object := value.(map[string]any)
	if len(object["queries"].([]string)) != len(statusQueries)-1 {
		t.Fatalf("partial query list changed: %#v", object["queries"])
	}
	expectedObservedAt := time.Unix(base+int64(len(statusQueries)*60), 250000000).UTC().Format(time.RFC3339Nano)
	if object["ObservedAt"] != expectedObservedAt {
		t.Fatalf("ObservedAt=%v want=%s", object["ObservedAt"], expectedObservedAt)
	}
}

func TestSystemStatusAllQueryFailuresReturnError(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"status":"error","error":"unavailable"}`))
	}))
	defer upstream.Close()
	client := &PrometheusClient{BaseURL: upstream.URL, HTTPClient: upstream.Client()}
	value, err := client.Dispatch(context.Background(), "system_status", map[string]any{}, ToolOptions{})
	if err == nil {
		t.Fatalf("all-failed system_status returned success: %#v", value)
	}
	if value != nil {
		t.Fatalf("all-failed system_status returned usable evidence: %#v", value)
	}
}

func TestInstantQueryRecordsObservationAtOptionsNow(t *testing.T) {
	var requestQuery url.Values
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestQuery = r.URL.Query()
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[]}}`))
	}))
	defer upstream.Close()
	client := &PrometheusClient{BaseURL: upstream.URL, HTTPClient: upstream.Client()}
	now := time.Unix(1700000000, 250000000)
	var observations []Query
	value, err := client.Dispatch(context.Background(), "query", map[string]any{"query": "up"}, ToolOptions{
		Now:           func() time.Time { return now },
		OnObservation: func(query Query) { observations = append(observations, query) },
	})
	if err != nil {
		t.Fatal(err)
	}
	end := float64(now.UnixNano()) / 1e9
	if requestQuery.Get("time") != formatFloat(end) {
		t.Fatalf("instant query did not use observation time: %v", requestQuery)
	}
	if len(observations) != 1 || observations[0].Expr != "up" || observations[0].Start != end-1800 || observations[0].End != end {
		t.Fatalf("instant observations: %#v", observations)
	}
	object := value.(map[string]any)
	if object["ObservedAt"] != now.UTC().Format(time.RFC3339Nano) {
		t.Fatalf("ObservedAt=%v want=%s", object["ObservedAt"], now.UTC().Format(time.RFC3339Nano))
	}
}
