package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	maxRangeSeconds = 7 * 86400
	maxResultItems  = 200
	maxSeriesPoints = 500
)

var (
	metricIdentifier = regexp.MustCompile(`^[a-zA-Z_:][a-zA-Z0-9_:]*$`)
	labelIdentifier  = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)
	relativeTime     = regexp.MustCompile(`^now([-+])([0-9]+)([smhdwMy])(?:/[smhdwMy])?$`)
	questionRange    = regexp.MustCompile(`start=(\S+)\s+end=(\S+)`)
	hoursPeriod      = regexp.MustCompile(`([0-9]+)時間`)
	minutesPeriod    = regexp.MustCompile(`([0-9]+)分`)
	daysPeriod       = regexp.MustCompile(`([0-9]+)日`)
)

var statusQueries = []struct{ key, expr string }{
	{"cpu_percent", `100 * (1 - avg by(instance)(rate(node_cpu_seconds_total{mode="idle"}[5m])))`},
	{"memory_percent", "(1-node_memory_MemAvailable_bytes/node_memory_MemTotal_bytes)*100"},
	{"disk", `node_filesystem_avail_bytes{fstype=~"ext4|xfs",mountpoint="/"}`},
	{"disk_total", `node_filesystem_size_bytes{fstype=~"ext4|xfs",mountpoint="/"}`},
	{"gpu_percent", "DCGM_FI_DEV_GPU_UTIL"},
	{"gpu_temperature_c", "DCGM_FI_DEV_GPU_TEMP"},
}

type ToolOptions struct {
	Question      string
	TimeRange     map[string]any
	Now           func() time.Time
	OnObservation func(Query)
}

func (o ToolOptions) now() time.Time {
	if o.Now != nil {
		return o.Now()
	}
	return time.Now()
}

type PrometheusClient struct {
	BaseURL    string
	HTTPClient *http.Client
}

func finiteNumber(value any, message string) (float64, error) {
	var number float64
	switch v := value.(type) {
	case float64:
		number = v
	case float32:
		number = float64(v)
	case int:
		number = float64(v)
	case int64:
		number = float64(v)
	case json.Number:
		parsed, err := v.Float64()
		if err != nil {
			return 0, userError(message)
		}
		number = parsed
	case string:
		parsed, err := strconv.ParseFloat(v, 64)
		if err != nil {
			return 0, userError(message)
		}
		number = parsed
	default:
		return 0, userError(message)
	}
	if math.IsNaN(number) || math.IsInf(number, 0) {
		return 0, userError(message)
	}
	return number, nil
}

func (p *PrometheusClient) get(ctx context.Context, path string, params url.Values) (any, error) {
	requestCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	u := strings.TrimRight(p.BaseURL, "/") + "/api/v1/" + path
	if encoded := params.Encode(); encoded != "" {
		u += "?" + encoded
	}
	req, err := http.NewRequestWithContext(requestCtx, http.MethodGet, u, nil)
	if err != nil {
		return nil, userError("Prometheus に接続できません。接続設定を確認してください。")
	}
	client := p.HTTPClient
	if client == nil {
		client = &http.Client{}
	}
	resp, err := client.Do(req)
	if err != nil {
		if requestCtx.Err() == context.DeadlineExceeded && ctx.Err() != nil {
			return nil, upstreamError(requestTimeoutMessage, 504)
		}
		return nil, userError("Prometheus に接続できません。接続設定を確認してください。")
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxUpstreamBytes+1))
	if err != nil || len(body) > maxUpstreamBytes {
		return nil, userError("PromQL を実行できません: Prometheus API の応答形式が不正です")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, userError(fmt.Sprintf("PromQL を実行できません: HTTP %d", resp.StatusCode))
	}
	var envelope struct {
		Status string          `json:"status"`
		Error  string          `json:"error"`
		Data   json.RawMessage `json:"data"`
	}
	if json.Unmarshal(body, &envelope) != nil {
		return nil, userError("PromQL を実行できません: Prometheus API の応答形式が不正です")
	}
	if envelope.Status != "success" {
		if envelope.Error == "" {
			envelope.Error = "不明なエラー"
		}
		return nil, userError("PromQL を実行できません: " + envelope.Error)
	}
	if len(envelope.Data) == 0 || string(envelope.Data) == "null" {
		return nil, userError("PromQL を実行できません: Prometheus API の応答形式が不正です")
	}
	decoder := json.NewDecoder(strings.NewReader(string(envelope.Data)))
	decoder.UseNumber()
	var data any
	if decoder.Decode(&data) != nil {
		return nil, userError("PromQL を実行できません: Prometheus API の応答形式が不正です")
	}
	if path == "query" || path == "query_range" {
		object, ok := data.(map[string]any)
		if !ok {
			return nil, userError("PromQL を実行できません: Prometheus API の応答形式が不正です")
		}
		if _, ok = object["result"].([]any); !ok {
			return nil, userError("PromQL を実行できません: Prometheus API の応答形式が不正です")
		}
		if kind, exists := object["resultType"]; exists {
			s, _ := kind.(string)
			if s != "vector" && s != "matrix" && s != "scalar" && s != "string" {
				return nil, userError("PromQL を実行できません: Prometheus API の応答形式が不正です")
			}
		}
	}
	return data, nil
}

