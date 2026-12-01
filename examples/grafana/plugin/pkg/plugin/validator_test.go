package plugin

import (
	"strings"
	"testing"
)

func TestValidateFinalAnswerDistinguishesViolationsAndWarnings(t *testing.T) {
	for _, tc := range []struct {
		name, answer       string
		queries            []string
		violation, warning string
	}{
		{"good", `GPU: 42℃; PromQL: DCGM_FI_DEV_GPU_TEMP{instance="node-exporter:9100"}`, []string{`DCGM_FI_DEV_GPU_TEMP{instance="node-exporter:9100"}`}, "", ""},
		{"selector", `DCGM_FI_DEV_GPU_TEMP{job="gpu"} > 60`, []string{"DCGM_FI_DEV_GPU_TEMP"}, "未実行", ""},
		{"threshold", "node_memory_MemAvailable_bytes < 100", []string{"node_memory_MemAvailable_bytes"}, "未実行", ""},
		{"internal", "gpu_temperature_c は42℃ DCGM_FI_DEV_GPU_TEMP", []string{"DCGM_FI_DEV_GPU_TEMP"}, "内部key", ""},
		{"empty", "   ", []string{"up"}, "回答が空", ""},
		{"missing executed", "CPUは10%です", []string{"up"}, "", "PromQL"},
		{"long", strings.Repeat("あ", 1201) + " up", []string{"up"}, "", "冗長"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			violations, warnings := validateFinalAnswer(tc.answer, testQueries(tc.queries))
			if tc.violation == "" && len(violations) > 0 {
				t.Errorf("violations=%v", violations)
			}
			if tc.violation != "" && !containsText(violations, tc.violation) {
				t.Errorf("violations=%v", violations)
			}
			if tc.warning == "" && len(warnings) > 0 {
				t.Errorf("warnings=%v", warnings)
			}
			if tc.warning != "" && !containsText(warnings, tc.warning) {
				t.Errorf("warnings=%v", warnings)
			}
		})
	}
	violations, _ := validateFinalAnswer(`node_cpu_seconds_total{mode="idle"}`, testQueries([]string{`100 * (1 - avg by(instance)(rate(node_cpu_seconds_total{mode="idle"}[5m])))`}))
	if len(violations) > 0 {
		t.Errorf("whitespace mismatch: %v", violations)
	}
}

func TestValidateFinalAnswerRejectsUnexecutedMetricAssertionsAndFunctions(t *testing.T) {
	for _, tc := range []struct {
		name    string
		answer  string
		queries []string
	}{
		{"bare metric numerical assertion without observations", `node_cpu_seconds_total は 42 です`, nil},
		{"bare metric numerical assertion after another query", `node_cpu_seconds_total は 42 です。実行したPromQL: up`, []string{`up`}},
		{"unexecuted colon metric", `job:latency:ratio は 0.42 です。実行したPromQL: up`, []string{`up`}},
		{"unexecuted function", `未実行の例: rate(node_cpu_seconds_total[5m])`, []string{`up`}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			violations, _ := validateFinalAnswer(tc.answer, testQueries(tc.queries))
			if !containsText(violations, "未実行") {
				t.Fatalf("violations=%v", violations)
			}
		})
	}
}

func TestValidateFinalAnswerAllowsExecutedMetricsAndQualitativeDiscussion(t *testing.T) {
	for _, tc := range []struct {
		name    string
		answer  string
		queries []string
	}{
		{"metric collected by executed function", `node_cpu_seconds_total は 42 です。実行したPromQL: rate(node_cpu_seconds_total[5m])`, []string{`rate(node_cpu_seconds_total[5m])`}},
		{"executed raw function", `実行したPromQL: rate(node_cpu_seconds_total[5m])`, []string{`rate(node_cpu_seconds_total[5m])`}},
		{"qualitative metric discussion", `node_cpu_seconds_total の意味を説明します。実行したPromQL: up`, []string{`up`}},
		{"executed bare metric", `up は 42 です。実行したPromQL: up`, []string{`up`}},
		{"executed colon metric", `job:latency:ratio は 0.42 です。実行したPromQL: job:latency:ratio`, []string{`job:latency:ratio`}},
		{"ordinary textual numbers", `対象は42台です`, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			violations, _ := validateFinalAnswer(tc.answer, testQueries(tc.queries))
			if len(violations) != 0 {
				t.Fatalf("violations=%v", violations)
			}
		})
	}
}

func TestValidateFinalAnswerIgnoresPrometheusReservedTokensAsMetricCandidates(t *testing.T) {
	violations, warnings := validateFinalAnswer("rate は 42 です。対象は 2 台です", nil)
	if len(violations) != 0 || len(warnings) != 0 {
		t.Fatalf("violations=%v warnings=%v", violations, warnings)
	}
}

func TestValidateFinalAnswerAllowsPromQLHeadingAndUnixTimestamp(t *testing.T) {
	answer := "**実行したPromQL**  \n```\n100 * (1 - avg by(instance)(rate(node_cpu_seconds_total{mode=\"idle\"}[5m])))\n```"
	queries := testQueries([]string{`100 * (1 - avg by(instance)(rate(node_cpu_seconds_total{mode="idle"}[5m])))`})
	if violations, _ := validateFinalAnswer(answer, queries); len(violations) != 0 {
		t.Fatalf("PromQL heading violations=%v", violations)
	}
	answer = "- timestamp: 1795963458.191\n- 実行したPromQL: up"
	if violations, _ := validateFinalAnswer(answer, testQueries([]string{"up"})); len(violations) != 0 {
		t.Fatalf("Unix timestamp violations=%v", violations)
	}
}

