package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPublicConfigLimitsEnrollmentPreviewToAuthorizedSemester(t *testing.T) {
	const batchID = 12345678901
	for _, tc := range []struct {
		name, source, target, preview string
		batch                         int64
		want                          string
	}{
		{"default", "jwxt", "2027-03", "", 0, ""},
		{"authorized", "jwxt", "2027-03", "2027-03", batchID, "2027-03"},
		{"no-batch", "jwxt", "2027-03", "2027-03", 0, ""},
		{"negative-batch", "jwxt", "2027-03", "2027-03", -1, ""},
		{"no-term", "jwxt", "2027-03", "", batchID, ""},
		{"no-target", "jwxt", "", "", batchID, ""},
		{"legacy", "kkap", "2027-03", "2027-03", batchID, ""},
		{"other-target", "jwxt", "2027-09", "2027-03", batchID, ""},
		{"other-term", "jwxt", "2027-09", "2027-09", batchID, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := DefaultRuntimeConfig()
			cfg.DefaultDataSource = "pre"
			cfg.SelectionSource, cfg.SelectionSemester = tc.source, tc.target
			cfg.PreviewEnrollmentSemester, cfg.PreviewEnrollmentBatchID = tc.preview, tc.batch
			server := &Servers{config: &ConfigStore{cfg: cfg}}
			rec := httptest.NewRecorder()
			server.publicHandler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/config", nil))
			var payload map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
				t.Fatal(err)
			}
			if rec.Code != http.StatusOK || payload["liveEnrollmentSemester"] != tc.target || payload["previewEnrollmentSemester"] != tc.want {
				t.Errorf("unexpected enrollment targets: %#v", payload)
			}
			if strings.Contains(rec.Body.String(), "12345678901") || strings.Contains(strings.ToLower(rec.Body.String()), "batchid") {
				t.Fatal("public configuration exposed a preview batch identifier")
			}
		})
	}
}