func (p *PrometheusClient) Dispatch(ctx context.Context, name string, args map[string]any, options ToolOptions) (any, error) {
	switch name {
	case "system_status", "query", "query_range", "describe_metric", "label_values", "alerts":
	default:
		return nil, userError("不明なツールです: " + name)
	}
	if err := ctx.Err(); err != nil {
		return nil, upstreamError(requestTimeoutMessage, 504)
	}
	if name == "system_status" {
		series := map[string]any{}
		queries := make([]string, 0, len(statusQueries))
		var lastObservedAt time.Time
		for _, status := range statusQueries {
			now := options.now()
			observedAt := float64(now.UnixNano()) / 1e9
			data, err := p.get(ctx, "query", url.Values{"query": []string{status.expr}, "time": []string{formatFloat(observedAt)}})
			if err != nil {
				var public *PublicError
				if IsUpstream(err, &public) {
					return nil, err
				}
				series[status.key] = map[string]any{"error": err.Error()}
				continue
			}
			object, _ := data.(map[string]any)
			series[status.key] = object["result"]
			queries = append(queries, status.expr)
			lastObservedAt = now
			if options.OnObservation != nil {
				options.OnObservation(Query{Expr: status.expr, Start: observedAt - 1800, End: observedAt})
			}
		}
		if len(queries) == 0 {
			return nil, userError("system_status の全クエリが失敗しました。Prometheus の状態を確認してください。")
		}
		return map[string]any{"ObservedAt": lastObservedAt.UTC().Format(time.RFC3339Nano), "series": series, "queries": queries}, nil
	}
	if name == "query" || name == "query_range" {
		q, ok := args["query"].(string)
		if !ok || strings.TrimSpace(q) == "" {
			return nil, userError("PromQL が指定されていません。queryは日本語の説明ごと混ぜず、PromQLだけにしてください。")
		}
	}
	if name == "query" {
		now := options.now()
		observedAt := float64(now.UnixNano()) / 1e9
		params := url.Values{"query": []string{args["query"].(string)}, "time": []string{formatFloat(observedAt)}}
		data, err := p.get(ctx, "query", params)
		if err != nil {
			return nil, err
		}
		if options.OnObservation != nil {
			options.OnObservation(Query{Expr: args["query"].(string), Start: observedAt - 1800, End: observedAt})
		}
		result := boundedPrometheusResult(data).(map[string]any)
		result["ObservedAt"] = now.UTC().Format(time.RFC3339Nano)
		return result, nil
	}
	if name == "query_range" {
		startValue, startOK := args["start"]
		endValue, endOK := args["end"]
		var start, end float64
		var err error
		if startOK && endOK {
			start, err = finiteNumber(startValue, "query_rangeのstart/endは有限の数値で指定してください。")
			if err == nil {
				end, err = finiteNumber(endValue, "query_rangeのstart/endは有限の数値で指定してください。")
			}
		} else if options.TimeRange != nil {
			start, end, err = parseStructuredRange(options.TimeRange, options.now())
		} else if questionStart, questionEnd, found, rangeErr := rangeFromQuestion(options.Question, options.now()); found {
			start, end, err = questionStart, questionEnd, rangeErr
		} else {
			end = float64(options.now().UnixNano()) / 1e9
			duration := 0.0
			if requestedMinutes, ok := args["minutes"]; ok {
				minutes, e := finiteNumber(requestedMinutes, "query_rangeのminutesは有限の数値で指定してください。")
				err = e
				duration = minutes * 60
			} else if match := hoursPeriod.FindStringSubmatch(options.Question); match != nil {
				duration, _ = strconv.ParseFloat(match[1], 64)
				duration *= 3600
			} else if match := minutesPeriod.FindStringSubmatch(options.Question); match != nil {
				duration, _ = strconv.ParseFloat(match[1], 64)
				duration *= 60
			} else if match := daysPeriod.FindStringSubmatch(options.Question); match != nil {
				duration, _ = strconv.ParseFloat(match[1], 64)
				duration *= 86400
			} else {
				duration = 30 * 60
			}
			start = end - duration
		}
		if err != nil {
			return nil, err
		}
		if end <= start {
			return nil, userError("観測開始時刻は終了時刻より前にしてください。")
		}
		seconds := end - start
		if seconds <= 0 || seconds > maxRangeSeconds {
			return nil, userError("query_rangeの観測期間は1秒以上7日以内にしてください。minutesは1〜10080です。")
		}
		step := math.Max(1, math.Min(300, seconds/60))
		if requested, ok := args["step"]; ok {
			step, err = finiteNumber(requested, "query_rangeのstepは1秒以上の有限の数値で指定してください。")
			if err != nil || step < 1 {
				return nil, userError("query_rangeのstepは1秒以上の有限の数値で指定してください。")
			}
		}
		params := url.Values{"query": []string{args["query"].(string)}, "start": []string{formatFloat(start)}, "end": []string{formatFloat(end)}, "step": []string{formatFloat(step) + "s"}}
		data, err := p.get(ctx, "query_range", params)
		if err != nil {
			return nil, err
		}
		if options.OnObservation != nil {
			options.OnObservation(Query{Expr: args["query"].(string), Start: start, End: end, Step: step})
		}
		return boundedPrometheusResult(data), nil
	}
	if name == "describe_metric" {
		metric, _ := args["metric"].(string)
		if !metricIdentifier.MatchString(metric) {
			return nil, userError("メトリクス名が不正です。例: node_cpu_seconds_total")
		}
		data, err := p.get(ctx, "metadata", url.Values{"metric": []string{metric}, "limit": []string{"10"}})
		if err != nil {
			return nil, err
		}
		filtered := map[string]any{}
		metadata, ok := data.(map[string]any)
		if !ok {
			return nil, userError("PromQL を実行できません: Prometheus API の応答形式が不正です")
		}
		for key, value := range metadata {
			if key == metric {
				filtered[key] = value
			}
		}
		return filtered, nil
	}
	if name == "label_values" {
		label, _ := args["label"].(string)
		if !labelIdentifier.MatchString(label) {
			return nil, userError("Prometheusのラベル名が不正です。例: instance")
		}
		return p.get(ctx, "label/"+url.PathEscape(label)+"/values", nil)
	}
	return p.get(ctx, "alerts", nil)
}

