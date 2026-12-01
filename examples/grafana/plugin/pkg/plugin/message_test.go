package plugin

import (
	"encoding/json"
	"testing"
)

func TestMessageJSONOmitsAbsentToolCallsButPreservesEmptyList(t *testing.T){
	without,_:=json.Marshal(Message{Role:"user",Content:stringPtr("q")})
	if string(without)!=`{"role":"user","content":"q"}`{t.Fatalf("unexpected null tool_calls: %s",without)}
	with,_:=json.Marshal(Message{Role:"assistant",Content:stringPtr("ok"),ToolCalls:[]ToolCall{}})
	if string(with)!=`{"role":"assistant","content":"ok","tool_calls":[]}`{t.Fatalf("empty list lost: %s",with)}
}
