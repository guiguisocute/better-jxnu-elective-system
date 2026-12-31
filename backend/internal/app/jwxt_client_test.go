package app

import (
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
)

// Each response is served by the in-memory transport only after verifying the
// exact student-facing read operation. No credentials, browser or server needed.
type jwxtCall struct {
	path      string
	queryPage int // the only POST is a lesson list query
	data      string
}

func fixtureJWXTCalls(total int) []jwxtCall {
	calls := []jwxtCall{
		{"/students", 0, `[71]`},
		{"/open-turns/71", 0, `[{"id":17,"name":"2026-2027学年第2学期 选课批次","allowEnter":true}]`},
		{"/71/turn/17/select", 0, `{"semester":{"id":23,"nameZh":"2026-2027学年第2学期"},"turn":{"id":17,"semesterAssoc":23,"name":"选课批次"}}`},
	}
	for page := 1; (page-1)*20 < total; page++ {
		var lessons, ids, counts []string
		for i := (page-1)*20 + 1; i <= min(total, page*20); i++ {
			ids = append(ids, strconv.Itoa(100+i))
			lessons = append(lessons, fmt.Sprintf(`{"id":%d,"code":"0101-%02d","nameZh":"合班","course":{"code":"000019","nameZh":"示例课程","credits":2},"limitCount":50}`, 100+i, i))
			counts = append(counts, fmt.Sprintf(`"%d":"%d-2-3"`, 100+i, i))
		}
		data := fmt.Sprintf(`{"lessons":[%s],"pageInfo":{"currentPage":%d,"rowsInPage":%d,"rowsPerPage":20,"totalRows":%d,"totalPages":%d}}`,
			strings.Join(lessons, ","), page, len(lessons), total, (total+19)/20)
		calls = append(calls,
			jwxtCall{"/query-lesson/71/17", page, data},
			jwxtCall{"/std-count?lessonIds=" + url.QueryEscape(strings.Join(ids, ",")), 0, "{" + strings.Join(counts, ",") + "}"},
		)
	}
	return calls
}

