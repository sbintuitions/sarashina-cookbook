package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

const (
	maxAgentRounds     = 8
	maxAgentDuration   = 300 * time.Second
	maxToolResultBytes = 12000
)

type toolExecutor interface {
	Dispatch(context.Context, string, map[string]any, ToolOptions) (any, error)
}
type AgentOptions struct {
	Now        func() time.Time
	OnProgress func(map[string]any)
}
type AgentResult struct {
	Answer   string
	Queries  []Query
	Evidence []map[string]any
}

func runAgent(parent context.Context, model modelClient, prometheus toolExecutor, question string, history []Message, timeRange map[string]any, options AgentOptions) (result AgentResult, err error) {
	ctx, cancel := context.WithTimeout(parent, maxAgentDuration)
	defer cancel()
	now := options.Now
	if now == nil {
		now = time.Now
	}
	started := now()
	messages := []Message{{Role: "system", Content: stringPtr(systemPrompt + "\nサーバ現在時刻 (UTC): " + started.UTC().Format(time.RFC3339Nano))}}
	messages = append(messages, history...)
	messages = append(messages, Message{Role: "user", Content: stringPtr(question)})
	defer func() {
		if public, ok := err.(*PublicError); ok {
			public.Queries = append([]Query(nil), result.Queries...)
			public.Evidence = safeEvidence(result.Evidence)
		}
	}()
	emptyRetried, violationRetried := false, false
	for round := 0; round < maxAgentRounds; round++ {
		if err = ctx.Err(); err != nil {
			return result, upstreamError(requestTimeoutMessage, 504)
		}
		choice := "auto"
		if round == 0 {
			choice = "required"
		}
		var message Message
		message, err = model.Chat(ctx, messages, toolDefinitions(), choice)
		if err != nil {
			return result, err
		}
		messages = append(messages, message)
		calls := message.ToolCalls
		if round == 0 && len(calls) == 0 {
			message, err = model.Chat(ctx, messages, toolDefinitions(), "required")
			if err != nil {
				return result, err
			}
			messages = append(messages, message)
			calls = message.ToolCalls
			if len(calls) == 0 {
				return result, userError("モデルが観測なしに回答しました。質問を変えて再度お試しください。")
			}
		}
		if len(calls) == 0 {
			if message.Content == nil || *message.Content == "" {
				if emptyRetried {
					return result, userError("Sarashinaから回答本文を取得できませんでした。もう一度お試しください。")
				}
				emptyRetried = true
				messages = append(messages, Message{Role: "user", Content: stringPtr("回答本文が空でした。これまでの観測結果だけを使って、ユーザの質問への回答を日本語で書いてください。ツールを追加で呼び出さないでください。")})
				retry, callErr := model.Chat(ctx, messages, nil, "")
				if callErr != nil {
					return result, callErr
				}
				if retry.Content != nil && *retry.Content != "" && len(retry.ToolCalls) == 0 {
					violations, _ := validateFinalAnswer(*retry.Content, result.Queries)
					if len(violations) == 0 {
						result.Answer = *retry.Content
						return result, nil
					}
				}
				return result, userError("回答の検証に失敗しました。もう一度お試しください。")
			}
			violations, warnings := validateFinalAnswer(*message.Content, result.Queries)
			status := "ok"
			if len(violations) > 0 {
				status = "error"
			}
			result.Evidence = append(result.Evidence, map[string]any{"id": "validate_final_answer", "name": "validate_final_answer", "arguments": map[string]any{"violations": violations, "warnings": warnings}, "status": status, "elapsed_seconds": 0.0})
			if len(violations) > 0 && !violationRetried {
				violationRetried = true
				messages = append(messages, Message{Role: "user", Content: stringPtr("回答に禁止事項があります: " + strings.Join(violations, "、") + "。toolで実行済みの観測結果だけを使い、実行済みPromQLをそのまま引用してユーザの質問への回答を日本語で書き直してください。ツールを追加で呼び出さないでください。")})
				retry, callErr := model.Chat(ctx, messages, nil, "")
				if callErr != nil {
					return result, callErr
				}
				if retry.Content != nil && *retry.Content != "" && len(retry.ToolCalls) == 0 {
					retryViolations, _ := validateFinalAnswer(*retry.Content, result.Queries)
					if len(retryViolations) == 0 {
						result.Answer = *retry.Content
						return result, nil
					}
				}
				return result, userError("回答の検証に失敗しました。もう一度お試しください。")
			}
			result.Answer = *message.Content
			return result, nil
		}
		for _, call := range calls {
			name := call.Function.Name
			startedTool := time.Now()
			roundNumber := round + 1
			if options.OnProgress != nil {
				options.OnProgress(map[string]any{"round": roundNumber, "tool_name": name, "status": "running", "elapsed_seconds": 0.0})
			}
			arguments := map[string]any{}
			content := ""
			toolStatus := "ok"
			decodeErr := decodeArguments(call.Function.Arguments, &arguments)
			if decodeErr != nil {
				toolStatus = "error"
				content = "tool error: ツール引数が不正です: " + decodeErr.Error()
			} else {
				var value any
				value, err = prometheus.Dispatch(ctx, name, arguments, ToolOptions{Question: question, TimeRange: timeRange, Now: now, OnObservation: func(observation Query) {
					result.Queries = append(result.Queries, observation)
				}})
				if err != nil {
					if public, ok := err.(*PublicError); ok && public.Category != "" {
						return result, err
					}
					toolStatus = "error"
					content = "tool error: " + err.Error()
				} else {
					content = serializeToolResult(value)
				}
			}
			elapsed := time.Since(startedTool).Seconds()
			if elapsed < 0 {
				elapsed = 0
			}
			evidence := map[string]any{"id": call.ID, "name": name, "arguments": arguments, "status": toolStatus, "elapsed_seconds": elapsed}
			result.Evidence = append(result.Evidence, evidence)
			messages = append(messages, Message{Role: "tool", ToolCallID: call.ID, Content: stringPtr(content)})
			if options.OnProgress != nil {
				options.OnProgress(map[string]any{"round": roundNumber, "tool_name": name, "status": toolStatus, "elapsed_seconds": elapsed})
			}
		}
	}
	return result, userError("調査のステップ上限に達しました。質問を絞って再度お試しください。")
}

