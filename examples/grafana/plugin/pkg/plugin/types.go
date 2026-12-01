package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"unicode/utf8"
)

const (
	requestTimeoutMessage      = "調査がタイムアウトしました。質問を絞って再度お試しください。"
	upstreamUnavailableMessage = "Sarashina API から有効な回答を受け取れませんでした。接続先と SARASHINA_MODEL を確認してください。"
)

type PublicError struct {
	Message          string
	Status           int
	Category         string
	MalformedRequest bool
	Queries          []Query
	Evidence         []map[string]any
}

func (e *PublicError) Error() string        { return e.Message }
func userError(message string) *PublicError { return &PublicError{Message: message, Status: 400} }
func upstreamError(message string, status int) *PublicError {
	category := "upstream_unavailable"
	if status == 429 {
		category = "rate_limit"
	} else if status == 504 {
		category = "timeout"
	}
	return &PublicError{Message: message, Status: status, Category: category}
}

func stringPtr(s string) *string { return &s }

func decodeSingleJSON(data []byte, target any) error {
	if !utf8.Valid(data) {
		return fmt.Errorf("invalid JSON: input must be UTF-8")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if err := decoder.Decode(target); err != nil {
		return fmt.Errorf("invalid JSON: %w", err)
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		if err == nil {
			return fmt.Errorf("invalid JSON: multiple values")
		}
		return fmt.Errorf("invalid JSON trailing data: %w", err)
	}
	return nil
}

type Message struct {
	Role       string     `json:"role,omitempty"`
	Content    *string    `json:"content"`
	ToolCalls  []ToolCall `json:"tool_calls"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
}

func (m Message) MarshalJSON() ([]byte, error) {
	type plainMessage Message
	if m.ToolCalls != nil {
		return json.Marshal(plainMessage(m))
	}
	return json.Marshal(struct {
		Role       string  `json:"role,omitempty"`
		Content    *string `json:"content"`
		ToolCallID string  `json:"tool_call_id,omitempty"`
	}{Role: m.Role, Content: m.Content, ToolCallID: m.ToolCallID})
}

type ToolCall struct {
	ID       string       `json:"id,omitempty"`
	Type     string       `json:"type,omitempty"`
	Function FunctionCall `json:"function"`
}
type FunctionCall struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}
type ToolDefinition struct {
	Type     string       `json:"type"`
	Function ToolFunction `json:"function"`
}
type ToolFunction struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Parameters  map[string]any `json:"parameters"`
}
type Query struct {
	Expr       string  `json:"expr"`
	URL        string  `json:"url"`
	ObservedAt string  `json:"observed_at,omitempty"`
	Start      float64 `json:"-"`
	End        float64 `json:"-"`
	Step       float64 `json:"-"`
}
type modelClient interface {
	Chat(ctx context.Context, messages []Message, tools []ToolDefinition, toolChoice string) (Message, error)
}
