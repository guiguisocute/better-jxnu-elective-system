package app

import (
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestRuntimeConfigValidation(t *testing.T) {
	cfg := DefaultRuntimeConfig()
	if err := cfg.Validate(); err != nil {
		t.Fatalf("default config invalid: %v", err)
	}
	cfg.DefaultDataSource = "unknown"
	if err := cfg.Validate(); err == nil {
		t.Fatal("invalid data source accepted")
	}
	cfg = DefaultRuntimeConfig()
	cfg.StudentScheduleTerm = "26-27第10学期"
	if err := cfg.Validate(); err != nil {
		t.Fatalf("two-digit term should be valid: %v", err)
	}
	cfg = DefaultRuntimeConfig()
	cfg.SelectionCapacityURL = "https://example.com/Step3/ChangeClass.aspx?kch={courseId}"
	if err := cfg.Validate(); err == nil {
		t.Fatal("off-host capacity URL accepted")
	}
}

func TestCapacityURLTemplateValidation(t *testing.T) {
	for _, valid := range []string{
		DefaultCapacityURL,
		"https://xk.jxnu.edu.cn/Step4/ChangeClass.aspx?action=change&kch={courseId}",
	} {
		if err := validateCapacityURL(valid); err != nil {
			t.Fatalf("valid URL rejected: %s: %v", valid, err)
		}
	}
	for _, invalid := range []string{
		"https://xk.jxnu.edu.cn/Step3/ChangeClass.aspx?kch=fixed",
		"https://xk.jxnu.edu.cn:444/Step3/ChangeClass.aspx?kch={courseId}",
		"http://xk.jxnu.edu.cn/Step3/ChangeClass.aspx?kch={courseId}",
	} {
		if err := validateCapacityURL(invalid); err == nil {
			t.Fatalf("invalid URL accepted: %s", invalid)
		}
	}
}

func TestConfigStoreMigratesLegacyAndDropsTrackedCourseFields(t *testing.T) {
	path := t.TempDir() + "/config.json"
	legacy := DefaultRuntimeConfig()
	legacy.Version = 3
	raw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	var document map[string]any
	if err = json.Unmarshal(raw, &document); err != nil {
		t.Fatal(err)
	}
	document["courseDetailsVerifyTrackedEveryRun"] = true
	document["courseDetailCourseIds"] = []string{"259772", "269729"}
	raw, err = json.Marshal(document)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := OpenConfigStore(path)
	if err != nil {
		t.Fatal(err)
	}
	if store.Get().Version != 6 {
		t.Fatalf("migration result = %#v", store.Get())
	}
	updated, err := os.ReadFile(path)
	document = map[string]any{}
	if err != nil || json.Unmarshal(updated, &document) != nil {
		t.Fatalf("read migrated config: %v", err)
	}
	if _, exists := document["courseDetailCourseIds"]; exists {
		t.Fatalf("legacy course whitelist was persisted: %s", updated)
	}
	if _, exists := document["courseDetailsVerifyTrackedEveryRun"]; exists {
		t.Fatalf("legacy verify flag was persisted: %s", updated)
	}
}

func TestAcademicTermMapping(t *testing.T) {
	cases := map[string]string{"2026-09": "26-27第1学期", "2027-03": "26-27第2学期"}
	for input, want := range cases {
		got, ok := AcademicTermFromSemester(input)
		if !ok || got != want {
			t.Errorf("%s => %q,%v want %q", input, got, ok, want)
		}
	}
	options := AcademicTermOptions([]string{"2026-09", "2027-03"}, "25-26第2学期", time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC))
	if !contains(options, "26-27第1学期") || !contains(options, "25-26第2学期") {
		t.Fatalf("missing generated terms: %v", options)
	}
	target, ok := ResolveAcquisitionTarget("2027-03")
	if !ok || target.AcademicTerm != "26-27第2学期" || target.SchoolDate != "2027/3/1 0:00:00" {
		t.Fatalf("target = %#v, %v", target, ok)
	}
}

func TestSemesterTargetOptionsIncludesFutureAndSelected(t *testing.T) {
	options := SemesterTargetOptions([]string{"2026-09"}, "2030-03", time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC))
	for _, want := range []string{"2026-09", "2027-03", "2028-09", "2030-03"} {
		if !contains(options, want) {
			t.Fatalf("missing %s in %v", want, options)
		}
	}
}