func TestValidateFinalAnswerRejectsHyphenPrefixedUnexecutedMetricAssertions(t *testing.T) {
	for _, tc := range []struct {
		name   string
		answer string
		metric string
	}{
		{"Japanese copula", `-up は 42 です。実行したPromQL: node_cpu_seconds_total`, "up"},
		{"colon", `-up:42。実行したPromQL: node_cpu_seconds_total`, "up"},
		{"ambiguous host and port without instance context", `-host:42。実行したPromQL: node_cpu_seconds_total`, "host"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			violations, _ := validateFinalAnswer(tc.answer, testQueries([]string{`node_cpu_seconds_total`}))
			if !containsText(violations, "未実行のmetric") || !containsText(violations, tc.metric) {
				t.Fatalf("violations=%v, want unexecuted metric %q", violations, tc.metric)
			}
		})
	}
}

func TestValidateFinalAnswerAllowsRFC3339ObservationTime(t *testing.T) {
	answer := `観測時刻: 2026-11-27T04:20:33Z。実行したPromQL: up`
	violations, _ := validateFinalAnswer(answer, testQueries([]string{`up`}))
	if len(violations) != 0 {
		t.Fatalf("violations=%v", violations)
	}
}

func TestValidateFinalAnswerAllowsUTCObservationTime(t *testing.T) {
	for _, answer := range []string{
		`観測時刻: UTC:12:30:41。実行したPromQL: up`,
		`観測時刻: UTC:2026-11-29 12:30:41。実行したPromQL: up`,
	} {
		violations, _ := validateFinalAnswer(answer, testQueries([]string{`up`}))
		if len(violations) != 0 {
			t.Errorf("answer=%q violations=%v", answer, violations)
		}
	}
}

func TestValidateFinalAnswerAllowsZonePrefixedTimeAfterMetadataLabel(t *testing.T) {
	for _, answer := range []string{
		`観測時刻:UTC:12:30:41。実行したPromQL: up`,
		`観測時刻:JST:2026-11-29 12:30:41。実行したPromQL: up`,
	} {
		violations, _ := validateFinalAnswer(answer, testQueries([]string{`up`}))
		if len(violations) != 0 {
			t.Errorf("answer=%q violations=%v", answer, violations)
		}
	}
}

func TestValidateFinalAnswerAllowsObservationTimeWithoutPromQLFalsePositive(t *testing.T) {
	for _, observationTime := range []string{
		`12:30:41 (UTC)`,
		`12:30:41（JST）`,
		`12:30:41 UTC`,
		`12:30:41 JST`,
		`2026-11-29 12:30:41 (UTC)`,
	} {
		t.Run(observationTime, func(t *testing.T) {
			answer := "負荷平均: 0.52 (instance=node-exporter:9100)\n観測時刻: " + observationTime + "\n実行したPromQL: node_load1"
			violations, _ := validateFinalAnswer(answer, testQueries([]string{`node_load1`}))
			if len(violations) != 0 {
				t.Fatalf("answer=%q violations=%v", answer, violations)
			}
		})
	}
}

func TestValidateFinalAnswerRejectsMetricSuffixedObservationTimezones(t *testing.T) {
	for _, tc := range []struct {
		answer string
		metric string
	}{
		{`node_cpu_UTC:12:30:41。実行したPromQL: up`, "node_cpu_UTC"},
		{`node_cpu_JST:12:30:41。実行したPromQL: up`, "node_cpu_JST"},
		{`node_cpu:UTC:12:30:41。実行したPromQL: up`, "node_cpu:UTC"},
		{`node_cpu:JST:12:30:41。実行したPromQL: up`, "node_cpu:JST"},
	} {
		violations, _ := validateFinalAnswer(tc.answer, testQueries([]string{`up`}))
		if !containsText(violations, "未実行のmetric") || !containsText(violations, tc.metric) {
			t.Errorf("answer=%q violations=%v, want unexecuted metric %q", tc.answer, violations, tc.metric)
		}
	}
}

func TestValidateFinalAnswerAllowsObservedInstanceMetadata(t *testing.T) {
	answer := `観測対象: instance=node-exporter:9100。実行したPromQL: up`
	violations, _ := validateFinalAnswer(answer, testQueries([]string{`up`}))
	if len(violations) != 0 {
		t.Fatalf("violations=%v", violations)
	}
}

func TestValidateFinalAnswerAllowsQuotedObservedInstanceMetadata(t *testing.T) {
	answer := `観測対象: instance="node-exporter:9100"。実行したPromQL: up`
	violations, _ := validateFinalAnswer(answer, testQueries([]string{`up`}))
	if len(violations) != 0 {
		t.Fatalf("violations=%v", violations)
	}
}

func TestValidateFinalAnswerRejectsUnexecutedMetricAssertionWithQuotedInstance(t *testing.T) {
	answer := `node_cpu_seconds_total は 42 です (instance="node-exporter:9100")。実行したPromQL: up`
	violations, _ := validateFinalAnswer(answer, testQueries([]string{`up`}))
	if !containsText(violations, "未実行のmetric") || !containsText(violations, "node_cpu_seconds_total") {
		t.Fatalf("violations=%v, want unexecuted metric node_cpu_seconds_total", violations)
	}
}

func testQueries(expressions []string) []Query {
	queries := make([]Query, len(expressions))
	for i, expr := range expressions {
		queries[i].Expr = expr
	}
	return queries
}
func containsText(values []string, text string) bool {
	for _, value := range values {
		if strings.Contains(value, text) {
			return true
		}
	}
	return false
}
