package app

import (
	"context"
	"crypto/sha256"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestBuildRollbackRemovesOnlyNewUnmodifiedVersionedJSON(t *testing.T) {
	repo := t.TempDir()
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", filepath.Join(repo, "no-global-config"))
	t.Setenv("GIT_DIR", filepath.Join(repo, ".git"))
	t.Setenv("GIT_WORK_TREE", repo)
	t.Setenv("GIT_INDEX_FILE", filepath.Join(repo, ".git", "index"))
	s := &SyncRunner{env: Environment{RepoDir: repo}, logger: slog.Default()}
	git := func(args ...string) string {
		t.Helper()
		out, err := s.command(context.Background(), 10*time.Second, "git", args...)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	write := func(path, contents string) {
		t.Helper()
		if err := atomicWrite(filepath.Join(repo, path), []byte(contents), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	generated := func(prefix, contents string) string {
		sum := sha256.Sum256([]byte(contents))
		return fmt.Sprintf("public/data/%s.%x.json", prefix, sum[:6])
	}
	profile := DefaultRuntimeConfig().ActiveAcquisitionProfile()
	git("init", "--quiet")
	old := generated("courses", "[]")
	write(old, "[]")
	write("data/master/courses.json", "[]")
	write("data/semesters/"+profile.Semester+"/meta.json", "{}")
	git("add", "--", "public", "data")
	git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture")

	rollback := s.prepareBuildRollback(true, profile.Semester, profile)
	if err := os.Remove(filepath.Join(repo, old)); err != nil {
		t.Fatal(err)
	}
	for _, prefix := range []string{"courses", "course_details", "formal_sections.2027-03", "preselection_courses.2027-03"} {
		write(generated(prefix, "[1]"), "[1]")
	}
	rollback()
	if dirty := git("status", "--porcelain"); dirty != "" {
		t.Fatalf("leftover build outputs would prevent retry: %s", dirty)
	}

	existing := generated("courses", "[2]")
	write(existing, "[2]")
	rollback = s.prepareBuildRollback(true, profile.Semester, profile)
	keep := map[string]string{
		generated("course_details", "[3]"): "[4]",
		generated("notes", "[3]"):          "[3]",
		"public/data/user.json":            "{}",
	}
	for path, contents := range keep {
		write(path, contents)
	}
	rollback()
	keep[existing] = "[2]"
	for path, contents := range keep {
		if got, err := os.ReadFile(filepath.Join(repo, path)); err != nil || string(got) != contents {
			t.Fatalf("rollback changed %s: %q, %v", path, got, err)
		}
	}
}
