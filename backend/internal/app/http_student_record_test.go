package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const fictitiousStudentID = "999999999999"

func TestDecodeStudentRecordRequestAcceptsJSONBody(t *testing.T) {
	r := httptest.NewRequest(http.MethodPost, "/student-record", strings.NewReader(`{"sid":"`+fictitiousStudentID+`"}`))
	w := httptest.NewRecorder()

	got, err := decodeStudentRecordRequest(w, r)
	if err != nil || got != fictitiousStudentID {
		t.Fatalf("decoded SID = %q, %v; want fictitious request-body SID", got, err)
	}
}

func TestDecodeStudentRecordRequestRejectsUnsafeBodies(t *testing.T) {
	tests := []struct {
		name string
		body io.Reader
	}{
		{name: "missing sid", body: strings.NewReader(`{}`)},
		{name: "non-numeric sid", body: strings.NewReader(`{"sid":"not-a-student"}`)},
		{name: "unknown field", body: strings.NewReader(`{"sid":"` + fictitiousStudentID + `","extra":true}`)},
		{name: "trailing JSON", body: strings.NewReader(`{"sid":"` + fictitiousStudentID + `"}{}`)},
		{name: "too large", body: bytes.NewReader(make([]byte, maxStudentRecordRequestBytes+1))},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodPost, "/student-record", tt.body)
			if _, err := decodeStudentRecordRequest(httptest.NewRecorder(), r); err == nil {
				t.Fatal("unsafe request body was accepted")
			}
		})
	}
}

func TestStudentRecordEndpointRejectsGETQuery(t *testing.T) {
	servers := &Servers{live: &LiveStudentService{env: Environment{LiveSecret: "test-secret"}}}
	r := httptest.NewRequest(http.MethodGet, "/student-record?sid="+fictitiousStudentID, nil)
	r.Header.Set("X-Live-Secret", "test-secret")
	w := httptest.NewRecorder()

	servers.liveHandler().ServeHTTP(w, r)
	if w.Code != http.StatusMethodNotAllowed || w.Header().Get("Allow") != http.MethodPost {
		t.Fatalf("GET response = %d, Allow %q; want 405 and POST", w.Code, w.Header().Get("Allow"))
	}
}

func TestStudentRecordEndpointRejectsQueryOnPOST(t *testing.T) {
	servers := &Servers{live: &LiveStudentService{env: Environment{LiveSecret: "test-secret"}}}
	r := httptest.NewRequest(http.MethodPost, "/student-record?sid="+fictitiousStudentID, strings.NewReader(`{"sid":"`+fictitiousStudentID+`"}`))
	r.Header.Set("X-Live-Secret", "test-secret")
	w := httptest.NewRecorder()

	servers.liveHandler().ServeHTTP(w, r)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("POST with query response = %d; want 400", w.Code)
	}
}

func TestRedactStudentIDRemovesPlainAndEncodedValues(t *testing.T) {
	encoded := base64.StdEncoding.EncodeToString([]byte(fictitiousStudentID))
	got := redactStudentID("sid="+fictitiousStudentID+" UserNum="+encoded, fictitiousStudentID)
	if strings.Contains(got, fictitiousStudentID) || strings.Contains(got, encoded) {
		t.Fatalf("redacted message still contains a recoverable student ID: %q", got)
	}
	if masked := maskedStudentID(fictitiousStudentID); masked != "9999****" {
		t.Fatalf("masked SID = %q", masked)
	}
}

func TestLiveFetchQueueRespectsDeadline(t *testing.T) {
	env := Environment{ConfigPath: filepath.Join(t.TempDir(), "config.json")}
	s := NewLiveStudentService(env, &ConfigStore{cfg: DefaultRuntimeConfig()}, slog.Default())
	if err := s.acquireFetch(t.Context()); err != nil {
		t.Fatal(err)
	}
	for name, query := range map[string]func(context.Context) error{
		"live":    func(ctx context.Context) error { _, err := s.GetRecord(ctx, fictitiousStudentID); return err },
		"refresh": func(ctx context.Context) error { _, err := s.RefreshRecord(ctx, fictitiousStudentID); return err },
		"shared client": func(ctx context.Context) error {
			return s.WithClient(ctx, func(*JWCClient) error { return errors.New("unexpected fetch") })
		},
	} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 20*time.Millisecond)
			defer cancel()
			done := make(chan error, 1)
			go func() { done <- query(ctx) }()
			select {
			case err := <-done:
				if !errors.Is(err, context.DeadlineExceeded) {
					t.Fatalf("queued request returned %v", err)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("request still queued after deadline")
			}
		})
	}
	s.releaseFetch()
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := s.acquireFetch(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled request acquired the client: %v", err)
	}
	retry, stop := context.WithTimeout(t.Context(), time.Second)
	defer stop()
	if err := s.acquireFetch(retry); err != nil {
		t.Fatalf("client slot leaked: %v", err)
	}
	s.releaseFetch()
}

func TestPanicLogsUseRouteAndTypeOnly(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, nil))
	mux := http.NewServeMux()
	mux.HandleFunc("/example/{id}", func(w http.ResponseWriter, r *http.Request) {
		panic("private " + r.PathValue("id"))
	})
	w := httptest.NewRecorder()
	recoverMiddleware(logger, mux).ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/example/"+fictitiousStudentID, nil))
	if w.Code != http.StatusInternalServerError || !strings.Contains(logs.String(), "/example/{id}") {
		t.Fatalf("missing diagnostic context: status %d, logs %s", w.Code, logs.String())
	}
	if strings.Contains(logs.String()+w.Body.String(), fictitiousStudentID) || strings.Contains(logs.String(), "private") {
		t.Fatal("panic leaked request data")
	}
}
