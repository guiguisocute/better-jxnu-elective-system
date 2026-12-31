package app

import (
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestJWXTServiceSharesOnlyCompleteCaptures(t *testing.T) {
	store, err := OpenConfigStore(filepath.Join(t.TempDir(), "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	cfg := store.Get()
	cfg.SelectionSource, cfg.SelectionSemester = "jwxt", "2027-03"
	cfg.EnrollmentRefreshSeconds = 900
	cfg.MinSelectionScheduleRows, cfg.MinSelectionSections, cfg.MinSelectionCapacityVisible = 21, 21, 1
	if err := store.Save(cfg); err != nil {
		t.Fatal(err)
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	service := NewEnrollmentService(Environment{}, store, logger)
	service.jwxt = fixtureJWXTClient(t, fixtureJWXTCalls(21))
	snapshot, err := service.fetch(t.Context(), cfg)
	if err != nil || !snapshot.matches(cfg) {
		t.Fatalf("failed to collect: %v", err)
	}
	saved, err := readJWXTForSync(service.jwxtPath(), cfg, time.Now())
	if err != nil || saved.Total != 21 || saved.Enrollment.FetchedAt != snapshot.FetchedAt {
		t.Fatalf("sync failed to read the same snapshot: %v", err)
	}
	if _, err := os.Stat(service.snapshotPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("JWXT must never replace the KKAP snapshot")
	}
	previous, err := os.ReadFile(service.jwxtPath())
	if err != nil || strings.Contains(string(previous), "fixture") || strings.Contains(string(previous), "studentId") {
		t.Fatal("expected public fields only")
	}
	service.jwxt = fixtureJWXTClient(t, fixtureJWXTCalls(20))
	if _, err := service.fetch(t.Context(), cfg); err == nil {
		t.Fatal("threshold check failed to reject a smaller snapshot")
	}
	if after, err := os.ReadFile(service.jwxtPath()); err != nil || string(after) != string(previous) {
		t.Fatal("bad snapshot replaced a verified capture")
	}
	restarted := NewEnrollmentService(Environment{}, store, logger)
	if _, _, ok := restarted.Responses(); !ok {
		t.Fatal("fresh JWXT snapshot missing after restart")
	}
	cfg.SelectionSource = "kkap"
	if err := store.Save(cfg); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := restarted.Responses(); ok {
		t.Fatal("JWXT data still served after switching to KKAP")
	}
}

func jwxtHTTPResponse(r *http.Request, status int, location, body string) *http.Response {
	h := http.Header{"Content-Type": {"text/html; charset=utf-8"}}
	if location != "" {
		h.Set("Location", location)
	}
	return &http.Response{Request: r, StatusCode: status, Header: h, Body: io.NopCloser(strings.NewReader(body))}
}

func TestJWXTChecksServiceBeforeUsingCASForm(t *testing.T) {
	for _, target := range []string{
		"https://example.invalid/cas/login",
		casBase + "/login?service=" + url.QueryEscape(jwxtBase+"/another-service"),
	} {
		c := newJWXTClient("student", "fixture")
		c.cas.client.Transport = roundTripperFunc(func(r *http.Request) (*http.Response, error) {
			if r.Method != http.MethodGet {
				t.Fatal("submitted login data for another service")
			}
			switch r.URL.String() {
			case jwxtService:
				return jwxtHTTPResponse(r, 302, target, ""), nil
			case target:
				if r.URL.Host != "uis.jxnu.edu.cn" {
					t.Fatal("followed an untrusted login redirect")
				}
				return jwxtHTTPResponse(r, 200, "", `<input type="hidden" name="execution" value="private-marker">`), nil
			default:
				t.Fatal("unexpected CAS request")
				return nil, nil
			}
		})
		if err := c.login(t.Context()); err == nil || strings.Contains(err.Error(), "private-marker") {
			t.Fatal("expected a sanitized login error")
		}
	}
}

func TestJWXTExpiredAccessRenewedOnlyAtStartAndOnlyOnce(t *testing.T) {
	c := newJWXTClient("student", "fixture")
	c.auth = "old"
	attempts, starts := 0, 0
	c.cas.client.Transport = roundTripperFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() == jwxtAPI+"/students" {
			attempts++
			if attempts > 2 || r.Header.Get("Authorization") != []string{"old", "fresh"}[attempts-1] {
				t.Fatal("unexpected authorization retry")
			}
			return jwxtHTTPResponse(r, 401, "", ""), nil
		}
		if r.Header.Get("Authorization") != "" || r.Method != http.MethodGet {
			t.Fatal("unexpected authorization on portal request")
		}
		switch r.URL.String() {
		case jwxtService:
			starts++
			return jwxtHTTPResponse(r, 302, "/student/home", ""), nil
		case jwxtBase + "/student/home":
			return jwxtHTTPResponse(r, 200, "", ""), nil
		case jwxtBase + "/student/home/menu":
			return jwxtHTTPResponse(r, 200, "", `[{"title":"选课","href":"/student/for-std/course-select"}]`), nil
		case jwxtBase + jwxtMenuEntry:
			return jwxtHTTPResponse(r, 200, "", `var url = 'https://jwxt.jxnu.edu.cn/course-selection/?token=fresh';`), nil
		default:
			t.Fatal("unexpected portal request")
			return nil, nil
		}
	})
	_, err := c.fetch(t.Context(), "2027-03", false)
	if !errors.Is(err, errJWXTExpired) || attempts != 2 || starts != 1 || c.auth != "" {
		t.Fatalf("renewal sequence: %d queries, %d starts, error %v", attempts, starts, err)
	}
}
