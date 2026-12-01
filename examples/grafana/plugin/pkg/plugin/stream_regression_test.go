package plugin

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMalformedChatRequestHasTypedDispatch(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/chat/stream", strings.NewReader(`not-json`))
	_, err := readChatInput(httptest.NewRecorder(), request)
	var public *PublicError
	if !errors.As(err, &public) || !public.MalformedRequest {
		t.Fatalf("malformed request error = %#v", err)
	}
	ordinary := userError(public.Message)
	if ordinary.MalformedRequest {
		t.Fatal("dispatch classification inherited an error message")
	}
}

func TestStreamValidationFailuresUseLegacyErrorEvent(t *testing.T) {
	for _, body := range []string{`{"question":" "}`, `{"question":"q","history":["bad"]}`, `{"question":"q","dashboard_uid":2}`} {
		w := performResource(handlerApp(&fakeModel{}, &fakeTools{}), http.MethodPost, "/chat/stream", body)
		if w.Code != 200 || !strings.Contains(w.Body.String(), "event: error") || strings.Contains(w.Body.String(), "_public_message") {
			t.Errorf("body=%s status=%d response=%s", body, w.Code, w.Body)
		}
	}
}

func TestStreamConcurrencyRejectionEmitsOnlyOneError(t *testing.T) {
	app := handlerApp(&fakeModel{}, &fakeTools{})
	app.slots <- struct{}{}
	w := performResource(app, http.MethodPost, "/chat/stream", `{"question":"q"}`)
	if count := strings.Count(w.Body.String(), "event: error"); count != 1 {
		t.Fatalf("events=%d body=%s", count, w.Body)
	}
}

func TestJSONHistoryMessagesRetainOnlyLegacyFields(t *testing.T) {
	model := &fakeModel{responses: []Message{call("alerts", "{}"), final("ok")}}
	app := handlerApp(model, &fakeTools{})
	w := performResource(app, http.MethodPost, "/chat", `{"question":"q","history":[{"role":"assistant","content":"previous"}]}`)
	for _, forbidden := range []string{`"tool_calls"`, `"tool_call_id"`} {
		if strings.Contains(w.Body.String(), forbidden) {
			t.Fatalf("history contains %s: %s", forbidden, w.Body)
		}
	}
}
