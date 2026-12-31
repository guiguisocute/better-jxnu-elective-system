package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	jwxtBase      = "https://jwxt.jxnu.edu.cn"
	jwxtService   = jwxtBase + "/student/sso/login"
	jwxtMenuEntry = "/student/for-std/course-select"
	jwxtAPI       = jwxtBase + "/course-selection-api/api/v1/student/course-select"
	jwxtPageSize  = 20
)

var (
	jwxtEntryLink  = regexp.MustCompile(`\bvar\s+url\s*=\s*['"](https://jwxt\.jxnu\.edu\.cn/course-selection/\?[^'"\s]+)['"]`)
	jwxtTestBatch  = regexp.MustCompile(`测试|内测|试用|演练|模拟`)
	errJWXTExpired = errors.New("新教务选课授权已过期")
)

// 常驻采集器串行使用学生端自己的 CAS 会话。仅允许学校的登录跳转，
// 选课接口不跟随重定向。上游错误可能含票据和个人标识，不回显 URL 或响应正文。
type jwxtClient struct {
	cas       *JWCClient
	auth      string
	pageDelay time.Duration
}

func newJWXTClient(username, password string) *jwxtClient {
	c := NewJWCClient(username, password)
	c.client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) > 8 || req.Method != http.MethodGet || via[0].Header.Get("Authorization") != "" ||
			req.URL.Scheme != "https" || req.URL.User != nil ||
			(req.URL.Host != "uis.jxnu.edu.cn" && req.URL.Host != "jwxt.jxnu.edu.cn") {
			return errors.New("教务登录跳转异常")
		}
		return nil
	}
	return &jwxtClient{cas: c, pageDelay: time.Second}
}

func (c *jwxtClient) login(ctx context.Context) error {
	if c.cas.username == "" || c.cas.password == "" {
		return errors.New("未配置教务账号或密码")
	}
	landing, page, err := c.cas.do(ctx, http.MethodGet, jwxtService, nil, nil)
	if err != nil {
		return errors.New("访问新教务统一认证入口失败")
	}
	u, err := url.Parse(landing.finalURL)
	if err != nil || u.User != nil || u.Scheme != "https" {
		return errors.New("教务登录地址异常")
	}
	if u.Host != "jwxt.jxnu.edu.cn" || u.Path != "/student/home" {
		if u.Host != "uis.jxnu.edu.cn" || u.Path != "/cas/login" || u.Query().Get("service") != jwxtService {
			return errors.New("新教务 CAS 回调与学生入口不符")
		}
		doc, err := parseHTML(page)
		if err != nil || hiddenValue(doc, "execution") == "" {
			return errors.New("未取得 CAS 登录表单")
		}
		pub, key, err := c.cas.do(ctx, http.MethodGet, casBase+"/jwt/publicKey", nil, nil)
		if err != nil || pub.finalURL != casBase+"/jwt/publicKey" {
			return errors.New("获取 CAS 登录公钥失败")
		}
		form, err := casLoginForm(c.cas.username, c.cas.password, hiddenValue(doc, "execution"), key)
		if err != nil {
			return errors.New("CAS 登录表单初始化失败")
		}
		res, _, err := c.cas.do(ctx, http.MethodPost, landing.finalURL, form, http.Header{"Origin": {"https://uis.jxnu.edu.cn"}, "Referer": {landing.finalURL}})
		if err != nil || strings.SplitN(res.finalURL, "?", 2)[0] != jwxtBase+"/student/home" {
			return errors.New("CAS 登录未到达新教务学生首页，请检查账号或在学校完成所需验证")
		}
	}
	_, raw, err := c.cas.do(ctx, http.MethodGet, jwxtBase+"/student/home/menu", nil, nil)
	var menu []struct{ Title, Href string }
	if err != nil || json.Unmarshal([]byte(raw), &menu) != nil {
		return errors.New("读取学生服务菜单失败")
	}
	allowed := false
	for _, item := range menu {
		if item.Title == "选课" && item.Href == jwxtMenuEntry {
			allowed = true
			break
		}
	}
	if !allowed {
		return errors.New("学生菜单未开放选课服务")
	}
	_, entry, err := c.cas.do(ctx, http.MethodGet, jwxtBase+jwxtMenuEntry, nil, nil)
	match := jwxtEntryLink.FindStringSubmatch(entry)
	if err != nil || match == nil {
		return errors.New("学生选课入口不可用")
	}
	link, err := url.Parse(match[1])
	if err != nil || link.Query().Get("token") == "" {
		return errors.New("学校未授予选课服务访问权限")
	}
	c.auth = link.Query().Get("token")
	return nil
}