func TestConfigStoreRoundTrip(t *testing.T) {
	path := t.TempDir() + "/config.json"
	store, err := OpenConfigStore(path)
	if err != nil {
		t.Fatal(err)
	}
	cfg := store.Get()
	cfg.DefaultDataSource = "formal"
	cfg.AllowedOrigins = []string{"https://example.test"}
	cfg.PreviewEnrollmentSemester = "2027-03"
	cfg.PreviewEnrollmentBatchID = 12345678901
	if err = store.Save(cfg); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenConfigStore(path)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(cfg, reopened.Get()) {
		t.Fatalf("round trip mismatch\n%#v\n%#v", cfg, reopened.Get())
	}
}

func TestParseAutomationForm(t *testing.T) {
	current := DefaultRuntimeConfig()
	current.SelectionSource = "kkap"
	cfg, err := ParseAutomationForm(map[string]string{
		"autoSyncEnabled": "on", "autoSyncIntervalMinutes": "120",
		"selectionScheduleWatchEnabled": "on", "formalScheduleStableChecks": "3",
		"courseDetailsEnabled":      "on",
		"courseDetailsRefreshHours": "72", "courseDetailsMaxPerRun": "40",
		"courseDetailsDelayMilliseconds": "500",
	}, current)
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.AutoSyncEnabled || cfg.AutoSyncIntervalMinutes != 120 || !cfg.SelectionScheduleWatchEnabled || cfg.FormalScheduleStableChecks != 3 || !cfg.CourseDetailsEnabled {
		t.Fatalf("unexpected automation config: %#v", cfg)
	}
}

func TestActiveAcquisitionProfileSeparatesPreselectFromSharedSelection(t *testing.T) {
	cfg := DefaultRuntimeConfig()
	cfg.SelectionSource = "kkap"
	cfg.PreselectSemester = "2027-03"
	cfg.SelectionSemester = "2026-09"
	cfg.DefaultDataSource = "pre"
	pre := cfg.ActiveAcquisitionProfile()
	if pre.RawFilename != "preselect_catalog.json" || pre.KKAPEnabled || pre.LiveEnrollment || cfg.LiveEnrollmentTarget() != "2026-09" {
		t.Fatalf("pre profile = %#v", pre)
	}
	cfg.DefaultDataSource = "formal"
	selection := cfg.ActiveAcquisitionProfile()
	if selection.Semester != "2026-09" || selection.RawFilename != "formal_schedule.json" || selection.CapacityFilename != "formal_capacity.json" || selection.Label != "正选/补退选" || selection.CapacityURL != DefaultCapacityURL {
		t.Fatalf("selection profile = %#v", selection)
	}
}

func TestSelectionStepDerivesFromCapacityURL(t *testing.T) {
	cfg := DefaultRuntimeConfig()
	cfg.SelectionSource = "kkap"
	// 默认（正选）应当派生出 Step3；改成补退选的 URL 后自动跟到 Step4，
	// 前端的「跳转此课程选课界面」就是靠这个值跟随阶段的。
	if got := cfg.SelectionStep(); got != "Step3" {
		t.Fatalf("default SelectionStep = %q, want Step3", got)
	}
	cfg.SelectionCapacityURL = "https://xk.jxnu.edu.cn/Step4/ChangeClass.aspx?kch={courseId}&action=change"
	if got := cfg.SelectionStep(); got != "Step4" {
		t.Fatalf("SelectionStep = %q, want Step4", got)
	}
	// 取不到时返回空串，让调用方各自回落，而不是硬塞一个可能已关闭的阶段。
	cfg.SelectionCapacityURL = "https://xk.jxnu.edu.cn/ChangeClass.aspx?kch={courseId}"
	if got := cfg.SelectionStep(); got != "" {
		t.Fatalf("SelectionStep without step segment = %q, want empty", got)
	}
}

