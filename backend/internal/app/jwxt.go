package app

import (
	"errors"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// 只解码构建课表所需字段。接口里的教师内部 ID 不是教号。
type jwxtName struct {
	NameZh string `json:"nameZh"`
}

type jwxtLesson struct {
	ID     int64  `json:"id"`
	Code   string `json:"code"`
	NameZh string `json:"nameZh"`
	Course struct {
		Code    string  `json:"code"`
		NameZh  string  `json:"nameZh"`
		Credits float64 `json:"credits"`
	} `json:"course"`
	CourseType     jwxtName   `json:"courseType"`
	OpenDepartment jwxtName   `json:"openDepartment"`
	Teachers       []jwxtName `json:"teachers"`
	DateTimePlace  struct {
		TextZh string `json:"textZh"`
	} `json:"dateTimePlace"`
	Campus     jwxtName `json:"campus"`
	LimitCount *int     `json:"limitCount"`
}

type JWXTPreview struct {
	Unfiltered  bool                `json:"unfiltered"`
	PreviewOnly bool                `json:"previewOnly"`
	Test        bool                `json:"test"`
	Start       int                 `json:"start"`
	Total       int                 `json:"total"`
	Schedule    []ScheduleRow       `json:"schedule"`
	Capacity    CapacitySnapshot    `json:"capacity"`
	Enrollment  *EnrollmentSnapshot `json:"enrollment"`
}

func buildJWXT(data []jwxtLesson, counts map[int64]int, target AcquisitionTarget, capturedAt time.Time, total int, test bool) (*JWXTPreview, error) {
	if len(data) == 0 || len(data) > total || capturedAt.IsZero() {
		return nil, errors.New("新教务教学班列表为空、超出分页范围或缺少采集时间")
	}
	previewOnly := test || len(data) != total
	result := &JWXTPreview{
		Unfiltered: true, PreviewOnly: previewOnly, Test: test, Start: 1, Total: total,
		Capacity: CapacitySnapshot{
			Semester: target.Semester, FetchedAt: capturedAt.UTC().Format(time.RFC3339),
			SourceURL: "https://jwxt.jxnu.edu.cn/course-selection/",
			Config:    map[string]any{"previewOnly": previewOnly, "test": test},
		},
	}
	courses := make(map[string]int)
	ids := make(map[int64]bool)
	classes := make(map[string]bool)
	for i, lesson := range data {
		enrolled, ok := counts[lesson.ID]
		if lesson.ID <= 0 || !ok || enrolled < 0 {
			return nil, fmt.Errorf("新教务第 %d 条教学班缺少有效标识或人数", i+1)
		}
		rows, cls, err := lesson.parse(target, enrolled)
		if err != nil {
			return nil, fmt.Errorf("新教务第 %d 条：%w", i+1, err)
		}
		if ids[lesson.ID] || classes[cls.ClassID] {
			return nil, fmt.Errorf("新教务第 %d 条教学班重复，请检查分页", i+1)
		}
		ids[lesson.ID], classes[cls.ClassID] = true, true

		cid := rows[0].CourseID
		idx, exists := courses[cid]
		if !exists {
			idx = len(result.Capacity.Courses)
			courses[cid] = idx
			result.Capacity.Courses = append(result.Capacity.Courses, CapacityCourse{CourseID: cid, Name: rows[0].CourseName})
		}
		course := &result.Capacity.Courses[idx]
		if course.Name != rows[0].CourseName {
			return nil, fmt.Errorf("新教务第 %d 条同一课程号的名称不一致", i+1)
		}
		course.Classes = append(course.Classes, cls)
		for _, row := range rows {
			row.Sequence = strconv.Itoa(len(result.Schedule) + 1)
			result.Schedule = append(result.Schedule, row)
		}
	}
	result.Capacity.Summary.Total = len(courses)
	for _, course := range result.Capacity.Courses {
		for _, cls := range course.Classes {
			if cls.Remaining != nil {
				result.Capacity.Summary.Visible++
				break
			}
		}
	}
	result.Enrollment = enrollmentSnapshotFromRows(result.Schedule, target.Semester, capturedAt)
	result.Enrollment.Source = "jwxt"
	result.Enrollment.Test = test
	result.Enrollment.CapacityVisible = result.Capacity.Summary.Visible
	if result.Enrollment.ClassCount != len(data) || result.Enrollment.ConflictCount != 0 {
		return nil, errors.New("教学班与人数记录未能一一对应")
	}
	limits, err := jwxtEnrollmentLimits(result.Enrollment.Items, result.Capacity.Courses)
	if err != nil {
		return nil, err
	}
	result.Enrollment.Limits = limits
	return result, nil
}

// 人数按课程、班级和教师排序，容量按接口返回顺序分组。新版班级名称带唯一教学班号。
func jwxtEnrollmentLimits(items []EnrollmentItem, courses []CapacityCourse) ([]*int, error) {
	byClass := make(map[string]*int, len(items))
	for _, course := range courses {
		for _, class := range course.Classes {
			name := cleanText(class.ClassName)
			if _, seen := byClass[name]; name == "" || seen {
				return nil, errors.New("新教务容量缺少唯一教学班名称")
			}
			var limit *int
			if class.Remaining != nil {
				if class.Enrolled == nil || *class.Enrolled < 0 || *class.Remaining < 0 || *class.Enrolled+*class.Remaining <= 0 {
					return nil, errors.New("新教务教学班人数上限异常")
				}
				n := *class.Enrolled + *class.Remaining
				limit = &n
			}
			byClass[name] = limit
		}
	}
	limits := make([]*int, len(items))
	for i, item := range items {
		name, _ := item[1].(string)
		limit, ok := byClass[name]
		if !ok {
			return nil, errors.New("新教务人数与容量的教学班不匹配")
		}
		limits[i] = limit
		delete(byClass, name)
	}
	if len(byClass) != 0 {
		return nil, errors.New("新教务容量存在多余教学班")
	}
	return limits, nil
}

var jwxtClassCode = regexp.MustCompile(`^[0-9A-Za-z$#._-]{1,40}$`)

func (l jwxtLesson) parse(target AcquisitionTarget, enrolled int) ([]ScheduleRow, CapacityClass, error) {
	// 教学班号前缀不一定等于课程号。课程号和教学班号都必须保留前导零。
	cid, code := strings.TrimSpace(l.Course.Code), strings.TrimSpace(l.Code)
	name := cleanText(l.Course.NameZh)
	if !courseIDPattern.MatchString(cid) || !jwxtClassCode.MatchString(code) || name == "" {
		return nil, CapacityClass{}, errors.New("课程号、教学班号或课程名无效")
	}
	if l.Course.Credits < 0 || math.IsNaN(l.Course.Credits) || math.IsInf(l.Course.Credits, 0) {
		return nil, CapacityClass{}, errors.New("学分无效")
	}

	// 旧容量与选班键依赖班级名称，保留编号区分同名班。
	className := cleanText(l.NameZh)
	if className != code && !strings.HasPrefix(className, code+" ") {
		className = strings.TrimSpace(code + " " + className)
	}
	var teachers []string
	for _, teacher := range l.Teachers {
		if text := cleanText(teacher.NameZh); text != "" {
			teachers = append(teachers, text)
		}
	}
	cls := CapacityClass{ClassID: code, ClassName: className, Teacher: strings.Join(teachers, "、"), Enrolled: &enrolled}
	// 空值、零或低于已选人数的上限无法用于推算容量。人数仍然有效。
	if limit := l.LimitCount; limit != nil && *limit > 0 && *limit >= enrolled {
		remaining := *limit - enrolled
		cls.Remaining, cls.Full = &remaining, remaining == 0
	}
	base := ScheduleRow{
		Department: cleanText(l.OpenDepartment.NameZh), CourseName: name, CourseID: cid,
		ClassName: cls.ClassName, ClassID: code, Teacher: cls.Teacher, EnrolledText: strconv.Itoa(enrolled),
		CourseInfo:  map[string]string{"学分": strconv.FormatFloat(l.Course.Credits, 'f', -1, 64), "课程类别": cleanText(l.CourseType.NameZh)},
		RawSemester: target.SchoolDate,
	}
	rows, err := jwxtMeetings(base, l.DateTimePlace.TextZh, cleanText(l.Campus.NameZh))
	return rows, cls, err
}

var jwxtMeeting = regexp.MustCompile(`^([0-9][0-9~,\-、，单双()（）]*周(?:[（(][单双][）)])?)\s+(星期[一二三四五六日天])\s+(?:(\d{1,2})(?:\s*~\s*(\d{1,2}))?节|(\d{1,2}:\d{2})\s*~\s*(\d{1,2}:\d{2}))(?:\s+(.+))?$`)

// 与 tools/jxnu-schedule-export.user.js 的 TIME_METADATA 一致。课间不算占用。
func jwxtClockPeriods(from, to string) (first, last int) {
	start, errStart := time.Parse("15:04", from)
	end, errEnd := time.Parse("15:04", to)
	if errStart != nil || errEnd != nil || !start.Before(end) {
		return 0, 0
	}
	startMin, endMin := start.Hour()*60+start.Minute(), end.Hour()*60+end.Minute()
	starts := [...]int{8 * 60, 8*60 + 50, 9*60 + 40, 10*60 + 30, 11*60 + 20,
		14 * 60, 14*60 + 50, 15*60 + 40, 16*60 + 30, 19 * 60, 19*60 + 50}
	for i, minute := range starts {
		if startMin < minute+40 && minute < endMin {
			if first == 0 {
				first = i + 1
			}
			last = i + 1
		}
	}
	return first, last
}

func jwxtMeetings(base ScheduleRow, text, campus string) ([]ScheduleRow, error) {
	var rows []ScheduleRow
	for _, line := range strings.FieldsFunc(text, func(r rune) bool { return r == '\n' || r == ';' || r == '；' }) {
		line = cleanText(line)
		if line == "" || line == "未排课" || line == "--" || (line == campus && strings.HasSuffix(line, "校区")) {
			continue
		}
		m := jwxtMeeting.FindStringSubmatch(line)
		if m == nil {
			return nil, errors.New("无法识别时间地点")
		}
		row := base
		var start, end int
		if m[5] != "" {
			start, end = jwxtClockPeriods(m[5], m[6])
			if start == 0 {
				return nil, errors.New("起止时间无效或与课表节次不重叠")
			}
			row.StartEnd = m[5] + "~" + m[6]
		} else {
			start, _ = strconv.Atoi(m[3])
			end = start
			if m[4] != "" {
				end, _ = strconv.Atoi(m[4])
			}
			if start < 1 || start > end || end > 12 {
				return nil, errors.New("节次超出 1 至 12 节或顺序颠倒")
			}
		}
		row.Weeks, row.Weekday = m[1], m[2]
		// 单独第十二节也必须写作 12~12，旧数据中的 12 表示第一、二节。
		row.Period = fmt.Sprintf("第%d~%d节", start, end)
		room := m[7]
		if room != "" && campus != "" && !strings.Contains(room, "校区") {
			room = campus + " " + room
		}
		// 瑶湖教室按字母前缀匹配楼栋。其他校区须保留限定词。
		row.Classroom = strings.TrimPrefix(room, "瑶湖校区 ")
		rows = append(rows, row)
	}
	if len(rows) == 0 {
		rows = append(rows, base)
	}
	return rows, nil
}
