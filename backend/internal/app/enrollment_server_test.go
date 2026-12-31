package app

import (
	"context"
	"log/slog"
	"strings"
	"testing"
)

func TestEnrollmentCollectorIsLocalOnly(t *testing.T) {
	store := &ConfigStore{cfg: DefaultRuntimeConfig()}
	for _, addr := range []string{"0.0.0.0:18787", ":18787", "[::]:18787", "bad", "192.0.2.1:18787"} {
		err := ServeEnrollments(context.Background(), Environment{PublicAddr: addr}, store, slog.Default())
		if err == nil || !strings.Contains(err.Error(), "回环") {
			t.Fatal("拒绝非回环地址", addr, err)
		}
	}
	err := ServeEnrollments(context.Background(), Environment{PublicAddr: "127.0.0.1:18787"}, store, slog.Default())
	if err == nil || !strings.Contains(err.Error(), "教务账号") {
		t.Fatal("未配置凭据不发起登录", err)
	}
}