func (c *jwxtClient) query(ctx context.Context, path string, params any, dst any) error {
	method := http.MethodGet
	var body []byte
	if params != nil {
		method = http.MethodPost
		var err error
		body, err = json.Marshal(params)
		if err != nil {
			return errors.New("组装课程查询失败")
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, jwxtAPI+path, bytes.NewReader(body))
	if err != nil {
		return errors.New("选课查询地址错误")
	}
	req.Header.Set("Authorization", c.auth)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Referer", jwxtBase+"/course-selection/")
	req.Header.Set("User-Agent", backendAgent)
	if params != nil {
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", jwxtBase)
	}
	resp, err := c.cas.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errors.New("新教务查询连接失败")
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized {
		c.auth = ""
		return errJWXTExpired
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("选课查询 HTTP %d", resp.StatusCode)
	}
	raw, err := readLimited(resp.Body, maxJSONBytes)
	if err != nil {
		return errors.New("选课响应过大或传输中断")
	}
	var envelope struct {
		Result *int
		Data   json.RawMessage
	}
	if json.Unmarshal(raw, &envelope) != nil || envelope.Result == nil || *envelope.Result != 0 ||
		len(envelope.Data) == 0 || string(envelope.Data) == "null" || json.Unmarshal(envelope.Data, dst) != nil {
		return errors.New("选课查询未返回预期的业务数据")
	}
	return nil
}

type jwxtTurn struct {
	ID         int64
	Name       string
	AllowEnter bool
}

type jwxtPage struct {
	Lessons  []jwxtLesson
	PageInfo struct{ CurrentPage, RowsInPage, RowsPerPage, TotalRows, TotalPages int }
}

func (c *jwxtClient) fetch(ctx context.Context, semester string, probe bool) (*JWXTPreview, error) {
	return c.fetchBatch(ctx, semester, probe, 0)
}

func (c *jwxtClient) fetchBatch(ctx context.Context, semester string, probe bool, previewBatchID int64) (*JWXTPreview, error) {
	target, ok := ResolveAcquisitionTarget(semester)
	if !ok {
		return nil, errors.New("目标学期格式应为 YYYY-03 或 YYYY-09")
	}
	reusing := c.auth != ""
	if !reusing {
		if err := c.login(ctx); err != nil {
			return nil, err
		}
	}
	var students []int64
	err := c.query(ctx, "/students", nil, &students)
	// 只在新一轮开始前更新过期授权。分页中途过期则丢弃整轮，避免合并不同会话的数据。
	if reusing && errors.Is(err, errJWXTExpired) {
		if err = c.login(ctx); err != nil {
			return nil, err
		}
		err = c.query(ctx, "/students", nil, &students)
	}
	if err != nil {
		return nil, fmt.Errorf("读取当前学籍：%w", err)
	}
	if len(students) != 1 || students[0] <= 0 {
		return nil, errors.New("当前账号没有唯一可用学籍，已停止采集")
	}
	sid := students[0]
	var turns []jwxtTurn
	if err := c.query(ctx, fmt.Sprintf("/open-turns/%d", sid), nil, &turns); err != nil {
		return nil, fmt.Errorf("读取批次：%w", err)
	}
	year, _ := strconv.Atoi(semester[:4])
	term := fmt.Sprintf("%d-%d学年第1学期", year, year+1)
	if strings.HasSuffix(semester, "-03") {
		term = fmt.Sprintf("%d-%d学年第2学期", year-1, year)
	}
	var turn, preview jwxtTurn
	ambiguousPreview := false
	for _, candidate := range turns {
		if !candidate.AllowEnter || candidate.ID <= 0 || !strings.HasPrefix(candidate.Name, term) {
			continue
		}
		// 正式批次优先。只读探针可以发现测试批次，常驻监控只认显式授权的那个。
		if jwxtTestBatch.MatchString(candidate.Name) {
			if probe || candidate.ID == previewBatchID {
				ambiguousPreview = preview.ID != 0
				preview = candidate
			}
			continue
		}
		if turn.ID != 0 {
			return nil, errors.New("有多个匹配批次，无法确定唯一选课范围")
		}
		turn = candidate
	}
	if turn.ID == 0 {
		if ambiguousPreview {
			return nil, errors.New("存在多个匹配测试批次，无法确定唯一选课范围")
		}
		turn = preview
	}
	if turn.ID == 0 {
		return nil, fmt.Errorf("未找到 %s 对本账号开放的正式或已授权选课批次", semester)
	}
	var opts struct {
		Semester struct {
			ID     int64
			NameZh string
		}
		Turn struct {
			ID, SemesterAssoc int64
			Name              string
		}
	}
	if err := c.query(ctx, fmt.Sprintf("/%d/turn/%d/select", sid, turn.ID), nil, &opts); err != nil {
		return nil, fmt.Errorf("读取批次学期：%w", err)
	}
	if opts.Turn.ID != turn.ID || opts.Semester.ID <= 0 || opts.Semester.ID != opts.Turn.SemesterAssoc || opts.Semester.NameZh != term {
		return nil, errors.New("选课批次和目标学期不匹配")
	}
	isTest := jwxtTestBatch.MatchString(turn.Name) || jwxtTestBatch.MatchString(opts.Turn.Name)
	if isTest && !probe && turn.ID != previewBatchID {
		return nil, errors.New("跳过内部测试选课批次")
	}
	var rows []jwxtLesson
	counts := make(map[int64]int)
	captured := time.Now()
	total := 0
	for page := 1; ; page++ {
		if page > 1 {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(c.pageDelay):
			}
		}
		// 列表选课 → 全部课程，清空校区、可选资格、仅看有余量三个条件。
		params := map[string]any{"studentId": sid, "turnId": turn.ID, "semesterId": opts.Semester.ID,
			"pageSize": jwxtPageSize, "pageNo": page, "sortField": "course", "sortType": "ASC",
			"campusId": nil, "canSelect": nil, "hasCount": nil}
		var data jwxtPage
		if err := c.query(ctx, fmt.Sprintf("/query-lesson/%d/%d", sid, turn.ID), params, &data); err != nil {
			return nil, fmt.Errorf("查询第 %d 页：%w", page, err)
		}
		p := data.PageInfo
		if page == 1 {
			total = p.TotalRows
		}
		if total <= 0 || total > 100000 || p.CurrentPage != page || p.TotalRows != total ||
			p.RowsPerPage != jwxtPageSize || p.TotalPages != (total+jwxtPageSize-1)/jwxtPageSize ||
			p.RowsInPage != len(data.Lessons) || len(data.Lessons) != min(jwxtPageSize, total-len(rows)) {
			return nil, fmt.Errorf("第 %d 页不完整或总数变化", page)
		}
		if err := c.readCounts(ctx, data.Lessons, counts); err != nil {
			return nil, fmt.Errorf("第 %d 页人数：%w", page, err)
		}
		rows = append(rows, data.Lessons...)
		if probe || len(rows) == total {
			break
		}
	}
	result, err := buildJWXT(rows, counts, target, captured, total, isTest)
	if err != nil {
		return nil, err
	}
	result.Enrollment.batchID = turn.ID
	if probe {
		result.PreviewOnly = true
		result.Capacity.Config["previewOnly"] = true
	}
	return result, nil
}