func fixtureJWXTClient(t *testing.T, calls []jwxtCall) *jwxtClient {
	t.Helper()
	c := newJWXTClient("", "")
	c.pageDelay, c.auth = 0, "fixture"
	c.cas.client.Transport = roundTripperFunc(func(r *http.Request) (*http.Response, error) {
		const api = "https://jwxt.jxnu.edu.cn/course-selection-api/api/v1/student/course-select"
		if len(calls) == 0 || r.URL.String() != api+calls[0].path || r.Header.Get("Authorization") != "fixture" {
			t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		call := calls[0]
		calls = calls[1:]
		if call.queryPage != 0 {
			want := map[string]any{
				"studentId": 71.0, "turnId": 17.0, "semesterId": 23.0, "pageSize": 20.0, "pageNo": float64(call.queryPage),
				"sortField": "course", "sortType": "ASC", "campusId": nil, "canSelect": nil, "hasCount": nil,
			}
			var got map[string]any
			if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/json" ||
				json.NewDecoder(r.Body).Decode(&got) != nil || !maps.Equal(got, want) {
				t.Fatalf("unexpected list query: %v", got)
			}
		} else if r.Method != http.MethodGet || r.ContentLength != 0 {
			t.Fatalf("expected GET without body for %s", call.path)
		}
		body := `{"result":0,"data":` + call.data + "}"
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	t.Cleanup(func() {
		if len(calls) != 0 {
			t.Errorf("%d expected requests not sent", len(calls))
		}
	})
	return c
}

func TestJWXTClientFetchesLastShortPageAndReadsCounts(t *testing.T) {
	calls := fixtureJWXTCalls(21)
	// A simultaneous test turn should not make the official turn ambiguous.
	calls[1].data = `[{"id":9,"name":"2026-2027学年第2学期 内测","allowEnter":true},` + calls[1].data[1:]
	got, err := fixtureJWXTClient(t, calls).fetch(t.Context(), "2027-03", false)
	if err != nil {
		t.Fatal(err)
	}
	if got.PreviewOnly || got.Test || !got.Unfiltered || got.Total != 21 || got.Enrollment.ClassCount != 21 || len(got.Schedule) != 21 {
		t.Fatal("expected a complete 21-lesson capture")
	}
	last := got.Capacity.Courses[0].Classes[20]
	if last.ClassID != "0101-21" || *last.Enrolled != 21 || *last.Remaining != 29 || got.Schedule[20].EnrolledText != "21" {
		t.Fatalf("last page or enrolled count incorrect: %+v", last)
	}
}

func TestJWXTClientSkipsTestBatchExceptForOnePageProbe(t *testing.T) {
	for _, tc := range []struct {
		name                 string
		total, expectedCalls int
		probe                bool
		testAt               int
	}{
		{"skip test in open turns", 21, 2, false, 1},
		{"skip test in turn details", 21, 3, false, 2},
		{"probe test", 21, 5, true, 1},
		{"probe small official batch", 1, 5, true, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := fixtureJWXTCalls(tc.total)[:tc.expectedCalls]
			if tc.testAt != 0 {
				calls[tc.testAt].data = strings.Replace(calls[tc.testAt].data, "选课批次", "内部测试", 1)
			}
			got, err := fixtureJWXTClient(t, calls).fetch(t.Context(), "2027-03", tc.probe)
			if !tc.probe {
				if err == nil || got != nil {
					t.Fatal("test batch automatically collected")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got.Enrollment.batchID != 17 || !got.PreviewOnly || got.Capacity.Config["previewOnly"] != true || got.Test != (tc.testAt != 0) ||
				got.Total != tc.total || got.Enrollment.ClassCount != min(20, tc.total) {
				t.Fatal("probe was not limited to one preview page")
			}
		})
	}
}

func TestJWXTClientRejectsInconsistentResponses(t *testing.T) {
	for _, tc := range []struct {
		name     string
		numCalls int
		from, to string
	}{
		{"multiple student profiles", 1, `[71]`, `[71,72]`},
		{"wrong turn term", 2, `第2学期`, `第1学期`},
		{"wrong semester", 3, `第2学期`, `第1学期`},
		{"wrong semester association", 3, `"semesterAssoc":23`, `"semesterAssoc":24`},
		{"short first page", 4, `"rowsInPage":20`, `"rowsInPage":19`},
		{"total changed", 6, `"totalRows":21`, `"totalRows":22`},
		{"repeated page", 6, `"currentPage":2`, `"currentPage":1`},
		{"missing count", 7, `"121":"21-2-3"`, ""},
		{"invalid count", 7, "21-2-3", "x-2-3"},
		{"invalid count format", 7, "21-2-3", "21-x-y"},
		{"incomplete count", 7, "21-2-3", "21-2"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := fixtureJWXTCalls(21)[:tc.numCalls]
			response := &calls[len(calls)-1]
			response.data = strings.Replace(response.data, tc.from, tc.to, 1)
			if got, err := fixtureJWXTClient(t, calls).fetch(t.Context(), "2027-03", false); err == nil || got != nil {
				t.Fatal("inconsistent data accepted")
			}
		})
	}
	if got, err := fixtureJWXTClient(t, nil).fetch(t.Context(), "2027-02", false); err == nil || got != nil {
		t.Fatal("invalid semester accepted")
	}
}

func TestJWXTClientRejectsOverlappingPages(t *testing.T) {
	for _, tc := range []struct{ name, from, to string }{
		{"duplicate lesson ID", "121", "101"},
		{"duplicate class code", "0101-21", "0101-01"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := fixtureJWXTCalls(21)
			// Change the second page and its matching counts response together.
			for i := 5; i < len(calls); i++ {
				calls[i].path = strings.ReplaceAll(calls[i].path, tc.from, tc.to)
				calls[i].data = strings.ReplaceAll(calls[i].data, tc.from, tc.to)
			}
			if got, err := fixtureJWXTClient(t, calls).fetch(t.Context(), "2027-03", false); err == nil || got != nil {
				t.Fatal("accepted duplicate teaching section")
			}
		})
	}
}

func TestJWXTClientNeverFollowsAuthorizedRedirect(t *testing.T) {
	c := newJWXTClient("", "")
	c.auth = "fixture"
	requests := 0
	c.cas.client.Transport = roundTripperFunc(func(r *http.Request) (*http.Response, error) {
		requests++
		if requests != 1 || r.Header.Get("Authorization") != "fixture" {
			t.Fatal("unexpected redirected request")
		}
		// Even a same-origin redirect would forward Authorization by default.
		return &http.Response{StatusCode: http.StatusFound, Header: http.Header{"Location": {"/student/home?test=private-marker"}},
			Body: io.NopCloser(strings.NewReader(""))}, nil
	})
	got, err := c.fetch(t.Context(), "2027-03", false)
	if err == nil || got != nil || requests != 1 || strings.Contains(err.Error(), "private-marker") {
		t.Fatal("redirect must fail without following or echoing the target")
	}
}

func TestJWXTClientPrefersOfficialTurnAndSkipsOtherTests(t *testing.T) {
	calls := fixtureJWXTCalls(1)
	calls[1].data = `[{"id":9,"name":"2026-2027学年第2学期 内测","allowEnter":true},` + calls[1].data[1:]
	got, err := fixtureJWXTClient(t, calls).fetchBatch(t.Context(), "2027-03", false, 9)
	if err != nil || got.Test || got.PreviewOnly || got.Enrollment.batchID != 17 {
		t.Fatalf("explicit test authorization displaced an official batch: %v", err)
	}

	for _, at := range []int{1, 2} {
		calls := fixtureJWXTCalls(1)[:at+1]
		calls[at].data = strings.Replace(calls[at].data, "选课批次", "模拟选课", 1)
		if data, err := fixtureJWXTClient(t, calls).fetchBatch(t.Context(), "2027-03", false, 9); err == nil || data != nil {
			t.Fatal("other test batch granted access")
		}
	}
}
