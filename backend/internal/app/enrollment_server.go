package app

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"time"
)

// ServeEnrollments runs a standalone collector. The publisher only needs a
// local snapshot. No student schedule, admin, D1 or Git services run here.
func ServeEnrollments(ctx context.Context, env Environment, store *ConfigStore, logger *slog.Logger) error {
	host, _, err := net.SplitHostPort(env.PublicAddr)
	if err != nil || !net.ParseIP(host).IsLoopback() {
		return errors.New("独立采集服务仅允许监听回环地址")
	}
	if !store.Get().UseJWXT() || env.XKUsername == "" || env.XKPassword == "" {
		return errors.New("独立采集服务需要新版教务来源及教务账号配置")
	}
	listener, err := net.Listen("tcp", env.PublicAddr)
	if err != nil {
		return err
	}
	service := NewEnrollmentService(env, store, logger)
	servers := &Servers{env: env, config: store, enrollment: service, logger: logger}
	httpServer := configuredHTTPServer(env.PublicAddr, servers.publicHandler())
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go service.Run(ctx)
	done := make(chan error, 1)
	go func() { done <- httpServer.Serve(listener) }()
	select {
	case err := <-done:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		shutdown, stop := context.WithTimeout(context.Background(), 10*time.Second)
		defer stop()
		return httpServer.Shutdown(shutdown)
	}
}
