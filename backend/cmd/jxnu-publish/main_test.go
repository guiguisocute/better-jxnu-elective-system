package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 全程使用内存传输，测试不会访问本机服务或对外发请求。
type transportFunc func(*http.Request) *http.Response

func (fn transportFunc) RoundTrip(req *http.Request) (*http.Response, error) { return fn(req), nil }

func response(code int, body string) *http.Response {
	return &http.Response{StatusCode: code, Header: http.Header{"Location": {"https://invalid.example/"}}, Body: io.NopCloser(strings.NewReader(body))}
}

func snapshot(stamp time.Time) string {
	return fmt.Sprintf(`{
  "ok":true,"source":"jwxt","test":true,"semester":"2027-03","version":1,
  "refreshing":false,"lastAttemptAt":null,"nextRefreshAt":"%s","refreshIntervalMs":900000,"error":null,
  "classCount":2,"conflictCount":0,"sourceRows":3,"fetchedAt":"%s",
  "items":[["选修课","A班","",0],["选修课","B班","甲",9]],"limits":[10,null]
}
`, stamp.Add(15*time.Minute).UTC().Format(time.RFC3339), stamp.UTC().Format(time.RFC3339))
}

func testKey(t *testing.T, curve elliptic.Curve) *ecdsa.PublicKey {
	t.Helper()
	key, err := ecdsa.GenerateKey(curve, rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "signing.pem")
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: der}), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ENROLLMENT_SIGNING_KEY", path)
	return &key.PublicKey
}

func TestSignedPublication(t *testing.T) {
	for _, target := range []string{publishURL, pagesURL} {
		t.Run(target, func(t *testing.T) {
			t.Setenv("ENROLLMENT_PUBLISH_URL", "")
			if target == pagesURL {
				t.Setenv("ENROLLMENT_PUBLISH_URL", target)
			}
			key := testKey(t, elliptic.P256())
			stamp := time.Now().UTC().Truncate(time.Second)
			body := snapshot(stamp)
			state := filepath.Join(t.TempDir(), "state", "last-success")
			attempts := 0
			transport := transportFunc(func(req *http.Request) *http.Response {
				if req.Method == http.MethodGet && req.URL.String() == localURL {
					return response(200, body)
				}
				if req.Method != http.MethodPost || req.URL.String() != target || req.Header.Get("Content-Type") != "application/json" {
					t.Fatal("unexpected destination, method or content type")
				}
				got, err := io.ReadAll(req.Body)
				req.Body.Close()
				if err != nil || string(got) != body {
					t.Fatal("body bytes changed")
				}
				sig, err := base64.StdEncoding.DecodeString(req.Header.Get("X-Enrollment-Signature"))
				hash := sha256.Sum256(got)
				if err != nil || len(sig) != 64 || !ecdsa.Verify(key, hash[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
					t.Fatal("invalid P-256 signature")
				}
				attempts++
				if attempts == 1 {
					return response(503, "not-for-logs")
				}
				return response(204, "")
			})
			if err := publish(transport, state); err == nil || strings.Contains(err.Error(), "not-for-logs") {
				t.Fatal("failed upload must report only safe error details")
			}
			if _, err := os.Stat(state); !os.IsNotExist(err) {
				t.Fatal("failed upload wrote state")
			}
			for range 2 {
				if err := publish(transport, state); err != nil {
					t.Fatal(err)
				}
			}
			if attempts != 2 {
				t.Fatal("failed retry or duplicate post")
			}
			if text, err := os.ReadFile(state); err != nil || strings.TrimSpace(string(text)) != stamp.Format(time.RFC3339) {
				t.Fatal("incorrect success timestamp")
			}
			body = snapshot(stamp.Add(1 * time.Second))
			if err := publish(transport, state); err != nil || attempts != 3 {
				t.Fatal("new snapshot not published")
			}
		})
	}
}

func TestRejectUnsafeRequests(t *testing.T) {
	testKey(t, elliptic.P256())
	state := filepath.Join(t.TempDir(), "last-success")
	body := snapshot(time.Now())
	for _, tc := range []struct {
		name, url, body                       string
		localStatus, publishStatus, wantCalls int
	}{
		{"wrong host", "https://example.com/api/enrollments", body, 200, 200, 0},
		{"extra query", publishURL + "?x=1", body, 200, 200, 0},
		{"loopback redirect", "", body, 302, 200, 1},
		{"remote redirect", "", body, 200, 307, 2},
		{"not ready", "", body, 503, 200, 1},
		{"too large", "", body + strings.Repeat(" ", maxBytes-len(body)), 200, 200, 1},
		{"stale", "", snapshot(time.Now().Add(-time.Hour)), 200, 200, 1},
		{"truncated", "", body[:len(body)-2], 200, 200, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("ENROLLMENT_PUBLISH_URL", tc.url)
			calls := 0
			err := publish(transportFunc(func(req *http.Request) *http.Response {
				calls++
				if calls == 1 {
					return response(tc.localStatus, tc.body)
				}
				return response(tc.publishStatus, "")
			}), state)
			if err == nil || calls != tc.wantCalls {
				t.Fatalf("expected rejection after %d requests, got %d", tc.wantCalls, calls)
			}
			if _, err := os.Stat(state); !os.IsNotExist(err) {
				t.Fatal("rejection wrote state")
			}
		})
	}
}

