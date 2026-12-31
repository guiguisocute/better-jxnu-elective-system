package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/guiguisocute/better-jxnu-elective-system/backend/internal/app"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(logger)
	env := app.LoadEnvironment()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	// 只核对第一页和人数，不启动服务、落盘或修改运行配置。
	if len(os.Args) > 1 && os.Args[1] == "probe-jwxt" {
		if len(os.Args) != 3 {
			logger.Error("用法: jxnu-backend probe-jwxt YYYY-MM")
			os.Exit(2)
		}
		preview, err := app.ProbeJWXT(ctx, env, os.Args[2])
		if err != nil {
			logger.Error("新教务列表校验失败", "error", err)
			os.Exit(1)
		}
		if err := json.NewEncoder(os.Stdout).Encode(preview); err != nil {
			logger.Error("输出新教务预览失败", "error", err)
			os.Exit(1)
		}
		return
	}
	store, err := app.OpenConfigStore(env.ConfigPath)
	if err != nil {
		logger.Error("加载配置失败", "error", err)
		os.Exit(1)
	}
	if len(os.Args) == 2 && os.Args[1] == "serve-enrollments" {
		if err := app.ServeEnrollments(ctx, env, store, logger); err != nil {
			logger.Error("余量采集服务退出", "error", err)
			os.Exit(1)
		}
		return
	}
	syncRunner := app.NewSyncRunner(env, store, logger)
	if len(os.Args) > 1 && os.Args[1] == "inspect-course" {
		if len(os.Args) != 5 {
			logger.Error("用法: jxnu-backend inspect-course <班级号> <课程号> <学期时间>")
			os.Exit(2)
		}
		inspection, inspectErr := app.NewJWCClient(env.XKUsername, env.XKPassword).InspectCourseSetting(ctx, os.Args[2], os.Args[3], os.Args[4])
		if inspectErr != nil {
			logger.Error("检查课程设置页失败", "error", inspectErr)
			os.Exit(1)
		}
		encoder := json.NewEncoder(os.Stdout)
		encoder.SetIndent("", "  ")
		if err := encoder.Encode(inspection); err != nil {
			logger.Error("输出检查结果失败", "error", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "course-details" {
		result, detailErr := syncRunner.RefreshCourseDetailsOnly(ctx)
		if detailErr != nil {
			logger.Error("核查课程详情失败", "error", detailErr)
			os.Exit(1)
		}
		encoder := json.NewEncoder(os.Stdout)
		encoder.SetIndent("", "  ")
		if err := encoder.Encode(result); err != nil {
			logger.Error("输出课程详情结果失败", "error", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "probe-newstudents" {
		pageURL := ""
		rest := os.Args[2:]
		if len(rest) > 0 && strings.HasPrefix(rest[0], "https://") {
			pageURL, rest = rest[0], rest[1:]
		}
		var steps []map[string]string
		for _, raw := range rest {
			step := map[string]string{}
			for _, pair := range strings.Split(raw, "&") {
				key, value, _ := strings.Cut(pair, "=")
				step[key] = value
			}
			steps = append(steps, step)
		}
		probe, probeErr := app.NewJWCClient(env.XKUsername, env.XKPassword).ProbeStudentSearch(ctx, pageURL, steps...)
		if probeErr != nil {
			logger.Error("探测新生查询页失败", "error", probeErr)
			os.Exit(1)
		}
		encoder := json.NewEncoder(os.Stdout)
		encoder.SetIndent("", "  ")
		if err := encoder.Encode(probe); err != nil {
			logger.Error("输出探测结果失败", "error", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "probe-kkap" {
		semester := store.Get().SelectionSemester
		if len(os.Args) > 2 {
			semester = os.Args[2]
		}
		result, probeErr := syncRunner.ProbeKKAP(ctx, semester)
		if probeErr != nil {
			logger.Error("探测 KKAP 目标学期失败", "error", probeErr)
			os.Exit(1)
		}
		encoder := json.NewEncoder(os.Stdout)
		encoder.SetIndent("", "  ")
		if err := encoder.Encode(result); err != nil {
			logger.Error("输出 KKAP 探测结果失败", "error", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "sync" {
		scheduled := len(os.Args) > 2 && os.Args[2] == "--scheduled"
		if err := syncRunner.Run(ctx, scheduled); err != nil {
			if errors.Is(err, context.Canceled) {
				return
			}
			logger.Error("同步失败", "error", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "build" {
		if err := syncRunner.BuildOnly(ctx); err != nil {
			if errors.Is(err, context.Canceled) {
				return
			}
			logger.Error("离线构建失败", "error", err)
			os.Exit(1)
		}
		return
	}
	enrollment := app.NewEnrollmentService(env, store, logger)
	live := app.NewLiveStudentService(env, store, logger)
	go enrollment.Run(ctx)
	// 保住教务会话（省掉每次查询前的重新登录）并定期落盘按学期缓存。
	go live.RunKeepAlive(ctx)
	servers := app.NewServers(env, store, enrollment, live, syncRunner, logger)
	if err := servers.Run(ctx); err != nil {
		logger.Error("服务退出", "error", err)
		os.Exit(1)
	}
}