func TestConfigStoreMigratesV4SharedTargetToStageTargets(t *testing.T) {
	path := t.TempDir() + "/config.json"
	raw := []byte(`{"version":4,"defaultDataSource":"formal","liveEnrollmentSemester":"2026-09","scheduleSyncSemester":"2027-03","studentScheduleTerm":"","enrollmentRefreshSeconds":30,"studentCacheSeconds":600,"capacityEnabled":true,"capacityStep":"Step2","capacityDelayMilliseconds":100,"minScheduleRows":6000,"minFormalSections":7000,"minCapacityVisible":300,"allowedOrigins":[],"autoSyncEnabled":true,"autoSyncIntervalMinutes":60,"formalScheduleWatchEnabled":true,"formalScheduleStableChecks":2,"courseDetailsEnabled":true,"courseDetailsRefreshHours":168,"courseDetailsMaxPerRun":30,"courseDetailsDelayMilliseconds":300}`)
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := OpenConfigStore(path)
	if err != nil {
		t.Fatal(err)
	}
	cfg := store.Get()
	if cfg.Version != 6 || cfg.SelectionSource != "jwxt" || cfg.EnrollmentRefreshSeconds != 900 || cfg.PreselectSemester != "2027-03" || cfg.SelectionSemester != "2027-03" || !cfg.SelectionCapacityEnabled || !strings.Contains(cfg.SelectionCapacityURL, "/Step2/") || cfg.MinSelectionSections != 4000 {
		t.Fatalf("migration result = %#v", cfg)
	}
}

func TestSemesterFromSchoolDate(t *testing.T) {
	cases := map[string]string{
		"2026/9/1 0:00:00": "2026-09",
		"2027/3/1 0:00:00": "2027-03",
	}
	for input, want := range cases {
		got, ok := SemesterFromSchoolDate(input)
		if !ok || got != want {
			t.Errorf("%q => %q,%v want %q", input, got, ok, want)
		}
	}
	if _, ok := SemesterFromSchoolDate("2027/6/1 0:00:00"); ok {
		t.Fatal("unexpected non-semester month accepted")
	}
}

func TestSelectionSourceValidation(t *testing.T) {
	cfg := DefaultRuntimeConfig()
	if cfg.SelectionSource != "jwxt" || !cfg.UseJWXT() || cfg.EnrollmentRefreshSeconds != 900 ||
		cfg.SelectionSemester != "2027-03" || cfg.PreselectSemester != "2027-03" {
		t.Fatal("new deployments must use JWXT and the spring 2027 targets")
	}
	for _, tc := range []struct {
		source  string
		seconds int
		valid   bool
	}{
		{"", 5, false}, {"", 300, true}, {"kkap", 5, true}, {"kkap", 4, false},
		{"jwxt", 299, false}, {"jwxt", 300, true}, {"jwxt", 3600, true}, {"jwxt", 3601, false},
		{"other", 300, false},
	} {
		cfg.SelectionSource, cfg.EnrollmentRefreshSeconds = tc.source, tc.seconds
		if err := cfg.Validate(); (err == nil) != tc.valid {
			t.Errorf("source %q refresh %d: %v", tc.source, tc.seconds, err)
		}
	}
	cfg.SelectionSource, cfg.SelectionCapacityURL = "jwxt", ""
	if err := cfg.Validate(); err != nil {
		t.Fatalf("JWXT must not require a legacy URL: %v", err)
	}
	cfg.SelectionSource = "kkap"
	if err := cfg.Validate(); err == nil {
		t.Fatal("legacy collector accepted a missing capacity URL")
	}
}

func TestJWXTProfilePreservesThresholdsAndLegacySettings(t *testing.T) {
	cfg := DefaultRuntimeConfig()
	cfg.SelectionSemester = "2027-03"
	cfg.SelectionCapacityEnabled = true
	cfg.SelectionSource = "kkap"
	legacy := cfg.ActiveAcquisitionProfile()
	cfg.SelectionSource = "jwxt"
	cfg.EnrollmentRefreshSeconds = 300
	formal := cfg.ActiveAcquisitionProfile()
	if formal.KKAPEnabled || formal.CapacityEnabled || formal.CourseDetailsEnabled || formal.CapacityURL != "" || cfg.SelectionStep() != "" {
		t.Fatalf("legacy collection still active: %#v", formal)
	}
	if !formal.LiveEnrollment || formal.Semester != "2027-03" || formal.MinScheduleRows != legacy.MinScheduleRows ||
		formal.MinSections != legacy.MinSections || formal.MinCapacityVisible != legacy.MinCapacityVisible {
		t.Fatalf("unexpected JWXT profile: %#v", formal)
	}
	cfg.DefaultDataSource = "pre"
	if cfg.ActiveAcquisitionProfile().RawFilename != "preselect_catalog.json" || cfg.LiveEnrollmentTarget() != "2027-03" {
		t.Fatal("homepage stage changed the independent enrollment target")
	}
	cfg.DefaultDataSource = "formal"
	cfg.SelectionSource = ""
	if !cfg.UseJWXT() || cfg.ActiveAcquisitionProfile() != formal {
		t.Fatal("missing selectionSource fell back to legacy collection")
	}
	cfg.SelectionSource = "kkap"
	if cfg.ActiveAcquisitionProfile() != legacy || cfg.SelectionStep() != "Step3" {
		t.Fatal("switching back did not restore legacy collection")
	}
}

