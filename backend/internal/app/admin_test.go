package app

import (
	"io"
	"log/slog"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
)

func TestOperationsPageRendersKKAPWatcherAndBuildModes(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenConfigStore(filepath.Join(dir, "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	env := Environment{ConfigPath: store.Path(), RepoDir: dir}
	cfg := store.Get()
	cfg.SelectionSource = "kkap"
	cfg.SelectionSemester = "2026-09"
	if err := store.Save(cfg); err != nil {
		t.Fatal(err)
	}
	admin := &AdminServer{env: env, config: store, syncRunner: NewSyncRunner(env, store, logger)}
	recorder := httptest.NewRecorder()
	admin.operations(recorder, httptest.NewRequest("GET", "/operations", nil), adminSession{CSRF: "test-csrf"})
	body := recorder.Body.String()
	for _, want := range []string{"正选/补退选 KKAP 课表守候", "唯一的 <code>formal_schedule.json</code>", "2026-09 → 26-27第1学期", "仅构建现有 raw", "formalScheduleStableChecks", "无需维护课程号名单"} {
		if !strings.Contains(body, want) {
			t.Fatalf("operations page missing %q", want)
		}
	}
	if strings.Contains(body, "%!") {
		t.Fatalf("fmt placeholder error in operations page: %s", body)
	}
}

func TestSettingsAndAdvancedPagesRenderStageSpecificTargets(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenConfigStore(filepath.Join(dir, "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	env := Environment{ConfigPath: store.Path(), RepoDir: dir}
	admin := &AdminServer{env: env, config: store, live: &LiveStudentService{}, syncRunner: NewSyncRunner(env, store, logger)}
	for path, testCase := range map[string]struct {
		render func(*httptest.ResponseRecorder)
		wants  []string
	}{
		"settings": {func(rec *httptest.ResponseRecorder) {
			admin.settings(rec, httptest.NewRequest("GET", "/settings", nil), adminSession{CSRF: "x"})
		}, []string{"preselectSemester", "selectionSemester", "正选/补退选数据写入哪个学期", "当前联网采集器保持关闭"}},
		"advanced": {func(rec *httptest.ResponseRecorder) {
			admin.advanced(rec, httptest.NewRequest("GET", "/advanced", nil), adminSession{CSRF: "x"})
		}, []string{"selectionCapacityUrl", "{courseId}", "minSelectionSections", `name="selectionSource" value="jwxt" checked`, "新教务正式批次开放前不推送余量，旧版仅手动回退"}},
	} {
		recorder := httptest.NewRecorder()
		testCase.render(recorder)
		body := recorder.Body.String()
		for _, want := range testCase.wants {
			if !strings.Contains(body, want) {
				t.Fatalf("%s page missing %q", path, want)
			}
		}
		if strings.Contains(body, "%!") {
			t.Fatalf("%s fmt placeholder error", path)
		}
	}
}

func TestAdminSwitchesSelectionSourceAndPreservesLegacySettings(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenConfigStore(filepath.Join(dir, "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	env := Environment{ConfigPath: store.Path(), RepoDir: dir}
	admin := &AdminServer{env: env, config: store, syncRunner: NewSyncRunner(env, store, logger), enrollment: &EnrollmentService{}}
	session := adminSession{CSRF: "test"}
	post := func(path string, values url.Values) string {
		values.Set("csrf", session.CSRF)
		req := httptest.NewRequest("POST", "/action/"+path, strings.NewReader(values.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		rec := httptest.NewRecorder()
		if path == "save-advanced" {
			admin.saveAdvanced(rec, req, session)
		} else {
			admin.saveAutomation(rec, req, session)
		}
		return rec.Body.String()
	}
	form := url.Values{
		"selectionSource": {"jwxt"}, "enrollmentRefreshSeconds": {"30"}, "studentCacheSeconds": {"600"},
		"selectionCapacityEnabled": {"on"}, "selectionCapacityUrl": {DefaultCapacityURL}, "capacityDelayMilliseconds": {"100"},
		"minSelectionScheduleRows": {"6000"}, "minSelectionSections": {"4000"}, "minSelectionCapacityVisible": {"300"},
	}
	if !strings.Contains(post("save-advanced", form), "300–3600") || !store.Get().UseJWXT() || store.Get().EnrollmentRefreshSeconds != 900 {
		t.Fatal("advanced form accepted a high frequency JWXT refresh")
	}
	form.Set("enrollmentRefreshSeconds", "300")
	post("save-advanced", form)
	if err := store.Reload(); err != nil {
		t.Fatal(err)
	}
	if cfg := store.Get(); !cfg.UseJWXT() || cfg.EnrollmentRefreshSeconds != 300 {
		t.Fatal("source and interval did not persist")
	}
	advanced := httptest.NewRecorder()
	admin.advanced(advanced, httptest.NewRequest("GET", "/advanced", nil), session)
	for _, want := range []string{`name="selectionSource" value="jwxt" checked`, "逐页读取教学班", "300 秒", "分页不完整"} {
		if !strings.Contains(advanced.Body.String(), want) {
			t.Errorf("advanced settings missing %q", want)
		}
	}
	admin.enrollment.config = store
	waiting := httptest.NewRecorder()
	admin.operations(waiting, httptest.NewRequest("GET", "/operations", nil), session)
	if !strings.Contains(waiting.Body.String(), "新教务正式批次开放前不推送余量，旧版仅手动回退") {
		t.Fatal("missing notice while waiting for an official capture")
	}
	admin.enrollment.state.Snapshot = &EnrollmentSnapshot{
		Source: "jwxt", Semester: store.Get().SelectionSemester, FetchedAt: "2027-01-01T12:00:00Z",
		SourceRows: 6002, ClassCount: 4001, CapacityVisible: 301,
	}
	operations := httptest.NewRecorder()
	admin.operations(operations, httptest.NewRequest("GET", "/operations", nil), session)
	body := operations.Body.String()
	if strings.Contains(body, "%!") || strings.Contains(body, "courseDetailsEnabled") {
		t.Fatal("JWXT operations page exposed legacy controls or a formatting error")
	}
	for _, want := range []string{"导入本地快照并构建", "关闭导入不会停止后台采集", "内测数据", "selectionScheduleWatchEnabled", "formalScheduleStableChecks", "6002 行课表 · 4001 个教学班 · 301 门课程可见容量"} {
		if !strings.Contains(body, want) {
			t.Errorf("JWXT operations page missing %q", want)
		}
	}
	post("save-automation", url.Values{"autoSyncIntervalMinutes": {"60"}, "formalScheduleStableChecks": {"3"}})
	if cfg := store.Get(); cfg.SelectionScheduleWatchEnabled || cfg.FormalScheduleStableChecks != 3 || !cfg.CourseDetailsEnabled || !cfg.UseJWXT() {
		t.Fatal("disabling snapshot import changed source or legacy controls")
	}
	cfg := store.Get()
	cfg.PreviewEnrollmentSemester, cfg.PreviewEnrollmentBatchID = "2027-03", 12345678901
	if err := store.Save(cfg); err != nil {
		t.Fatal(err)
	}
	preview := httptest.NewRecorder()
	admin.advanced(preview, httptest.NewRequest("GET", "/advanced", nil), session)
	if !strings.Contains(preview.Body.String(), "指定测试批次展示匿名人数和余量") || strings.Contains(preview.Body.String(), "12345678901") {
		t.Fatal("expected anonymous preview notice without a batch ID")
	}
	form.Set("selectionSource", "kkap")
	form.Set("enrollmentRefreshSeconds", "30")
	post("save-advanced", form)
	if cfg := store.Get(); cfg.SelectionSource != "kkap" || cfg.EnrollmentRefreshSeconds != 30 || !cfg.ActiveAcquisitionProfile().CapacityEnabled {
		t.Fatal("legacy mode did not resume")
	}
	if cfg := store.Get(); cfg.PreviewEnrollmentSemester != "2027-03" || cfg.PreviewEnrollmentBatchID != 12345678901 || cfg.PreviewEnrollmentTarget() != "" {
		t.Fatal("switching sources must preserve the preview settings without activating them for KKAP")
	}
}
