package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/instancemgmt"
	"github.com/grafana/grafana-plugin-sdk-go/backend/resource/httpadapter"
)

const (
	defaultSarashinaEndpoint = "https://api.sarashina.ai/v1"
	defaultModel             = "sarashina3.2-mini-thinking"
)

type Config struct {
	PrometheusURL           string
	PrometheusDatasourceUID string
	SarashinaEndpoint       string
	Model                   string
	APIKey                  string
}

type App struct {
	backend.CallResourceHandler
	config     Config
	model      modelClient
	prometheus toolExecutor
	slots      chan struct{}
}

var (
	_ instancemgmt.InstanceDisposer = (*App)(nil)
	_ backend.CheckHealthHandler    = (*App)(nil)
)

func NewApp(_ context.Context, settings backend.AppInstanceSettings) (instancemgmt.Instance, error) {
	var raw struct {
		PrometheusURL           string `json:"prometheusUrl"`
		PrometheusDatasourceUID string `json:"prometheusDatasourceUid"`
		SarashinaEndpoint       string `json:"sarashinaEndpoint"`
		Model                   string `json:"model"`
	}
	if len(settings.JSONData) > 0 {
		if err := json.Unmarshal(settings.JSONData, &raw); err != nil {
			return nil, fmt.Errorf("invalid jsonData: %w", err)
		}
	}
	a := &App{config: Config{
		PrometheusURL:           strings.TrimRight(strings.TrimSpace(raw.PrometheusURL), "/"),
		PrometheusDatasourceUID: strings.TrimSpace(raw.PrometheusDatasourceUID),
		SarashinaEndpoint:       strings.TrimRight(strings.TrimSpace(raw.SarashinaEndpoint), "/"),
		Model:                   strings.TrimSpace(raw.Model),
		APIKey:                  strings.TrimSpace(settings.DecryptedSecureJSONData["sarashinaApiKey"]),
	}}
	if a.config.PrometheusDatasourceUID == "" {
		a.config.PrometheusDatasourceUID = "prometheus"
	}
	if a.config.SarashinaEndpoint == "" {
		a.config.SarashinaEndpoint = defaultSarashinaEndpoint
	}
	if a.config.Model == "" {
		a.config.Model = defaultModel
	}
	a.model = &SarashinaClient{Endpoint: a.config.SarashinaEndpoint, APIKey: a.config.APIKey, Model: a.config.Model, HTTPClient: &http.Client{}}
	a.prometheus = &PrometheusClient{BaseURL: a.config.PrometheusURL, HTTPClient: &http.Client{}}
	a.slots = make(chan struct{}, 2)
	a.CallResourceHandler = httpadapter.New(a.resourceHandler())
	return a, nil
}

func (a *App) Dispose() {}

func (a *App) CheckHealth(_ context.Context, _ *backend.CheckHealthRequest) (*backend.CheckHealthResult, error) {
	if !a.configured() {
		return &backend.CheckHealthResult{Status: backend.HealthStatusError, Message: "prometheusUrl and sarashinaApiKey must be configured"}, nil
	}
	return &backend.CheckHealthResult{Status: backend.HealthStatusOk, Message: "ok"}, nil
}

func (a *App) resourceHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/chat", a.chat)
	mux.HandleFunc("/chat/stream", a.chatStream)
	mux.HandleFunc("/health", a.health)
	return mux
}

func authorize(w http.ResponseWriter, r *http.Request, method string) bool {
	w.Header().Set("Cache-Control", "no-store")
	user := backend.UserFromContext(r.Context())
	if user == nil || (user.Role != "Editor" && user.Role != "Admin") {
		http.Error(w, "Editor or Admin role is required", http.StatusForbidden)
		return false
	}
	if r.Method != method {
		w.Header().Set("Allow", method)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return false
	}
	return true
}

func (a *App) health(w http.ResponseWriter, r *http.Request) {
	if !authorize(w, r, http.MethodGet) {
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write([]byte(`{"status":"ok"}`))
}