func TestMigrateSelectionSourceOnlyOnce(t *testing.T) {
	for _, tc := range []struct {
		name                string
		raw                 string
		source, formal, pre string
		refresh             int
	}{
		{"missing", `{"version":6,"selectionSemester":"2026-09","preselectSemester":"2026-09","enrollmentRefreshSeconds":30}`, "jwxt", "2027-03", "2027-03", 900},
		{"empty", `{"version":6,"selectionSource":"","selectionSemester":"2026-09","preselectSemester":"2027-09","enrollmentRefreshSeconds":300}`, "jwxt", "2027-03", "2027-09", 300},
		{"custom", `{"version":6,"selectionSemester":"2026-03","preselectSemester":"2025-09","enrollmentRefreshSeconds":600}`, "jwxt", "2026-03", "2025-09", 600},
		{"future", `{"version":5,"selectionSemester":"2027-09","preselectSemester":"2027-03","enrollmentRefreshSeconds":299}`, "jwxt", "2027-09", "2027-03", 900},
		{"manual-kkap", `{"version":6,"selectionSource":"kkap","selectionSemester":"2026-09","preselectSemester":"2026-09","enrollmentRefreshSeconds":5}`, "kkap", "2026-09", "2026-09", 5},
		{"manual-jwxt", `{"version":6,"selectionSource":"jwxt","selectionSemester":"2026-09","preselectSemester":"2027-03","enrollmentRefreshSeconds":360}`, "jwxt", "2026-09", "2027-03", 360},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := t.TempDir() + "/config.json"
			if err := os.WriteFile(path, []byte(tc.raw), 0o600); err != nil {
				t.Fatal(err)
			}
			store, err := OpenConfigStore(path)
			if err != nil {
				t.Fatal(err)
			}
			cfg := store.Get()
			if cfg.Version != 6 || cfg.SelectionSource != tc.source || cfg.SelectionSemester != tc.formal ||
				cfg.PreselectSemester != tc.pre || cfg.EnrollmentRefreshSeconds != tc.refresh {
				t.Fatalf("unexpected migrated config: %#v", cfg)
			}
			var persisted RuntimeConfig
			if err := readJSONFile(path, &persisted); err != nil || persisted.SelectionSource != tc.source {
				t.Fatalf("explicit migration marker missing: %v", err)
			}
			if err := store.Reload(); err != nil || !reflect.DeepEqual(store.Get(), cfg) {
				t.Fatalf("reload changed config: %v", err)
			}
		})
	}
}

func TestSelectionSourceMigrationPreservesOtherSettings(t *testing.T) {
	path := t.TempDir() + "/config.json"
	before := DefaultRuntimeConfig()
	before.SelectionSource = ""
	before.SelectionSemester = "2026-09"
	before.EnrollmentRefreshSeconds = 60
	before.SelectionScheduleWatchEnabled = false
	before.SelectionCapacityEnabled = true
	before.AutoSyncEnabled = false
	before.DefaultDataSource = "pre"
	before.StudentCacheSeconds = 177
	before.SiteOrigin = "https://elective.example.edu"
	before.AllowedOrigins = []string{before.SiteOrigin}
	if err := WriteJSON(path, before, 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := OpenConfigStore(path)
	if err != nil {
		t.Fatal(err)
	}
	want := before
	want.SelectionSource, want.SelectionSemester, want.EnrollmentRefreshSeconds = "jwxt", "2027-03", 900
	if !reflect.DeepEqual(store.Get(), want) {
		t.Fatal("the source migration must not reset unrelated operational settings")
	}
}
