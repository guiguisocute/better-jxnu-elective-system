// jxnu-publish 由 systemd timer 单次调用，只转发本机已聚合的教学班人数。
package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	localURL       = "http://127.0.0.1:18787/api/enrollments"
	publishURL     = "https://xk.betterjxnu.cn/api/enrollments"
	pagesURL       = "https://better-jxnu-elective-system.pages.dev/api/enrollments"
	signingKey     = "/etc/jxnu-enrollment/signing.pem"
	stateFile      = "/var/lib/jxnu-publish/last-success"
	maxBytes       = 1_800_000
	maxSafeInteger = 1<<53 - 1
)

func main() {
	if err := publish(http.DefaultTransport, stateFile); err != nil {
		log.Fatal(err)
	}
}

func publish(transport http.RoundTripper, statePath string) error {
	target := os.Getenv("ENROLLMENT_PUBLISH_URL")
	if target == "" {
		target = publishURL
	}
	if target != publishURL && target != pagesURL {
		return errors.New("invalid enrollment publish URL")
	}
	client := &http.Client{
		Transport:     transport,
		Timeout:       30 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	res, err := client.Get(localURL)
	if err != nil {
		return errors.New("local enrollment request failed")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("local enrollment HTTP %d", res.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, maxBytes))
	if err != nil || len(body) >= maxBytes {
		return errors.New("incomplete or oversized enrollment response")
	}
	fetchedAt, err := validateSnapshot(body, time.Now())
	if err != nil {
		return err
	}
	last, err := os.ReadFile(statePath)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return errors.New("cannot read publish state")
	}
	if strings.TrimSpace(string(last)) == fetchedAt {
		return nil
	}

	// 签名和发送使用同一份原始 JSON，不能在中间重新序列化。
	signature, err := sign(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return errors.New("cannot create enrollment request")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Enrollment-Signature", signature)
	posted, err := client.Do(req)
	if err != nil {
		return errors.New("enrollment publish request failed")
	}
	defer posted.Body.Close()
	if posted.StatusCode < 200 || posted.StatusCode >= 300 {
		return fmt.Errorf("enrollment publish HTTP %d", posted.StatusCode)
	}
	if err := saveSuccess(statePath, fetchedAt); err != nil {
		return errors.New("cannot save publish state")
	}
	return nil
}

// 与 Pages 入口保持一致，拦截可能混入标签的学号、工号和控制字符。
var invalidLabel = regexp.MustCompile(`\p{Cc}|\d{12}`)
var numericTeacher = regexp.MustCompile(`^\d+$`)

// 本机接口即使返回 200 也可能只有服务状态。只放行完整的公开字段，
// 避免将额外的调试信息或采集端内部字段原样签名转发。
func validateSnapshot(body []byte, now time.Time) (string, error) {
	var data struct {
		OK                                                 bool
		Source, Semester, FetchedAt, NextRefreshAt         string
		LastAttemptAt, Error                               json.RawMessage
		Test, Refreshing                                   *bool
		Version, RefreshIntervalMs, SourceRows, ClassCount int
		ConflictCount                                      *int
		Items                                              [][]any
		Limits                                             []*int64
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	decoder.DisallowUnknownFields()
	if !utf8.Valid(body) || decoder.Decode(&data) != nil || decoder.Decode(new(any)) != io.EOF ||
		!data.OK || string(data.Error) != "null" || data.Source != "jwxt" || data.Semester != "2027-03" ||
		data.Refreshing == nil || data.SourceRows > maxSafeInteger ||
		data.Test == nil || data.Version != 1 || data.RefreshIntervalMs < 300_000 || data.RefreshIntervalMs > 3_600_000 ||
		data.ClassCount <= 0 || data.SourceRows < data.ClassCount ||
		data.ConflictCount == nil || *data.ConflictCount != 0 ||
		len(data.Items) != data.ClassCount || len(data.Limits) != data.ClassCount {
		return "", errors.New("invalid enrollment snapshot")
	}
	const utc = "2006-01-02T15:04:05Z"
	stamp, err := time.Parse(utc, data.FetchedAt)
	if err != nil || len(data.FetchedAt) != len(utc) || now.Sub(stamp) >= 30*time.Minute || stamp.Sub(now) > time.Minute {
		return "", errors.New("invalid or expired enrollment timestamp")
	}
	if _, err := time.Parse(utc, data.NextRefreshAt); err != nil || len(data.NextRefreshAt) != len(utc) {
		return "", errors.New("invalid next refresh time")
	}
	if string(data.LastAttemptAt) != "null" {
		if _, err := time.Parse(`"`+utc+`"`, string(data.LastAttemptAt)); err != nil || len(data.LastAttemptAt) != len(utc)+2 {
			return "", errors.New("invalid last attempt time")
		}
	}
	classes := make(map[string]bool, data.ClassCount)
	for i, row := range data.Items {
		if len(row) != 4 {
			return "", errors.New("invalid enrollment row")
		}
		name, _ := row[0].(string)
		class, _ := row[1].(string)
		teacher, teacherOK := row[2].(string)
		number, _ := row[3].(json.Number)
		count, err := number.Int64()
		limit := data.Limits[i]
		if strings.TrimSpace(name) == "" || strings.TrimSpace(class) == "" || classes[class] || !teacherOK ||
			invalidLabel.MatchString(name) || invalidLabel.MatchString(class) || invalidLabel.MatchString(teacher) || numericTeacher.MatchString(teacher) ||
			err != nil || count < 0 || count > maxSafeInteger ||
			(limit != nil && (*limit <= 0 || *limit > maxSafeInteger || *limit < count)) {
			return "", errors.New("invalid enrollment row or limit")
		}
		classes[class] = true
	}
	return data.FetchedAt, nil
}

func sign(body []byte) (string, error) {
	path := os.Getenv("ENROLLMENT_SIGNING_KEY")
	if path == "" {
		path = signingKey
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", errors.New("cannot read enrollment signing key")
	}
	block, _ := pem.Decode(raw)
	if block == nil || block.Type != "EC PRIVATE KEY" {
		return "", errors.New("expected EC private key PEM")
	}
	key, err := x509.ParseECPrivateKey(block.Bytes)
	if err != nil || key.Curve != elliptic.P256() {
		return "", errors.New("expected P-256 signing key")
	}
	hash := sha256.Sum256(body)
	r, s, err := ecdsa.Sign(rand.Reader, key, hash[:])
	if err != nil {
		return "", errors.New("cannot sign enrollment snapshot")
	}
	var sig [64]byte
	r.FillBytes(sig[:32])
	s.FillBytes(sig[32:])
	return base64.StdEncoding.EncodeToString(sig[:]), nil
}

func saveSuccess(path, fetchedAt string) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	file, err := os.CreateTemp(dir, ".publish-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, err = file.WriteString(fetchedAt + "\n")
	if closeErr := file.Close(); closeErr != nil {
		return closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(file.Name(), path)
}