func TestSnapshotChecks(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	for _, tc := range []struct {
		offset time.Duration
		ok     bool
	}{
		{-30 * time.Minute, false}, {-30*time.Minute + time.Second, true}, {time.Minute, true}, {61 * time.Second, false},
	} {
		if _, err := validateSnapshot([]byte(snapshot(now.Add(tc.offset))), now); (err == nil) != tc.ok {
			t.Errorf("unexpected result for %v", tc.offset)
		}
	}
	good := snapshot(now)
	ready := strings.Replace(good, `"lastAttemptAt":null`, `"lastAttemptAt":"`+now.Format(time.RFC3339)+`"`, 1)
	if _, err := validateSnapshot([]byte(ready), now); err != nil {
		t.Fatal(err)
	}
	for _, tc := range [][2]string{
		{`"ok":true`, `"ok":false`}, {`"jwxt"`, `"kkap"`}, {`"2027-03"`, `"2026-09"`},
		{`"classCount":2`, `"classCount":1`}, {`"sourceRows":3`, `"sourceRows":1`},
		{`"conflictCount":0`, `"conflictCount":1`}, {`"conflictCount":0,`, ""},
		{`"B班"`, `"A班"`}, {`"甲",9`, `"甲",null`}, {`"甲",9`, `"甲",-1`}, {`"甲",9`, `"甲",1.5`},
		{`[10,null]`, `[10]`}, {`[10,null]`, `[10,8]`}, {`[10,null]`, `[0,null]`},
		{`"error":null`, `"error":"not-for-logs"`}, {`"error":null`, `"debug":"not-for-logs"`},
		{`"甲"`, `"123"`}, {`"B班"`, `"B班123456789012"`}, {`"甲"`, `"甲\n"`},
		{`"lastAttemptAt":null,`, ""}, {`"refreshing":false,`, ""}, {`,"error":null`, ""},
		{"}", "} {}"},
	} {
		invalid := strings.Replace(good, tc[0], tc[1], 1)
		if _, err := validateSnapshot([]byte(invalid), now); err == nil || strings.Contains(err.Error(), "not-for-logs") {
			t.Errorf("wrong handling of %s", tc[0])
		}
	}
}

func TestRejectOtherCurve(t *testing.T) {
	testKey(t, elliptic.P384())
	if _, err := sign([]byte("test")); err == nil {
		t.Fatal("accepted wrong curve")
	}
}
