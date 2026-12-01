package plugin

import (
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
	"testing"
)

func TestExploreLinkMatchesLegacyMillisecondAndIntervalShape(t *testing.T) {
	link := exploreLink(Query{Expr: "up", Start: 1.23456, End: 70.0009, Step: 2.5}, "")
	parsed, err := url.Parse(link)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.IsAbs() || parsed.Host != "" || parsed.Path != "/explore" {
		t.Fatalf("Explore link must be a root-relative path: %q", link)
	}
	var panes map[string]struct {
		Datasource string            `json:"datasource"`
		Queries    []map[string]any  `json:"queries"`
		Range      map[string]string `json:"range"`
	}
	if json.Unmarshal([]byte(mustQueryUnescape(t, parsed.Query().Get("panes"))), &panes) != nil {
		t.Fatal(link)
	}
	pane := panes["main"]
	from, _ := strconv.Atoi(pane.Range["from"])
	to, _ := strconv.Atoi(pane.Range["to"])
	if from != 1234 || to != 70000 || pane.Queries[0]["interval"] != "2.5s" || pane.Queries[0]["expr"] != "up" {
		t.Fatalf("pane: %#v", pane)
	}
	if pane.Datasource != "prometheus" {
		t.Fatalf("default datasource UID = %q, want prometheus", pane.Datasource)
	}
}

func TestExploreLinkUsesConfiguredDatasourceUID(t *testing.T) {
	const uid = "prometheus-main"
	link := exploreLink(Query{Expr: "up", Start: 1, End: 2}, uid)
	parsed, err := url.Parse(link)
	if err != nil {
		t.Fatal(err)
	}
	var panes map[string]struct {
		Datasource string `json:"datasource"`
	}
	if err := json.Unmarshal([]byte(mustQueryUnescape(t, parsed.Query().Get("panes"))), &panes); err != nil {
		t.Fatal(err)
	}
	if got := panes["main"].Datasource; got != uid {
		t.Fatalf("datasource UID = %q, want %q", got, uid)
	}
}
func mustQueryUnescape(t *testing.T, value string) string {
	t.Helper()
	decoded, err := url.QueryUnescape(value)
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(decoded)
}
