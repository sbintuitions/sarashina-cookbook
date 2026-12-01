package plugin

import (
	"regexp"
	"testing"
)

func TestSystemStatusDescriptionIsHostSemantic(t *testing.T) {
	const want = "ホストのCPU、メモリ、ディスクの現在値と、DCGM exporterがあればGPUの値を取得する"
	for _, definition := range toolDefinitions() {
		if definition.Function.Name == "system_status" {
			if definition.Function.Description != want {
				t.Fatalf("system_status description = %q, want %q", definition.Function.Description, want)
			}
			return
		}
	}
	t.Fatal("system_status tool definition is missing")
}

func TestPromptAnswerExamplesUseExporterSpecificInstances(t *testing.T) {
	expectedInstances := []string{
		"instance=dcgm-exporter:9400",
		"instance=node-exporter:9100",
		"instance=node-exporter:9100",
	}
	instances := regexp.MustCompile(`instance=[a-z0-9.-]+:[0-9]+`).FindAllString(systemPrompt, -1)
	if got, want := len(instances), len(expectedInstances); got != want {
		t.Fatalf("answer example instances = %d, want %d", got, want)
	}
	for i, instance := range instances {
		if instance != expectedInstances[i] {
			t.Errorf("answer example instance %d = %q, want %q", i, instance, expectedInstances[i])
		}
	}
}
