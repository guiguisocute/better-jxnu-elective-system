package app

import (
	"encoding/json"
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
	calls := fixtureJWXTCalls(21)
	calls[3].data = strings.Replace(calls[3].data, `"limitCount":50`, `"limitCount":null`, 1)
	service.jwxt = fixtureJWXTClient(t, calls)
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
	testCalls := fixtureJWXTCalls(21)[:2]
	testCalls[1].data = strings.Replace(testCalls[1].data, "选课批次", "内部测试", 1)
	service.jwxt = fixtureJWXTClient(t, testCalls)
	if _, err := service.fetch(t.Context(), cfg); err == nil {
		t.Fatal("automatic service accepted a test batch")
	}
	service.jwxt = fixtureJWXTClient(t, fixtureJWXTCalls(20))
	if _, err := service.fetch(t.Context(), cfg); err == nil {
		t.Fatal("threshold check failed to reject a smaller snapshot")
	}
	if after, err := os.ReadFile(service.jwxtPath()); err != nil || string(after) != string(previous) {
		t.Fatal("bad snapshot replaced a verified capture")
	}
	restarted := NewEnrollmentService(Environment{}, store, logger)
	full, _, ok := restarted.Responses()
	var response struct {
		Source string
		Items  [][]any
		Limits []*int
	}
	if !ok || json.Unmarshal(full.raw, &response) != nil || response.Source != "jwxt" ||
		len(response.Items) != 21 || len(response.Items[0]) != 4 || len(response.Limits) != 21 ||
		response.Limits[0] != nil || *response.Limits[20] != 50 {
		t.Fatal("fresh JWXT snapshot missing or misaligned after restart")
	}
	cfg.SelectionSource = "kkap"
	if err := store.Save(cfg); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := restarted.Responses(); ok {
		t.Fatal("JWXT data still served after switching to KKAP")
	}
	legacy := enrollmentSnapshotFromRows(saved.Schedule, cfg.SelectionSemester, time.Now())
	legacy.Source = "" // 旧版 KKAP 快照不带来源。
	restarted.finishAttempt(legacy, nil, time.Now().Add(time.Minute), 60)
	full, _, ok = restarted.Responses()
	response.Limits = nil
	if !ok || json.Unmarshal(full.raw, &response) != nil || response.Source != "kkap" || response.Limits != nil {
		t.Fatal("legacy KKAP response must identify its source and omit live limits")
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

func TestJWXTPreviewEnrollmentIsMemoryOnlyAndRevocable(t *testing.T) {
	store, err := OpenConfigStore(filepath.Join(t.TempDir(), "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	cfg := store.Get()
	cfg.SelectionSource, cfg.SelectionSemester = "jwxt", "2027-03"
	cfg.PreviewEnrollmentSemester, cfg.PreviewEnrollmentBatchID = "2027-03", 17
	cfg.EnrollmentRefreshSeconds = 900
	cfg.MinSelectionScheduleRows, cfg.MinSelectionSections, cfg.MinSelectionCapacityVisible = 21, 21, 1
	if err := store.Save(cfg); err != nil {
		t.Fatal(err)
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	service := NewEnrollmentService(Environment{}, store, logger)
	calls := fixtureJWXTCalls(21)
	calls[1].data = `[{"id":9,"name":"2026-2027学年第2学期 测试","allowEnter":true},{"id":17,"name":"2026-2027学年第2学期 内部测试","allowEnter":true}]`
	service.jwxt = fixtureJWXTClient(t, calls)
	snapshot, err := service.fetch(t.Context(), cfg)
	if err != nil || !snapshot.Test || !snapshot.matches(cfg) || snapshot.batchID != 17 {
		t.Fatalf("approved capture failed: %v", err)
	}
	service.finishAttempt(snapshot, nil, time.Now().Add(time.Minute), 900)
	full, _, ok := service.Responses()
	var payload struct {
		Source string
		Test   bool
		Items  []EnrollmentItem
		Limits []*int
	}
	if !ok || json.Unmarshal(full.raw, &payload) != nil || payload.Source != "jwxt" || !payload.Test ||
		len(payload.Items) != 21 || payload.Items[20][3] != float64(21) || len(payload.Limits) != 21 || *payload.Limits[20] != 50 {
		t.Fatal("missing anonymous full-batch counts or capacities")
	}
	for _, field := range []string{"batchId", "studentId", "fixture", "schedule", "turnId"} {
		if strings.Contains(string(full.raw), field) {
			t.Fatalf("unexpected public field %q", field)
		}
	}
	service.persistSnapshot(snapshot)
	for _, path := range []string{service.snapshotPath, service.jwxtPath()} {
		if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("test batch persisted to disk")
		}
	}
	if _, _, ok := NewEnrollmentService(Environment{}, store, logger).Responses(); ok {
		t.Fatal("test batch restored after restart")
	}
	for _, id := range []int64{18, 0} {
		cfg.PreviewEnrollmentBatchID = id
		if id == 0 {
			cfg.PreviewEnrollmentSemester = ""
		}
		if err := store.Save(cfg); err != nil {
			t.Fatal(err)
		}
		if full, _, ok := service.Responses(); ok || strings.Contains(string(full.raw), `"items"`) || service.Status().Snapshot != nil {
			t.Fatal("revoked preview still visible")
		}
	}
}

func TestJWXTPreviewCannotEnterStaticSync(t *testing.T) {
	cfg := DefaultRuntimeConfig()
	cfg.SelectionSource, cfg.SelectionSemester = "jwxt", "2027-03"
	cfg.PreviewEnrollmentSemester, cfg.PreviewEnrollmentBatchID = "2027-03", 17
	cfg.MinSelectionScheduleRows, cfg.MinSelectionSections, cfg.MinSelectionCapacityVisible = 1, 1, 1
	calls := fixtureJWXTCalls(1)
	calls[2].data = strings.Replace(calls[2].data, "选课批次", "内部测试", 1)
	data, err := fixtureJWXTClient(t, calls).fetchBatch(t.Context(), cfg.SelectionSemester, false, 17)
	if err != nil || !data.Test || validateJWXTForMonitor(data, cfg, time.Now()) != nil {
		t.Fatalf("authorized test batch unavailable: %v", err)
	}
	if validateJWXTForPublish(data, cfg, time.Now()) == nil {
		t.Fatal("preview accepted for static sync")
	}
	for _, change := range []func(*RuntimeConfig){
		func(c *RuntimeConfig) { c.PreviewEnrollmentBatchID = 18 },
		func(c *RuntimeConfig) { c.PreviewEnrollmentSemester = "2026-09" },
		func(c *RuntimeConfig) { c.SelectionSource = "kkap" },
		func(c *RuntimeConfig) { c.SelectionSemester = "2027-09" },
	} {
		current := cfg
		change(&current)
		if validateJWXTForMonitor(data, current, time.Now()) == nil {
			t.Fatal("accepted capture after its authorization changed")
		}
	}
	data.Enrollment.Limits = nil
	if validateJWXTForMonitor(data, cfg, time.Now()) == nil {
		t.Fatal("approved batch skipped consistency checks")
	}
}
