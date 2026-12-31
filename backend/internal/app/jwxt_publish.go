package app

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"strconv"
	"strings"
	"time"
)

func readJWXTForSync(path string, cfg RuntimeConfig, now time.Time) (*JWXTPreview, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	raw, err := readLimited(file, maxJSONBytes)
	if err != nil {
		return nil, err
	}
	var data JWXTPreview
	if err = json.Unmarshal(raw, &data); err != nil {
		return nil, errors.New("新教务快照格式错误")
	}
	if err = validateJWXTForPublish(&data, cfg, now); err != nil {
		return nil, err
	}
	return &data, nil
}

// 静态同步只接受正式批次，即使当前授权了测试批次的实时监控。
func validateJWXTForPublish(data *JWXTPreview, cfg RuntimeConfig, now time.Time) error {
	if data == nil || data.PreviewOnly || data.Test {
		return errors.New("预览和测试批次不能用于静态同步")
	}
	return validateJWXTForMonitor(data, cfg, now)
}

func validateJWXTForMonitor(data *JWXTPreview, cfg RuntimeConfig, now time.Time) error {
	if data == nil || !data.Unfiltered || data.PreviewOnly != data.Test ||
		data.Capacity.Config["test"] != data.Test || data.Capacity.Config["previewOnly"] != data.PreviewOnly {
		return errors.New("批次标识不一致、单页预览或带筛选条件的数据不能监控")
	}
	enrollment := data.Enrollment
	if enrollment == nil || enrollment.Source != "jwxt" || enrollment.Test != data.Test || !enrollment.matches(cfg) {
		return errors.New("新教务实时人数与当前学期、来源或获准批次不匹配")
	}
	if data.Start != 1 || data.Total < 1 || enrollment.ClassCount != data.Total ||
		len(enrollment.Items) != data.Total || len(enrollment.Limits) != data.Total || enrollment.ConflictCount != 0 || enrollment.SourceRows != len(data.Schedule) {
		return errors.New("教学班分页不完整或已选人数存在冲突")
	}
	captured, err := time.Parse(time.RFC3339, enrollment.FetchedAt)
	if err != nil || data.Capacity.FetchedAt != enrollment.FetchedAt || captured.After(now.Add(time.Minute)) || now.Sub(captured) > 2*time.Duration(cfg.EnrollmentRefreshSeconds)*time.Second {
		return errors.New("新教务快照时间异常或已超过两个采集周期")
	}
	semester := cfg.SelectionSemester
	if enrollment.Semester != semester || data.Capacity.Semester != semester || validateScheduleSemester(data.Schedule, semester) != nil {
		return fmt.Errorf("新教务课表、容量或实时人数与目标学期 %s 不一致", semester)
	}
	if len(data.Schedule) < cfg.MinSelectionScheduleRows || data.Total < cfg.MinSelectionSections {
		return fmt.Errorf("新教务课表 %d 行、教学班 %d 个，低于安全阈值（%d 行、%d 个）", len(data.Schedule), data.Total, cfg.MinSelectionScheduleRows, cfg.MinSelectionSections)
	}

	// 一班可以有多条时段，但只能有一个人数值和一条对应的容量记录。
	type lesson struct{ course, class string }
	type attendance struct {
		name  string
		count int
	}
	counts := make(map[lesson]attendance, data.Total)
	for _, row := range data.Schedule {
		key := lesson{row.CourseID, row.ClassID}
		count, err := strconv.Atoi(strings.TrimSpace(row.EnrolledText))
		value := attendance{row.ClassName, count}
		old, seen := counts[key]
		if key.course == "" || key.class == "" || row.ClassName == "" || err != nil || count < 0 || (seen && old != value) {
			return errors.New("课表缺少教学班标识或授课人数异常")
		}
		counts[key] = value
	}
	if len(counts) != data.Total {
		return fmt.Errorf("课表去重后有 %d 个教学班，与列表总数 %d 不符", len(counts), data.Total)
	}
	visible := 0
	courseIDs := make(map[string]bool)
	for _, course := range data.Capacity.Courses {
		if len(course.Classes) == 0 || courseIDs[course.CourseID] {
			return errors.New("课程重复或缺少教学班容量记录")
		}
		courseIDs[course.CourseID] = true
		hasLimit := false
		for _, class := range course.Classes {
			key := lesson{course.CourseID, class.ClassID}
			value, found := counts[key]
			if !found || value.name != class.ClassName || (class.Enrolled != nil && *class.Enrolled != value.count) {
				return errors.New("教学班容量重复、与课表不匹配或人数不一致")
			}
			delete(counts, key)
			if class.Remaining != nil {
				if class.Enrolled == nil || *class.Remaining < 0 {
					return errors.New("教学班剩余容量异常")
				}
				hasLimit = hasLimit || value.count+*class.Remaining > 0
			}
		}
		if hasLimit {
			visible++
		}
	}
	if len(counts) != 0 || data.Capacity.Summary.Visible != visible || enrollment.CapacityVisible != visible || data.Capacity.Summary.Total != len(data.Capacity.Courses) {
		return errors.New("教学班容量覆盖不完整或汇总不一致")
	}
	if visible < cfg.MinSelectionCapacityVisible {
		return fmt.Errorf("新教务可见容量课程 %d 门，低于安全阈值 %d", visible, cfg.MinSelectionCapacityVisible)
	}
	// 同一聚合函数按课程、班级和老师排序。对比 JSON 兼容落盘前后的 int/float64。
	expected := enrollmentSnapshotFromRows(data.Schedule, semester, captured)
	want, _ := json.Marshal(expected.Items)
	got, err := json.Marshal(enrollment.Items)
	if err != nil || !bytes.Equal(want, got) {
		return errors.New("新教务人数与课表汇总不一致")
	}
	limits, err := jwxtEnrollmentLimits(expected.Items, data.Capacity.Courses)
	if err != nil || !reflect.DeepEqual(limits, enrollment.Limits) {
		return errors.New("新教务实时人数上限与同批教学班容量不一致")
	}
	return nil
}
