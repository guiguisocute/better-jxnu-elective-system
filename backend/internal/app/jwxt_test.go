package app

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func sampleJWXTLesson(t *testing.T) jwxtLesson {
	t.Helper()
	const payload = `{
		"id": 9876543210, "code": "001234-02", "nameZh": "示例班",
		"course": {"code":"000017", "nameZh":" 示例课程 ", "credits":1.5},
		"courseType": {"nameZh":"专业限选"}, "openDepartment":{"nameZh":"示例学院"},
		"teachers":[{"id":7654321,"nameZh":"教师甲"}, {"nameZh":" 教师乙 "}],
		"dateTimePlace":{"textZh":"1~10周 星期四 10~12节 瑶湖校区 A414;\n11周 星期四 10~11节 瑶湖校区 A414"},
		"campus":{"nameZh":"瑶湖校区"}, "limitCount": 36,
		"student":{"nameZh":"保密信息"}
	}`
	var lesson jwxtLesson
	if err := json.Unmarshal([]byte(payload), &lesson); err != nil {
		t.Fatal(err)
	}
	return lesson
}

func TestBuildJWXTJoinsByLessonIDAndPreservesCodes(t *testing.T) {
	target, _ := ResolveAcquisitionTarget("2027-03")
	at := time.Date(2026, 12, 31, 14, 0, 0, 0, time.FixedZone("UTC+8", 8*60*60))
	first := sampleJWXTLesson(t)
	second := first
	second.ID, second.Code = 23, "001234-03"
	second.DateTimePlace.TextZh = "1~16周 星期五 8~9节 瑶湖校区 W4202"
	out, err := buildJWXT([]jwxtLesson{first, second}, map[int64]int{9876543210: 35, 23: 36}, target, at, 2, false)
	if err != nil {
		t.Fatal(err)
	}
	if out.PreviewOnly || out.Test || !out.Unfiltered || out.Start != 1 || out.Total != 2 || len(out.Schedule) != 3 {
		t.Fatalf("unexpected snapshot: %+v", out)
	}
	a, b, c := out.Schedule[0], out.Schedule[1], out.Schedule[2]
	if a.CourseID != "000017" || a.ClassID != "001234-02" || a.CourseName != "示例课程" ||
		a.ClassName != "001234-02 示例班" || a.ClassName == c.ClassName || a.Department != "示例学院" ||
		a.Teacher != "教师甲、教师乙" || a.TeacherInfo != nil || a.RawSemester != target.SchoolDate {
		t.Fatalf("wrong identity: %+v", a)
	}
	if info := a.CourseInfo.(map[string]string); info["学分"] != "1.5" || info["课程类别"] != "专业限选" {
		t.Fatalf("course info: %+v", info)
	}
	if a.Sequence != "1" || a.Weeks != "1~10周" || a.Weekday != "星期四" || a.Period != "第10~12节" ||
		b.Weeks != "11周" || b.Period != "第10~11节" || b.Classroom != "A414" ||
		c.Sequence != "3" || c.Classroom != "W4202" || c.Period != "第8~9节" {
		t.Fatalf("meetings: %+v", out.Schedule)
	}
	if e := out.Enrollment; e.ClassCount != 2 || e.SourceRows != 3 || e.Items[0][3] != 35 || e.Items[1][3] != 36 ||
		e.Semester != target.Semester || e.FetchedAt != "2026-12-31T06:00:00Z" || e.FetchedAt != out.Capacity.FetchedAt {
		t.Fatalf("enrollment: %+v", e)
	}
	classes := out.Capacity.Courses[0].Classes
	if s := out.Capacity.Summary; s.Total != 1 || s.Visible != 1 || len(classes) != 2 ||
		*classes[0].Remaining != 1 || classes[0].Full || *classes[1].Remaining != 0 || !classes[1].Full {
		t.Fatalf("capacity: %+v", out.Capacity)
	}
	raw, err := json.Marshal(out)
	if err != nil || strings.Contains(string(raw), "7654321") || strings.Contains(string(raw), "保密信息") {
		t.Fatal("snapshot must omit internal IDs and student fields")
	}
}

func TestBuildJWXTPreviewAndUnknownLimits(t *testing.T) {
	target, _ := ResolveAcquisitionTarget("2027-03")
	lesson := sampleJWXTLesson(t)
	lesson.DateTimePlace.TextZh = "未排课"
	lesson.NameZh, lesson.Teachers = "", nil
	negative, zero, tooSmall := -1, 0, 3
	for _, tc := range []struct {
		limit         *int
		count, total  int
		test, preview bool
	}{
		{nil, 0, 1, false, false},
		{&negative, 1, 1, true, true},
		{&zero, 0, 2, false, true},
		{&tooSmall, 4, 1, false, false},
	} {
		lesson.LimitCount = tc.limit
		out, err := buildJWXT([]jwxtLesson{lesson}, map[int64]int{lesson.ID: tc.count}, target, time.Now(), tc.total, tc.test)
		if err != nil {
			t.Fatal(err)
		}
		if out.PreviewOnly != tc.preview || out.Test != tc.test || out.Total != tc.total || !out.Unfiltered {
			t.Fatalf("wrong preview flags: %+v", out)
		}
		cls := out.Capacity.Courses[0].Classes[0]
		if out.Capacity.Summary.Visible != 0 || cls.Remaining != nil || cls.Full || *cls.Enrolled != tc.count ||
			len(out.Schedule) != 1 || out.Schedule[0].Period != "" || cls.ClassName != lesson.Code || cls.Teacher != "" {
			t.Fatalf("unknown capacity or slot treated as known: %+v", out)
		}
	}
}

