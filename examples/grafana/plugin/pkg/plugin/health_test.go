package plugin

import (
	"context"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"strings"
	"testing"
)

func TestCheckHealthReportsOnlyConfigurationState(t *testing.T) {
	healthy, err := NewApp(context.Background(), backend.AppInstanceSettings{JSONData: []byte(`{"prometheusUrl":"http://prom"}`), DecryptedSecureJSONData: map[string]string{"sarashinaApiKey": "test-key"}})
	if err != nil {
		t.Fatal(err)
	}
	result, err := healthy.(*App).CheckHealth(context.Background(), &backend.CheckHealthRequest{})
	if err != nil || result.Status != backend.HealthStatusOk {
		t.Fatalf("health=%+v err=%v", result, err)
	}
	broken, err := NewApp(context.Background(), backend.AppInstanceSettings{})
	if err != nil {
		t.Fatal(err)
	}
	result, err = broken.(*App).CheckHealth(context.Background(), &backend.CheckHealthRequest{})
	if err != nil || result.Status != backend.HealthStatusError || strings.Contains(result.Message, "test-key") {
		t.Fatalf("health=%+v err=%v", result, err)
	}
}
