package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const maxUpstreamBytes = 2 << 20

type SarashinaClient struct {
	Endpoint, APIKey, Model string
	HTTPClient              *http.Client
}

func (c *SarashinaClient) Chat(ctx context.Context, messages []Message, tools []ToolDefinition, toolChoice string) (Message, error) {
	var zero Message
	payload := map[string]any{"model": c.Model, "messages": messages, "max_completion_tokens": 4096, "reasoning_effort": "low"}
	if len(tools) > 0 {
		payload["tools"] = tools
		if toolChoice == "" {
			toolChoice = "auto"
		}
		payload["tool_choice"] = toolChoice
	}
	encoded, _ := json.Marshal(payload)
	httpClient := c.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{}
	}
	for attempt := 0; attempt < 3; attempt++ {
		requestCtx, cancel := context.WithTimeout(ctx, 120*time.Second)
		req, err := http.NewRequestWithContext(requestCtx, http.MethodPost, strings.TrimRight(c.Endpoint, "/")+"/chat/completions", bytes.NewReader(encoded))
		if err != nil {
			cancel()
			return zero, upstreamError(upstreamUnavailableMessage, 502)
		}
		req.Header.Set("Authorization", "Bearer "+c.APIKey)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "sbintuitions-monitor-app/1.0")
		resp, err := httpClient.Do(req)
		if err != nil {
			cancel()
			if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
				return zero, upstreamError(requestTimeoutMessage, 504)
			}
			return zero, upstreamError(upstreamUnavailableMessage, 502)
		}
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, maxUpstreamBytes+1))
		retryAfter := resp.Header.Get("Retry-After")
		resp.Body.Close()
		cancel()
		if readErr != nil || len(body) > maxUpstreamBytes {
			return zero, upstreamError(upstreamUnavailableMessage, 502)
		}
		if resp.StatusCode == 429 && attempt < 2 {
			wait := time.Duration(1<<attempt) * time.Second
			if seconds, err := strconv.ParseFloat(retryAfter, 64); err == nil && seconds >= 0 {
				wait = time.Duration(seconds * float64(time.Second))
			}
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				return zero, upstreamError(requestTimeoutMessage, 504)
			case <-timer.C:
			}
			continue
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			switch {
			case resp.StatusCode == 429:
				return zero, upstreamError("Sarashina API の利用上限を超えました。しばらくして再度お試しください。", 429)
			case resp.StatusCode == 503:
				return zero, upstreamError(upstreamUnavailableMessage, 503)
			case resp.StatusCode == 504:
				return zero, upstreamError(upstreamUnavailableMessage, 504)
			case resp.StatusCode >= 500:
				return zero, upstreamError(upstreamUnavailableMessage, 502)
			default:
				return zero, userError(fmt.Sprintf("Sarashina API エラー (HTTP %d)。モデル名・APIキー・利用上限を確認してください。", resp.StatusCode))
			}
		}
		var result struct {
			Choices []struct {
				Message json.RawMessage `json:"message"`
			} `json:"choices"`
		}
		if json.Unmarshal(body, &result) != nil || len(result.Choices) == 0 {
			return zero, upstreamError(upstreamUnavailableMessage, 502)
		}
		var message Message
		if json.Unmarshal(result.Choices[0].Message, &message) != nil {
			return zero, upstreamError(upstreamUnavailableMessage, 502)
		}
		clean := make([]ToolCall, 0, len(message.ToolCalls))
		for _, call := range message.ToolCalls {
			if call.Function.Name != "" {
				clean = append(clean, call)
			}
		}
		if message.ToolCalls != nil {
			message.ToolCalls = clean
		}
		return message, nil
	}
	return zero, upstreamError("Sarashina API の利用上限を超えました。しばらくして再度お試しください。", 429)
}