func (c *jwxtClient) readCounts(ctx context.Context, lessons []jwxtLesson, counts map[int64]int) error {
	ids := make([]string, len(lessons))
	for i, l := range lessons {
		if l.ID <= 0 {
			return errors.New("缺少教学班标识")
		}
		ids[i] = strconv.FormatInt(l.ID, 10)
	}
	var values map[string]string
	if err := c.query(ctx, "/std-count?lessonIds="+url.QueryEscape(strings.Join(ids, ",")), nil, &values); err != nil {
		return err
	}
	for i, l := range lessons {
		if _, seen := counts[l.ID]; seen {
			return errors.New("教学班重复")
		}
		// 学校格式为“已选-重修-延迟释放”，后两项不能再加到已选人数上。
		fields := strings.Split(values[ids[i]], "-")
		n, err := strconv.Atoi(fields[0])
		if len(fields) != 3 || err != nil || n < 0 {
			return errors.New("教学班人数缺失或格式异常")
		}
		for _, field := range fields[1:] {
			if v, err := strconv.Atoi(field); err != nil || v < 0 {
				return errors.New("教学班人数分项格式异常")
			}
		}
		counts[l.ID] = n
	}
	return nil
}

// ProbeJWXT returns the batch ID and coverage metrics. It cannot write a snapshot even if
// the entire result fits on the first page.
func ProbeJWXT(ctx context.Context, env Environment, semester string) (map[string]any, error) {
	data, err := newJWXTClient(env.XKUsername, env.XKPassword).fetch(ctx, semester, true)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"semester": semester, "batchId": data.Enrollment.batchID, "test": data.Test, "previewOnly": true, "total": data.Total,
		"sampleClasses": data.Enrollment.ClassCount, "sampleRows": len(data.Schedule),
		"sampleCourses": len(data.Capacity.Courses), "sampleCounts": len(data.Enrollment.Items),
		"sampleCoursesWithCapacity": data.Capacity.Summary.Visible,
	}, nil
}
