package plugin

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

var (
	selectorExpr         = regexp.MustCompile(`[a-zA-Z_:][a-zA-Z0-9_:]*\{[^{}]*\}`)
	comparisonExpr       = regexp.MustCompile(`[a-zA-Z_:][a-zA-Z0-9_:]*(?:\{[^{}]*\})?\s*(?:>=|<=|>|<)\s*-?[0-9]+(?:\.[0-9]+)?`)
	functionExpr         = regexp.MustCompile(`[a-zA-Z_:][a-zA-Z0-9_:]*\s*\(\s*[a-zA-Z_:][a-zA-Z0-9_:]*(?:\{[^{}]*\})?\s*(?:\[[0-9]+(?:\.[0-9]+)?[smhdwy]\]\s*)?\)`)
	metricAssertionExpr  = regexp.MustCompile(`(?:^|[^a-zA-Z0-9_:])([a-zA-Z_:][a-zA-Z0-9_:]*)\s*(?:は|が|=|＝|:|：)\s*(?:約|およそ)?\s*-?[0-9]+(?:\.[0-9]+)?`)
	rfc3339Expr          = regexp.MustCompile(`(?:^|[^0-9A-Za-z])([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2}))(?:$|[^0-9A-Za-z])`)
	observationTimeExpr  = regexp.MustCompile(`(?:^|[^a-zA-Z0-9_:]|観測時刻:)(?:(?:UTC|JST):(?:[0-9]{4}-[0-9]{2}-[0-9]{2} )?[0-9]{2}:[0-9]{2}:[0-9]{2}|(?:[0-9]{4}-[0-9]{2}-[0-9]{2} )?[0-9]{2}:[0-9]{2}:[0-9]{2}(?:[ 	]*(?:\((?:UTC|JST)\)|（(?:UTC|JST)）)|[ 	]+(?:UTC|JST)))`)
	instanceHostPortExpr = regexp.MustCompile(`(?:^|[^a-zA-Z0-9_])instance="?([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*:[0-9]{1,5})(?:$|[^0-9A-Za-z_-])`)
	internalMetricKey    = regexp.MustCompile(`\bgpu_temperature_c\b`)
	metricInAnswer       = regexp.MustCompile(`[a-zA-Z_:][a-zA-Z0-9_:]*`)
	numberInAnswer       = regexp.MustCompile(`-?[0-9]+(?:\.[0-9]+)?`)
	spacePattern         = regexp.MustCompile(`\s+`)
)

var prometheusNonMetricTokens = map[string]bool{
	"and": true, "or": true, "unless": true, "by": true, "without": true,
	"on": true, "ignoring": true, "group_left": true, "group_right": true,
	"offset": true, "bool": true, "rate": true, "irate": true, "increase": true,
	"sum": true, "avg": true, "min": true, "max": true, "count": true,
	"CPU": true, "GPU": true, "PromQL": true, "timestamp": true,
}

func metricCandidate(value string) bool {
	return value != "" && !prometheusNonMetricTokens[value]
}

func containsMetricCandidate(answer string) bool {
	for _, candidate := range metricInAnswer.FindAllString(answer, -1) {
		if metricCandidate(candidate) {
			return true
		}
	}
	return false
}

func normalizeExpr(value string) string { return spacePattern.ReplaceAllString(value, "") }

func withoutObservationTimes(answer string) string {
	masked := []byte(answer)
	mask := func(start, end int) {
		for i := start; i < end; i++ {
			masked[i] = ' '
		}
	}
	for _, match := range rfc3339Expr.FindAllStringSubmatchIndex(answer, -1) {
		if _, err := time.Parse(time.RFC3339, answer[match[2]:match[3]]); err == nil {
			mask(match[2], match[3])
		}
	}
	for _, match := range observationTimeExpr.FindAllStringIndex(answer, -1) {
		mask(match[0], match[1])
	}
	return string(masked)
}

func withoutObservationMetadata(answer string) string {
	masked := []byte(withoutObservationTimes(answer))
	answer = string(masked)
	mask := func(start, end int) {
		for i := start; i < end; i++ {
			masked[i] = ' '
		}
	}
	for _, match := range instanceHostPortExpr.FindAllStringSubmatchIndex(answer, -1) {
		hostPort := answer[match[2]:match[3]]
		separator := strings.LastIndexByte(hostPort, ':')
		port, err := strconv.ParseUint(hostPort[separator+1:], 10, 16)
		if err == nil && port > 0 {
			mask(match[2], match[3])
		}
	}
	return string(masked)
}

func validateFinalAnswer(answer string, queries []Query) ([]string, []string) {
	warnings := []string{}
	if strings.TrimSpace(answer) == "" {
		return []string{"回答が空です"}, warnings
	}
	violations := []string{}
	normalizedQueries := make([]string, len(queries))
	for i, q := range queries {
		normalizedQueries[i] = normalizeExpr(q.Expr)
	}
	timeMaskedAnswer := withoutObservationTimes(answer)
	matches := append(selectorExpr.FindAllString(timeMaskedAnswer, -1), comparisonExpr.FindAllString(timeMaskedAnswer, -1)...)
	matches = append(matches, functionExpr.FindAllString(timeMaskedAnswer, -1)...)
	for _, expr := range matches {
		normalized := normalizeExpr(expr)
		found := false
		for _, query := range normalizedQueries {
			if strings.Contains(query, normalized) {
				found = true
				break
			}
		}
		if !found {
			violations = append(violations, "未実行のPromQL式を含んでいます: "+strings.TrimSpace(expr))
		}
	}
	assertionAnswer := withoutObservationMetadata(answer)
	for _, match := range metricAssertionExpr.FindAllStringSubmatch(assertionAnswer, -1) {
		metric := match[1]
		if !metricCandidate(metric) {
			continue
		}
		executed := false
		boundary := regexp.MustCompile(`(^|[^a-zA-Z0-9_:])` + regexp.QuoteMeta(metric) + `($|[^a-zA-Z0-9_:])`)
		for _, query := range queries {
			if boundary.MatchString(query.Expr) {
				executed = true
				break
			}
		}
		if !executed {
			violations = append(violations, "未実行のmetricに対する数値断言を含んでいます: "+metric)
		}
	}
	if internalMetricKey.MatchString(answer) {
		violations = append(violations, "内部keyを実metric名として出しています: gpu_temperature_c")
	}
	if len(queries) > 0 {
		found := false
		normalizedAnswer := normalizeExpr(answer)
		for _, query := range queries {
			if strings.Contains(normalizedAnswer, normalizeExpr(query.Expr)) {
				found = true
				break
			}
		}
		if !found {
			warnings = append(warnings, "実行したPromQLが回答に含まれていません")
		}
	} else if containsMetricCandidate(answer) && numberInAnswer.MatchString(answer) {
		warnings = append(warnings, "観測なしでmetric名/数値を含む回答です")
	}
	if length := utf8.RuneCountInString(answer); length > 1200 {
		warnings = append(warnings, fmt.Sprintf("回答が冗長です (%d字)", length))
	}
	return violations, warnings
}
