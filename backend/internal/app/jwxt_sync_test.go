package app

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Cross the actual Go -> Python -> versioned frontend files boundary in a scratch repo.
func TestJWXTBuildProducesVersionedSections(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		python, err = exec.LookPath("python")
		if err != nil {
			t.Skip("Python not installed")
		}
	}
	build, err := filepath.Abs("../../../build_data.py")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	cfg := DefaultRuntimeConfig()
	cfg.SelectionSource, cfg.SelectionSemester = "jwxt", "2027-03"
	target, _ := ResolveAcquisitionTarget(cfg.SelectionSemester)
	lesson := sampleJWXTLesson(t)
	data, err := buildJWXT([]jwxtLesson{lesson}, map[int64]int{lesson.ID: 35}, target, time.Now(), 1, false)
	if err != nil {
		t.Fatal(err)
	}
	sem := filepath.Join(dir, "data", "semesters", cfg.SelectionSemester)
	runner := &SyncRunner{watchPath: filepath.Join(dir, "watch.json")}
	wait, err := runner.importJWXT(data, cfg, false, filepath.Join(sem, "raw", "formal_schedule.json"),
		filepath.Join(sem, "raw", "formal_capacity.json"), filepath.Join(sem, "meta.json"))
	if err != nil || wait != "" {
		t.Fatalf("import: %v %s", err, wait)
	}
	cmd := exec.CommandContext(t.Context(), python, "-X", "utf8", build)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build: %v %s", err, out)
	}
	var manifest struct{ FormalSections map[string]string }
	if err = readJSONFile(filepath.Join(dir, "public", "data_manifest.json"), &manifest); err != nil {
		t.Fatal(err)
	}
	var rows []struct {
		ID, ClassName, Teacher, Schedule string
		Credits                          float64
		Capacity                         int
		Meetings                         []struct{ Weeks, Classroom string }
	}
	if err = readJSONFile(filepath.Join(dir, "public", manifest.FormalSections[cfg.SelectionSemester]), &rows); err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].ID != "000017" || rows[0].Credits != 1.5 || rows[0].Capacity != 36 ||
		rows[0].ClassName != data.Enrollment.Items[0][1] || rows[0].Teacher != data.Enrollment.Items[0][2] ||
		rows[0].Schedule != "星期四-第10~12节 / 星期四-第10~11节" || len(rows[0].Meetings) != 2 ||
		rows[0].Meetings[1].Weeks != "11周" || rows[0].Meetings[1].Classroom != "A414" {
		t.Fatalf("unexpected public sections: %+v", rows)
	}
}

