package plugin

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

func TestNewAppLoadsTypedSettingsAndDefaults(t *testing.T) {
	instance, err := NewApp(context.Background(), backend.AppInstanceSettings{
		JSONData:                json.RawMessage(`{"prometheusUrl":" http://prometheus:9090/ "}`),
		DecryptedSecureJSONData: map[string]string{"sarashinaApiKey": " key\n"},
	})
	if err != nil {
		t.Fatal(err)
	}
	app := instance.(*App)
	if app.config.PrometheusURL != "http://prometheus:9090" || app.config.SarashinaEndpoint != defaultSarashinaEndpoint || app.config.Model != defaultModel || app.config.APIKey != "key" {
		t.Fatalf("unexpected config: %+v", app.config)
	}
	if app.config.PrometheusDatasourceUID != "prometheus" {
		t.Fatalf("default datasource UID = %q, want prometheus", app.config.PrometheusDatasourceUID)
	}
}

func TestNewAppLoadsCustomPrometheusDatasourceUID(t *testing.T) {
	instance, err := NewApp(context.Background(), backend.AppInstanceSettings{
		JSONData: json.RawMessage(`{"prometheusDatasourceUid":"custom-uid"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := instance.(*App).config.PrometheusDatasourceUID; got != "custom-uid" {
		t.Fatalf("datasource UID = %q, want custom-uid", got)
	}
}

func TestResourcesRequireEditorAndConstrainMethods(t *testing.T) {
	app := &App{config: Config{}}
	for _, tc := range []struct {
		path, method, role string
		status             int
	}{
		{"/chat", http.MethodPost, "Viewer", 403},
		{"/chat", http.MethodPost, "", 403},
		{"/chat", http.MethodGet, "Admin", 405},
		{"/chat/stream", http.MethodGet, "Editor", 405},
		{"/health", http.MethodGet, "Viewer", 403},
	} {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(`{}`))
		if tc.role != "" {
			req = req.WithContext(backend.WithUser(req.Context(), &backend.User{Role: tc.role}))
		}
		w := httptest.NewRecorder()
		app.resourceHandler().ServeHTTP(w, req)
		if w.Code != tc.status {
			t.Errorf("%s %s role=%q: got %d want %d", tc.method, tc.path, tc.role, w.Code, tc.status)
		}
	}
}