func IsUpstream(err error, target **PublicError) bool {
	if public, ok := err.(*PublicError); ok && public.Category != "" {
		*target = public
		return true
	}
	return false
}
func formatFloat(number float64) string { return strconv.FormatFloat(number, 'f', -1, 64) }

func rangeFromQuestion(question string, now time.Time) (float64, float64, bool, error) {
	match := questionRange.FindStringSubmatch(question)
	if match == nil {
		return 0, 0, false, nil
	}
	start, err := parseTimeValue(cleanQuestionTime(match[1]), now)
	if err != nil {
		return 0, 0, true, err
	}
	end, err := parseTimeValue(cleanQuestionTime(match[2]), now)
	return start, end, true, err
}

func cleanQuestionTime(value string) string {
	value = strings.SplitN(value, "。", 2)[0]
	return strings.TrimRight(value, "、，,.")
}

func parseStructuredRange(input map[string]any, now time.Time) (float64, float64, error) {
	from, ok1 := input["from"]
	to, ok2 := input["to"]
	if !ok1 || !ok2 {
		return 0, 0, userError("時間範囲のfrom/toが不正です。")
	}
	start, err := parseTimeValue(from, now)
	if err != nil {
		return 0, 0, err
	}
	end, err := parseTimeValue(to, now)
	return start, end, err
}
func parseTimeValue(value any, now time.Time) (float64, error) {
	if number, err := finiteNumber(value, ""); err == nil {
		return number, nil
	}
	text, ok := value.(string)
	if !ok {
		return 0, userError("時間範囲のfrom/toが不正です。")
	}
	if text == "now" {
		return float64(now.UnixNano()) / 1e9, nil
	}
	if match := relativeTime.FindStringSubmatch(text); match != nil {
		n, _ := strconv.Atoi(match[2])
		units := map[string]int{"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800, "M": 2592000, "y": 31536000}
		seconds := n * units[match[3]]
		if match[1] == "-" {
			seconds = -seconds
		}
		return float64(now.UnixNano())/1e9 + float64(seconds), nil
	}
	if parsed, err := time.Parse(time.RFC3339Nano, text); err == nil {
		return float64(parsed.UnixNano()) / 1e9, nil
	}
	return 0, userError("時間範囲のfrom/toを解釈できません。")
}

func boundedPrometheusResult(input any) any {
	object, ok := input.(map[string]any)
	if !ok {
		return input
	}
	results, ok := object["result"].([]any)
	if !ok {
		return input
	}
	limited := make([]any, 0, min(len(results), maxResultItems))
	for _, raw := range results[:min(len(results), maxResultItems)] {
		item, ok := raw.(map[string]any)
		if !ok {
			limited = append(limited, raw)
			continue
		}
		copyItem := map[string]any{}
		for k, v := range item {
			copyItem[k] = v
		}
		values, ok := item["values"].([]any)
		if !ok {
			limited = append(limited, copyItem)
			continue
		}
		copyItem["summary"] = summarizePoints(values)
		sampled := append([]any(nil), values[:min(len(values), maxSeriesPoints)]...)
		if len(values) > maxSeriesPoints {
			copyItem["truncated_values"] = len(values) - maxSeriesPoints
			if summary := copyItem["summary"].(map[string]any); summary["latest"] != nil {
				sampled[len(sampled)-1] = summary["latest"]
			}
		}
		copyItem["values"] = sampled
		limited = append(limited, copyItem)
	}
	copyObject := map[string]any{}
	for k, v := range object {
		copyObject[k] = v
	}
	copyObject["result"] = limited
	if len(results) > maxResultItems {
		copyObject["truncated_series"] = len(results) - maxResultItems
	}
	return copyObject
}
func summarizePoints(values []any) map[string]any {
	summary := map[string]any{"first": nil, "latest": nil, "min": nil, "max": nil, "sample_count": 0}
	minimum, maximum := 0.0, 0.0
	for _, raw := range values {
		point, ok := raw.([]any)
		if !ok || len(point) < 2 {
			continue
		}
		number, err := finiteNumber(point[1], "")
		if err != nil {
			continue
		}
		if summary["sample_count"] == 0 {
			summary["first"] = raw
			summary["min"] = raw
			summary["max"] = raw
			minimum, maximum = number, number
		}
		if number < minimum {
			minimum = number
			summary["min"] = raw
		}
		if number > maximum {
			maximum = number
			summary["max"] = raw
		}
		summary["latest"] = raw
		summary["sample_count"] = summary["sample_count"].(int) + 1
	}
	return summary
}
