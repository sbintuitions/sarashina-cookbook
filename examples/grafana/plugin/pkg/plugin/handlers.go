package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const maxRequestBytes = 262144

type chatInput struct {
	Question     string
	History      []Message
	DashboardUID string
	TimeRange    map[string]any
}

func readChatInput(w http.ResponseWriter, r *http.Request) (chatInput, error) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxRequestBytes))
	if err != nil {
		return chatInput{}, &PublicError{Message: "サイズが不正です", Status: 400, MalformedRequest: true}
	}
	var raw map[string]json.RawMessage
	if err := decodeSingleJSON(body, &raw); err != nil || raw == nil {
		return chatInput{}, &PublicError{Message: "JSON が不正です。単一のJSONオブジェクトをUTF-8で送信してください。", Status: 400, MalformedRequest: true}
	}
	var input chatInput
	if value, ok := raw["question"]; ok {
		_ = json.Unmarshal(value, &input.Question)
	}
	if value, ok := raw["dashboard_uid"]; ok && string(value) != "null" {
		if json.Unmarshal(value, &input.DashboardUID) != nil {
			return chatInput{}, userError("dashboard_uid は文字列で指定してください。")
		}
	}
	if value, ok := raw["time_range"]; ok && string(value) != "null" {
		if json.Unmarshal(value, &input.TimeRange) != nil {
			return chatInput{}, userError("時間範囲はオブジェクトで指定してください。")
		}
		if _, _, err := parseStructuredRange(input.TimeRange, time.Now()); err != nil {
			return chatInput{}, err
		}
	}
	if value, ok := raw["history"]; ok && string(value) != "null" {
		var entries []map[string]json.RawMessage
		if json.Unmarshal(value, &entries) != nil || len(entries) > 16 {
			return chatInput{}, userError("会話履歴が不正です。")
		}
		for _, entry := range entries {
			if len(entry) != 2 {
				return chatInput{}, userError("会話履歴が不正です。")
			}
			roleRaw, roleOK := entry["role"]
			contentRaw, contentOK := entry["content"]
			if !roleOK || !contentOK || string(contentRaw) == "null" {
				return chatInput{}, userError("会話履歴が不正です。")
			}
			var role, content string
			if json.Unmarshal(roleRaw, &role) != nil || json.Unmarshal(contentRaw, &content) != nil || (role != "user" && role != "assistant") || len([]rune(content)) > 10000 {
				return chatInput{}, userError("会話履歴が不正です。")
			}
			input.History = append(input.History, Message{Role: role, Content: stringPtr(content)})
		}
	}
	if strings.TrimSpace(input.Question) == "" {
		return chatInput{}, userError("質問を入力してください。")
	}
	input.Question = strings.TrimSpace(input.Question)
	return input, nil
}

