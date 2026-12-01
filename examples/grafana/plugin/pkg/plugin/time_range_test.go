package plugin

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
)

func TestQueryRangePrecedence(t *testing.T) {
	now := time.Date(2026, 11, 21, 4, 0, 0, 0, time.UTC)
	question := "start=2026-11-21T00:00:00Z end=2026-11-21T01:00:00Z 5時間の傾向"
	requestRange := map[string]any{"from": "now-2h", "to": "now"}
	tests := []struct {
		name      string
		args      map[string]any
		timeRange map[string]any
		question  string
		wantStart time.Time
		wantEnd   time.Time
	}{
		{
			name:      "model absolute range",
			args:      map[string]any{"start": now.Add(-time.Hour).Unix(), "end": now.Unix(), "minutes": 4},
			timeRange: requestRange,
			question:  question,
			wantStart: now.Add(-time.Hour),
			wantEnd:   now,
		},
		{
			name:      "request time range",
			args:      map[string]any{"minutes": 4},
			timeRange: requestRange,
			question:  question,
			wantStart: now.Add(-2 * time.Hour),
			wantEnd:   now,
		},
		{
			name:      "question absolute range",
			args:      map[string]any{"minutes": 4},
			question:  question,
			wantStart: now.Add(-4 * time.Hour),
			wantEnd:   now.Add(-3 * time.Hour),
		},
		{
			name:      "model minutes",
			args:      map[string]any{"minutes": 4},
			question:  "5時間の傾向",
			wantStart: now.Add(-4 * time.Minute),
			wantEnd:   now,
		},
		{
			name:      "question relative hours",
			question:  "5時間の傾向",
			wantStart: now.Add(-5 * time.Hour),
			wantEnd:   now,
		},
		{
			name:      "default thirty minutes",
			wantStart: now.Add(-30 * time.Minute),
			wantEnd:   now,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var got url.Values
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				got = r.URL.Query()
				_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"matrix","result":[]}}`))
			}))
			defer upstream.Close()
			args := map[string]any{"query": "up"}
			for key, value := range tc.args {
				args[key] = value
			}
			client := &PrometheusClient{BaseURL: upstream.URL, HTTPClient: upstream.Client()}
			_, err := client.Dispatch(context.Background(), "query_range", args, ToolOptions{
				Question:  tc.question,
				TimeRange: tc.timeRange,
				Now:       func() time.Time { return now },
			})
			if err != nil {
				t.Fatal(err)
			}
			wantStart := formatFloat(float64(tc.wantStart.Unix()))
			wantEnd := formatFloat(float64(tc.wantEnd.Unix()))
			if got.Get("start") != wantStart || got.Get("end") != wantEnd {
				t.Fatalf("range = %s to %s, want %s to %s", got.Get("start"), got.Get("end"), wantStart, wantEnd)
			}
		})
	}
}

func TestQueryRangeSupportsLegacyAndStructuredAbsoluteRanges(t *testing.T) {
	var query url.Values
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query = r.URL.Query()
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"matrix","result":[]}}`))
	}))
	defer upstream.Close()
	client := &PrometheusClient{BaseURL: upstream.URL, HTTPClient: upstream.Client()}
	start := time.Date(2026, 11, 21, 0, 0, 0, 0, time.UTC)
	end := start.Add(time.Hour)
	question := "start=2026-11-21T00:00:00.000Z end=2026-11-21T01:00:00.000Z。調べて"
	_, err := client.Dispatch(context.Background(), "query_range", map[string]any{"query": "up"}, ToolOptions{Question: question})
	if err != nil {
		t.Fatal(err)
	}
	if query.Get("start") != formatFloat(float64(start.Unix())) || query.Get("end") != formatFloat(float64(end.Unix())) {
		t.Fatalf("legacy range: %v", query)
	}
	now := time.Unix(1000000000, 0)
	_, err = client.Dispatch(context.Background(), "query_range", map[string]any{"query": "up"}, ToolOptions{TimeRange: map[string]any{"from": "now-7d", "to": "now"}, Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	if query.Get("start") != formatFloat(float64(now.Add(-7*24*time.Hour).Unix())) || query.Get("end") != "1000000000" {
		t.Fatalf("structured range: %v", query)
	}
}