func TestBuildJWXTRejectsIncompleteOrAmbiguousData(t *testing.T) {
	target, _ := ResolveAcquisitionTarget("2027-03")
	first := sampleJWXTLesson(t)
	for name, change := range map[string]func(*jwxtLesson, map[int64]int){
		"missing count":        func(l *jwxtLesson, counts map[int64]int) { delete(counts, l.ID) },
		"negative count":       func(l *jwxtLesson, counts map[int64]int) { counts[l.ID] = -1 },
		"duplicate ID":         func(l *jwxtLesson, _ map[int64]int) { l.ID = first.ID },
		"duplicate code":       func(l *jwxtLesson, _ map[int64]int) { l.Code = first.Code },
		"course name conflict": func(l *jwxtLesson, _ map[int64]int) { l.Course.NameZh = "另一门课程" },
		"empty course code":    func(l *jwxtLesson, _ map[int64]int) { l.Course.Code = "" },
		"partial meeting":      func(l *jwxtLesson, _ map[int64]int) { l.DateTimePlace.TextZh += ";待定格式" },
		"invalid periods":      func(l *jwxtLesson, _ map[int64]int) { l.DateTimePlace.TextZh = "1周 星期日 9~8节" },
	} {
		t.Run(name, func(t *testing.T) {
			second := first
			second.ID, second.Code = 2, "000018-09"
			counts := map[int64]int{first.ID: 0, second.ID: 1}
			change(&second, counts)
			out, err := buildJWXT([]jwxtLesson{first, second}, counts, target, time.Now(), 2, false)
			if err == nil || out != nil {
				t.Fatal("accepted incomplete or inconsistent capture")
			}
		})
	}
}

func TestJWXTMeetingsRespectCampusAndSinglePeriod(t *testing.T) {
	rows, err := jwxtMeetings(ScheduleRow{}, "1周 星期一 12节 6201；2周 星期二 3~4节 上饶校区 201", "青山湖校区")
	if err != nil || len(rows) != 2 || rows[0].Classroom != "青山湖校区 6201" || rows[0].Period != "第12~12节" ||
		rows[1].Classroom != "上饶校区 201" {
		t.Fatalf("meetings = %+v, error = %v", rows, err)
	}
}

func TestJWXTClockTimesAndHashCode(t *testing.T) {
	target, _ := ResolveAcquisitionTarget("2027-03")
	lesson := sampleJWXTLesson(t)
	lesson.Code = "001231#1_0002"
	lesson.DateTimePlace.TextZh = "1~16周 星期一 14:50~16:10 瑶湖校区 W3109; 1周 星期五 10~12节"
	rows, cls, err := lesson.parse(target, 3)
	if err != nil || len(rows) != 2 || rows[0].ClassID != lesson.Code || cls.ClassID != lesson.Code ||
		rows[0].StartEnd != "14:50~16:10" || rows[0].Period != "第7~8节" || rows[0].Classroom != "W3109" ||
		rows[1].StartEnd != "" || rows[1].Period != "第10~12节" {
		t.Fatalf("rows = %+v, class = %+v, error = %v", rows, cls, err)
	}
}

func TestJWXTClockOverlap(t *testing.T) {
	for _, tc := range []struct {
		from, to    string
		first, last int
	}{
		{"08:40", "09:40", 2, 2}, {"19:39", "19:51", 10, 11},
		{"12:00", "14:00", 0, 0}, {"14:40", "14:50", 0, 0},
		{"14:60", "16:10", 0, 0}, {"15:20", "15:10", 0, 0},
	} {
		if first, last := jwxtClockPeriods(tc.from, tc.to); first != tc.first || last != tc.last {
			t.Errorf("%s~%s mapped to %d~%d", tc.from, tc.to, first, last)
		}
	}
}

func TestJWXTLimitsAlignWithSortedEnrollment(t *testing.T) {
	target, _ := ResolveAcquisitionTarget("2027-03")
	a := sampleJWXTLesson(t)
	b, c := a, a
	b.Code, b.ID, b.LimitCount = "001234-01", 2, nil
	limit := 19
	c.Code, c.ID, c.LimitCount = "001234-03", 3, &limit
	data, err := buildJWXT([]jwxtLesson{c, a, b}, map[int64]int{a.ID: 35, b.ID: 0, c.ID: 19}, target, time.Now(), 3, false)
	if err != nil {
		t.Fatal(err)
	}
	e := data.Enrollment
	if e.Source != "jwxt" || len(e.Limits) != 3 || e.Items[0][3] != 0 || e.Limits[0] != nil ||
		e.Items[1][3] != 35 || *e.Limits[1] != 36 || e.Items[2][3] != 19 || *e.Limits[2] != 19 {
		t.Fatalf("limits are not paired with enrollment: %+v", e)
	}
	data.Capacity.Courses[0].Classes[1].ClassName = data.Capacity.Courses[0].Classes[0].ClassName
	if _, err := jwxtEnrollmentLimits(e.Items, data.Capacity.Courses); err == nil {
		t.Fatal("accepted ambiguous class name")
	}
}
