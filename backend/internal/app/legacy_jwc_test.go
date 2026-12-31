package app

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

const legacyJWCErrorPage = `<html><head><title>出错了 · 江西师范大学教务处</title></head>
<body><p>系统错误，请与管理员联系。</p></body></html>`

func singleLegacyPage(t *testing.T, target, page string) http.RoundTripper {
	t.Helper()
	called := false
	return roundTripperFunc(func(req *http.Request) (*http.Response, error) {
		if called || req.Method != http.MethodGet || req.URL.String() != target {
			t.Fatalf("unexpected request to %s %s", req.Method, req.URL.Path)
		}
		called = true
		return &http.Response{
			StatusCode: http.StatusOK, Request: req,
			Header: http.Header{"Content-Type": {"text/html; charset=utf-8"}},
			Body:   io.NopCloser(strings.NewReader(page)),
		}, nil
	})
}

func TestLegacyJWCErrorStopsLoginBeforeCachedServiceOrRetry(t *testing.T) {
	client := NewJWCClient("fixture", "fixture")
	client.service = jwcBase + "/cached"
	client.client.Transport = singleLegacyPage(t, jwcBase+"/sso/login.aspx", legacyJWCErrorPage)
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	if err := client.Login(ctx); !errors.Is(err, errLegacyJWCUnavailable) {
		t.Fatalf("login error = %v", err)
	}
	if client.service != "" {
		t.Fatal("unavailable portal left a cached CAS service")
	}
}

func TestLegacyJWCErrorStopsPublicSchedule(t *testing.T) {
	client := &http.Client{Transport: singleLegacyPage(t, kkapURL, legacyJWCErrorPage)}
	if _, err := FetchPublicSchedule(t.Context(), client, "2027-03"); !errors.Is(err, errLegacyJWCUnavailable) {
		t.Fatalf("public schedule error = %v", err)
	}
}

func TestLegacyJWCNormalFormStillReportsUnpublishedTerm(t *testing.T) {
	page := `<title>开课安排</title><input name="__VIEWSTATE" value="test">
		<select name="ddlSterm"><option value="2026/9/1 0:00:00">26-27第1学期</option></select>
		<script>function onError() { alert("系统错误，请与管理员联系"); }</script>`
	client := &http.Client{Transport: singleLegacyPage(t, kkapURL, page)}
	var unavailable *TargetSemesterUnavailableError
	if _, err := FetchPublicSchedule(t.Context(), client, "2027-03"); !errors.As(err, &unavailable) {
		t.Fatalf("expected unpublished term, got %v", err)
	}
}
