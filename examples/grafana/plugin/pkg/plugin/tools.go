package plugin

func tool(name, description string, properties map[string]any, required []string) ToolDefinition {
	if required == nil {
		required = []string{}
	}
	return ToolDefinition{Type: "function", Function: ToolFunction{Name: name, Description: description, Parameters: map[string]any{"type": "object", "properties": properties, "required": required}}}
}
func toolDefinitions() []ToolDefinition {
	query := map[string]any{"query": map[string]any{"type": "string", "description": "実行する PromQL。読み取り専用"}}
	end := map[string]any{"type": "number"}
	rangeProperties := map[string]any{"query": query["query"], "minutes": map[string]any{"type": "integer", "default": 30}, "start": map[string]any{"type": "number"}, "end": end, "step": map[string]any{"type": "number"}}
	return []ToolDefinition{
		tool("system_status", "ホストのCPU、メモリ、ディスクの現在値と、DCGM exporterがあればGPUの値を取得する", map[string]any{}, nil),
		tool("query", "現在のメトリクスを PromQL で調べる", query, []string{"query"}),
		tool("query_range", "時系列傾向を調べる。start/endが質問にあればその両方を使う。無ければminutes(既定30)か、絶対Unix秒のstartとendを必ず両方指定する", rangeProperties, []string{"query"}),
		tool("describe_metric", "メトリクスを調べる", map[string]any{"metric": map[string]any{"type": "string"}}, []string{"metric"}),
		tool("label_values", "ラベルの取り得る値を調べる", map[string]any{"label": map[string]any{"type": "string"}}, []string{"label"}),
		tool("alerts", "アラートを調べる", map[string]any{}, nil),
	}
}