func TestJWXTForPublish(t *testing.T) {
	cfg := DefaultRuntimeConfig()
	cfg.SelectionSource, cfg.SelectionSemester = "jwxt", "2027-03"
	cfg.EnrollmentRefreshSeconds = 300
	cfg.MinSelectionScheduleRows, cfg.MinSelectionSections, cfg.MinSelectionCapacityVisible = 3, 2, 1
	now := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	fixture := func() *JWXTPreview {
		t.Helper()
		target := AcquisitionTarget{Semester: cfg.SelectionSemester, SchoolDate: "2027/3/1 0:00:00"}
		limit, zero := 10, 0
		a := jwxtLesson{ID: 1, Code: "01", LimitCount: &limit}
		a.Course.Code, a.Course.NameZh = "000001", "课程"
		a.DateTimePlace.TextZh = "1~8周 星期一 1~2节;9~16周 星期三 3~4节"
		b := a
		b.ID, b.Code, b.LimitCount, b.DateTimePlace.TextZh = 2, "02", &zero, "未排课"
		data, err := buildJWXT([]jwxtLesson{a, b}, map[int64]int{1: 3, 2: 0}, target, now, 2, false)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	path := filepath.Join(t.TempDir(), "jwxt_latest.json")
	if err := WriteJSON(path, fixture(), 0o600); err != nil {
		t.Fatal(err)
	}
	data, err := readJWXTForSync(path, cfg, now.Add(10*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := readJWXTForSync(path, cfg, now.Add(10*time.Minute+time.Second)); err == nil {
		t.Fatal("accepted an expired snapshot")
	}
	data.Capacity.Courses[0].Classes[1].Enrolled = nil
	if err := validateJWXTForPublish(data, cfg, now); err != nil {
		t.Fatalf("class with unknown capacity: %v", err)
	}
	for name, corrupt := range map[string]func(*JWXTPreview){
		"test":                      func(d *JWXTPreview) { d.Test = true },
		"test capacity":             func(d *JWXTPreview) { d.Capacity.Config["test"] = true },
		"wrong capture":             func(d *JWXTPreview) { d.Capacity.FetchedAt = now.Add(-time.Second).Format(time.RFC3339) },
		"missing meeting":           func(d *JWXTPreview) { d.Enrollment.SourceRows++ },
		"preview":                   func(d *JWXTPreview) { d.PreviewOnly = true },
		"filtered":                  func(d *JWXTPreview) { d.Unfiltered = false },
		"partial":                   func(d *JWXTPreview) { d.Start = 2 },
		"missing page":              func(d *JWXTPreview) { d.Total++ },
		"future":                    func(d *JWXTPreview) { d.Enrollment.FetchedAt = now.Add(61 * time.Second).Format(time.RFC3339) },
		"wrong enrollment semester": func(d *JWXTPreview) { d.Enrollment.Semester = "2026-09" },
		"wrong schedule semester":   func(d *JWXTPreview) { d.Schedule[2].RawSemester = "2026/9/1" },
		"wrong capacity semester":   func(d *JWXTPreview) { d.Capacity.Semester = "2026-09" },
		"conflicting counts":        func(d *JWXTPreview) { d.Schedule[1].EnrolledText = "4" },
		"missing capacity":          func(d *JWXTPreview) { d.Capacity.Courses[0].Classes = d.Capacity.Courses[0].Classes[:1] },
		"duplicate capacity":        func(d *JWXTPreview) { d.Capacity.Courses[0].Classes[1] = d.Capacity.Courses[0].Classes[0] },
		"wrong capacity counts":     func(d *JWXTPreview) { *d.Capacity.Courses[0].Classes[0].Enrolled++ },
		"missing limits":            func(d *JWXTPreview) { d.Enrollment.Limits = nil },
		"wrong limit":               func(d *JWXTPreview) { *d.Enrollment.Limits[0]++ },
		"unknown as zero":           func(d *JWXTPreview) { d.Enrollment.Limits[1] = new(int) },
		"misaligned limits": func(d *JWXTPreview) {
			d.Enrollment.Limits[0], d.Enrollment.Limits[1] = d.Enrollment.Limits[1], d.Enrollment.Limits[0]
		},
		"wrong enrollment items": func(d *JWXTPreview) { d.Enrollment.Items[0] = d.Enrollment.Items[1] },
	} {
		t.Run(name, func(t *testing.T) {
			snapshot := fixture()
			corrupt(snapshot)
			if err := validateJWXTForPublish(snapshot, cfg, now); err == nil {
				t.Fatal("accepted an invalid snapshot")
			}
		})
	}
	for _, minimum := range []*int{&cfg.MinSelectionScheduleRows, &cfg.MinSelectionSections, &cfg.MinSelectionCapacityVisible} {
		*minimum++
		if err := validateJWXTForPublish(data, cfg, now); err == nil {
			t.Fatalf("accepted a snapshot below minimum %d", *minimum)
		}
		*minimum--
	}
}

func TestJWXTImportWaitsForIndependentCapturesAndWritesOnlyChanges(t *testing.T) {
	dir := t.TempDir()
	runner := &SyncRunner{watchPath: filepath.Join(dir, "watch.json")}
	cfg := DefaultRuntimeConfig()
	cfg.SelectionSource = "jwxt"
	cfg.SelectionSemester = "2027-03"
	cfg.FormalScheduleStableChecks = 2
	schedule := filepath.Join(dir, "raw", "formal_schedule.json")
	capacity := filepath.Join(dir, "raw", "formal_capacity.json")
	meta := filepath.Join(dir, "meta.json")
	snapshot := &JWXTPreview{
		Schedule: []ScheduleRow{{
			CourseID: "000001", ClassID: "01", ClassName: "甲班", EnrolledText: "3",
			Weeks: "1~16周", CourseInfo: map[string]string{"学分": "1.5"},
		}},
		Enrollment: &EnrollmentSnapshot{FetchedAt: "2027-01-01T00:00:00Z"},
		Capacity:   CapacitySnapshot{Semester: cfg.SelectionSemester},
	}
	enrolled, left := 3, 7
	snapshot.Capacity.Courses = []CapacityCourse{{CourseID: "000001", Classes: []CapacityClass{{
		ClassID: "01", ClassName: "甲班", Enrolled: &enrolled, Remaining: &left,
	}}}}
	run := func(scheduled bool, wait bool) {
		t.Helper()
		snapshot.Capacity.FetchedAt = snapshot.Enrollment.FetchedAt
		message, err := runner.importJWXT(snapshot, cfg, scheduled, schedule, capacity, meta)
		if err != nil || (wait && !strings.Contains(message, "1/2")) || (!wait && message != "") {
			t.Fatalf("waiting=%v, got %q, %v", wait, message, err)
		}
	}
	read := func(path string) []byte {
		t.Helper()
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	run(true, true)
	run(true, true)
	snapshot.Enrollment.FetchedAt = "2027-01-01T08:00:00+08:00"
	run(true, true)
	snapshot.Enrollment.FetchedAt = "2026-12-31T23:30:00Z"
	if _, err := runner.importJWXT(snapshot, cfg, true, schedule, capacity, meta); err == nil {
		t.Fatal("accepted a capture older than the last one")
	}
	for _, path := range []string{schedule, capacity, meta} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("wrote %s before second independent capture", path)
		}
	}
	snapshot.Enrollment.FetchedAt = "2027-01-01T00:30:00Z"
	run(true, false)
	raw, limits := read(schedule), read(capacity)
	if !bytes.Contains(read(meta), []byte(cfg.SelectionSemester)) {
		t.Fatal("missing semester label")
	}
	enrolled, left = 4, 6
	snapshot.Enrollment.FetchedAt = "2027-01-01T01:00:00Z"
	snapshot.Schedule[0].EnrolledText = "4"
	run(true, false)
	if !bytes.Equal(raw, read(schedule)) || !bytes.Equal(limits, read(capacity)) {
		t.Fatal("only enrollment changed, but raw was rewritten")
	}
	left = 8
	snapshot.Enrollment.FetchedAt = "2027-01-01T01:30:00Z"
	run(true, false)
	if !bytes.Equal(raw, read(schedule)) || bytes.Equal(limits, read(capacity)) {
		t.Fatal("a changed limit should update capacity only")
	}
	snapshot.Schedule[0].Weeks = "1~8周"
	snapshot.Enrollment.FetchedAt = "2027-01-01T02:00:00Z"
	run(true, true)
	snapshot.Schedule[0].CourseInfo = map[string]string{"学分": "2"}
	snapshot.Enrollment.FetchedAt = "2027-01-01T02:30:00Z"
	run(true, true)
	if !bytes.Equal(raw, read(schedule)) {
		t.Fatal("unstable schedule replaced previous raw")
	}
	run(false, false)
	if bytes.Equal(raw, read(schedule)) {
		t.Fatal("manual import did not accept a valid changed schedule")
	}
}

func TestJWXTUnknownCapacityIsNotZero(t *testing.T) {
	snapshot := CapacitySnapshot{Courses: []CapacityCourse{{CourseID: "1", Classes: []CapacityClass{{
		ClassID: "01", ClassName: "甲班",
	}}}}}
	if got, ok := jwxtLimits(snapshot)[[3]string{"1", "01", "甲班"}]; !ok || got != -1 {
		t.Fatalf("unknown limit = %d, present = %v", got, ok)
	}
}