func decodeArguments(raw string, target *map[string]any) error {
	if strings.TrimSpace(raw) == "" {
		raw = "{}"
	}
	var value any
	if err := decodeSingleJSON([]byte(raw), &value); err != nil {
		return fmt.Errorf("invalid arguments: %w", err)
	}
	object, ok := value.(map[string]any)
	if !ok {
		return fmt.Errorf("arguments not object")
	}
	*target = object
	return nil
}
func safeEvidence(evidence []map[string]any) []map[string]any {
	safe := make([]map[string]any, 0, len(evidence))
	allowed := map[string]bool{"query": true, "minutes": true, "start": true, "end": true, "step": true, "metric": true, "label": true, "uid": true}
	for _, entry := range evidence {
		clean := map[string]any{}
		for _, key := range []string{"id", "name", "arguments", "status", "elapsed_seconds"} {
			if value, ok := entry[key]; ok {
				clean[key] = value
			}
		}
		if entry["status"] == "ok" {
			if args, ok := clean["arguments"].(map[string]any); ok {
				filtered := map[string]any{}
				for key, value := range args {
					if allowed[key] {
						filtered[key] = value
					}
				}
				clean["arguments"] = filtered
			}
		}
		safe = append(safe, clean)
	}
	return safe
}

func serializeToolResult(result any) string {
	compact := boundedPrometheusResult(result)
	encoded, _ := json.Marshal(compact)
	if len(encoded) <= maxToolResultBytes {
		return string(encoded)
	}
	if object, ok := compact.(map[string]any); ok {
		if results, ok := object["result"].([]any); ok {
			for _, raw := range results {
				if item, ok := raw.(map[string]any); ok {
					if values, ok := item["values"].([]any); ok && len(values) > 1 {
						item["values"] = values[len(values)-1:]
					}
				}
			}
			encoded, _ = json.Marshal(compact)
			if len(encoded) <= maxToolResultBytes {
				return string(encoded)
			}
			fallback := map[string]any{"resultType": object["resultType"], "result": []any{}}
			if observedAt, exists := object["ObservedAt"]; exists {
				fallback["ObservedAt"] = observedAt
			}
			retained := []any{}
			omitted := 0
			for _, raw := range results {
				item, ok := raw.(map[string]any)
				if !ok {
					continue
				}
				identity := map[string]any{}
				if metric, ok := item["metric"].(map[string]any); ok {
					for _, key := range []string{"__name__", "instance", "job", "node", "device", "mountpoint"} {
						if value, exists := metric[key]; exists {
							identity[key] = value
						}
					}
				}
				reduced := map[string]any{"metric": identity}
				for _, key := range []string{"summary", "value"} {
					if value, exists := item[key]; exists {
						reduced[key] = value
					}
				}
				retained = append(retained, reduced)
			}
			fallback["result"] = retained
			encoded, _ = json.Marshal(fallback)
			if len(encoded) > maxToolResultBytes {
				kept := []any{}
				omitted = 0
				for _, item := range retained {
					candidate := append(append([]any(nil), kept...), item)
					fallback["result"] = candidate
					fallback["omitted_series_count"] = len(retained) - len(candidate)
					trial, _ := json.Marshal(fallback)
					if len(trial) > maxToolResultBytes {
						omitted++
					} else {
						kept = candidate
					}
				}
				fallback["result"] = kept
				fallback["omitted_series_count"] = omitted
				if omitted > 0 {
					fallback["truncated"] = "series metadata exceeded the byte limit"
				}
				encoded, _ = json.Marshal(fallback)
			}
			if len(encoded) <= maxToolResultBytes {
				return string(encoded)
			}
		}
	}
	reduced := map[string]any{"error": "tool result exceeded the byte limit; narrow the query"}
	encoded, _ = json.Marshal(reduced)
	return string(bytes.TrimSpace(encoded))
}