func (a *App) configured() bool {
	return a.config.PrometheusURL != "" && a.config.SarashinaEndpoint != "" && a.config.Model != "" && a.config.APIKey != "" && a.model != nil && a.prometheus != nil
}
func (a *App) chat(w http.ResponseWriter, r *http.Request) {
	if !authorize(w, r, http.MethodPost) {
		return
	}
	if !a.configured() {
		writeJSONError(w, 503, "Sarashina monitor is not configured", nil)
		return
	}
	input, err := readChatInput(w, r)
	if err != nil {
		a.writeChatFailure(w, err)
		return
	}
	status, payload := a.executeChat(r.Context(), input, nil)
	writeLegacyJSON(w, status, payload)
}
func (a *App) chatStream(w http.ResponseWriter, r *http.Request) {
	if !authorize(w, r, http.MethodPost) {
		return
	}
	if !a.configured() {
		writeJSONError(w, 503, "Sarashina monitor is not configured", nil)
		return
	}
	input, err := readChatInput(w, r)
	if err != nil {
		var public *PublicError
		if errors.As(err, &public) && public.MalformedRequest {
			a.writeChatFailure(w, err)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache, no-store")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(200)
		encoded, _ := json.Marshal(map[string]string{"message": err.Error()})
		_, _ = fmt.Fprintf(w, "event: error\ndata: %s\n\n", encoded)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(200)
	flusher, _ := w.(http.Flusher)
	emit := func(event string, data map[string]any) {
		encoded, _ := json.Marshal(data)
		_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, encoded)
		if flusher != nil {
			flusher.Flush()
		}
	}
	_, payload := a.executeChat(r.Context(), input, emit)
	if status, ok := payload["_status"].(int); ok && status == 200 {
		emit("complete", map[string]any{"content": payload["answer"], "queries": payload["queries"], "evidence": payload["evidence"]})
	} else {
		delete(payload, "_status")
		emit("error", payload)
	}
}

func (a *App) executeChat(ctx context.Context, input chatInput, emit func(string, map[string]any)) (status int, payload map[string]any) {
	started := time.Now()
	select {
	case a.slots <- struct{}{}:
		defer func() { <-a.slots }()
	default:
		payload = map[string]any{"message": "同時調査数が上限です。しばらくして再度お試しください。", "_status": 429}
		return 429, payload
	}
	payload = map[string]any{}
	defer func() {
		if recovered := recover(); recovered != nil {
			status = 500
			payload = map[string]any{"message": "調査サービスでエラーが発生しました。しばらくして再度お試しください。", "_status": 500}
		}
	}()
	question := input.Question
	if input.DashboardUID != "" {
		question = "対象ダッシュボードのuidは「" + input.DashboardUID + "」。\n" + question
	}
	var progress func(map[string]any)
	if emit != nil {
		progress = func(data map[string]any) { emit("progress", data) }
	}
	result, err := runAgent(ctx, a.model, a.prometheus, question, input.History, input.TimeRange, AgentOptions{OnProgress: progress})
	if err != nil {
		return a.chatFailurePayload(err)
	}
	for i := range result.Queries {
		result.Queries[i].URL = exploreLink(result.Queries[i], a.config.PrometheusDatasourceUID)
		result.Queries[i].ObservedAt = time.Unix(int64(result.Queries[i].End), 0).UTC().Format(time.RFC3339)
	}
	history := input.History
	if len(history) > 14 {
		history = history[len(history)-14:]
	}
	publicHistory := make([]map[string]string, 0, len(history)+2)
	for _, message := range history {
		content := ""
		if message.Content != nil {
			content = *message.Content
		}
		publicHistory = append(publicHistory, map[string]string{"role": message.Role, "content": content})
	}
	publicHistory = append(publicHistory, map[string]string{"role": "user", "content": input.Question}, map[string]string{"role": "assistant", "content": result.Answer})
	return 200, map[string]any{"answer": result.Answer, "queries": result.Queries, "evidence": safeEvidence(result.Evidence), "elapsed_seconds": math.Max(0, time.Since(started).Seconds()), "history": publicHistory, "_status": 200}
}
func (a *App) chatFailurePayload(err error) (int, map[string]any) {
	if public, ok := err.(*PublicError); ok {
		status := public.Status
		if status == 0 {
			status = 400
		}
		payload := map[string]any{"message": public.Message, "_status": status}
		if public.Category != "" {
			payload["category"] = public.Category
			payload["error"] = map[string]any{"category": public.Category}
			for i := range public.Queries {
				public.Queries[i].URL = exploreLink(public.Queries[i], a.config.PrometheusDatasourceUID)
			}
			payload["queries"] = public.Queries
			payload["evidence"] = public.Evidence
		}
		return status, payload
	}
	return 500, map[string]any{"message": "調査サービスでエラーが発生しました。しばらくして再度お試しください。", "_status": 500}
}
func (a *App) writeChatFailure(w http.ResponseWriter, err error) {
	status, payload := a.chatFailurePayload(err)
	writeLegacyJSON(w, status, payload)
}
func writeLegacyJSON(w http.ResponseWriter, status int, payload map[string]any) {
	delete(payload, "_status")
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
func writeJSONError(w http.ResponseWriter, status int, message string, extra map[string]any) {
	payload := map[string]any{"message": message}
	for key, value := range extra {
		payload[key] = value
	}
	writeLegacyJSON(w, status, payload)
}

func exploreLink(query Query, datasourceUID string) string {
	if datasourceUID == "" {
		datasourceUID = "prometheus"
	}
	start, end := query.Start, query.End
	if end <= start {
		end = float64(time.Now().Unix())
		start = end - 1800
	}
	paneQuery := map[string]any{"expr": query.Expr, "refId": "A"}
	if query.Step > 0 {
		paneQuery["interval"] = formatFloat(query.Step) + "s"
	}
	pane := map[string]any{"datasource": datasourceUID, "queries": []any{paneQuery}, "range": map[string]string{"from": strconv.FormatInt(int64(start*1000), 10), "to": strconv.FormatInt(int64(end*1000), 10)}}
	var encoded strings.Builder
	encoder := json.NewEncoder(&encoded)
	encoder.SetEscapeHTML(false)
	_ = encoder.Encode(map[string]any{"main": pane})
	escaped := url.QueryEscape(strings.TrimSpace(encoded.String()))
	escaped = strings.ReplaceAll(escaped, "+", "%20")
	return "/explore?schemaVersion=1&panes=" + escaped
}
