import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { onRequestGet as comments } from "../functions/api/reviews/comments.ts";

const schema = readFileSync(new URL("../d1_reviews_schema.sql", import.meta.url), "utf8");
const migration = readFileSync(new URL("../d1_reviews_audit_migrate.sql", import.meta.url), "utf8");
const oldIndexes = `
  DROP INDEX idx_reviews_feed;
  DROP INDEX idx_reviews_course_feed;
  DROP INDEX idx_reviews_teacher_feed;
  CREATE INDEX idx_reviews_course ON reviews(course_id);
  CREATE INDEX idx_reviews_teacher ON reviews(teacher_id);
  CREATE INDEX idx_reviews_status ON reviews(status);
  CREATE INDEX idx_reviews_updated ON reviews(updated_at DESC);
`;

// Exercise the SQL and bind order actually sent to D1, including both vote subqueries.
async function feed(db: DatabaseSync, query = "") {
  const request = new Request("https://example.test/api/reviews/comments?limit=100" + query);
  let sql = "";
  let args: (string | number)[] = [];
  const DB = {
    prepare(statement: string) {
      sql = statement;
      return { bind(...values: typeof args) {
        args = values;
        return { all: () => ({ results: db.prepare(sql).all(...args) }) };
      } };
    },
  };
  const response = await comments({ request, env: { DB } } as never);
  const rows = await response.json() as { id: number; helpful: number }[];
  const plan = db.prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(r => r.detail).join("\n");
  return { rows, plan, sql, args };
}

test("新库与升级后的评价广场、课程及教师列表支持有序分页", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(schema);
  db.exec(`
    INSERT INTO reviews(course_id, teacher_id, voter_id, status, updated_at) VALUES
      ('C', 'X', 'a', 'approved', '2026-01-03'),
      ('D', 'T', 'b', 'approved', '2026-01-01'),
      ('C', 'T', 'c', 'approved', '2026-01-03'),
      ('C', 'T', 'd', 'pending',  '2026-01-04'),
      ('C', 'T', 'e', 'rejected', '2026-01-05');
    INSERT INTO review_votes(review_id, voter_id) VALUES (3, 'a'), (3, 'b');
  `);
  for (const upgrade of [false, true]) {
    if (upgrade) {
      db.exec(oldIndexes);
      db.exec(migration);
      db.exec(migration);
      const old = db.prepare("SELECT name FROM sqlite_schema WHERE name IN ('idx_reviews_status', 'idx_reviews_teacher', 'idx_reviews_course')").all();
      assert.deepEqual(old, []);
    }
    for (const [query, ids, index] of [
      ["", [3, 1, 2], "idx_reviews_feed"],
      ["&courseId=C", [3, 1], "idx_reviews_course_feed"],
      ["&teacherId=T", [3, 2], "idx_reviews_teacher_feed"],
    ] as const) {
      const { rows, plan } = await feed(db, query);
      assert.deepEqual(rows.map(r => r.id), ids);
      assert.equal(rows[0].helpful, 2);
      assert.ok(plan.includes(index), plan);
      assert.doesNotMatch(plan, /TEMP B-TREE/);
    }
    assert.deepEqual((await feed(db, "&offset=1")).rows.map(r => r.id), [1, 2]);
    const both = await feed(db, "&courseId=C&teacherId=T");
    assert.deepEqual(both.rows.map(r => r.id), [3]);
    assert.match(both.plan, /course_id=\?|teacher_id=\?/);
  }
});

// PowerShell: $env:BENCH_REVIEW_FEED=1; node --test tools/reviewFeed.test.ts
test("5 万条模拟评价，广场最新 100 条的本地 SQLite 查询", { skip: !process.env.BENCH_REVIEW_FEED }, async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(schema);
  db.exec(oldIndexes);
  db.exec(`
    WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<50000)
    INSERT INTO reviews(course_id, teacher_id, voter_id, overall, overall_c, status, updated_at)
      SELECT 'C'||(i%1300), 'T'||(i%2500), 'V'||i, 5, '测试评价',
             CASE WHEN i%7=0 THEN 'pending' ELSE 'approved' END,
             datetime('2026-01-01', '+'||i||' seconds') FROM seq;
    INSERT INTO review_votes(review_id, voter_id) SELECT id, 'V1' FROM reviews WHERE id%5=0;
    ANALYZE;
  `);
  const before = await feed(db);
  const median = () => {
    const statement = db.prepare(before.sql);
    statement.all(...before.args);
    const samples = Array.from({ length: 11 }, () => {
      const start = performance.now();
      statement.all(...before.args);
      return performance.now() - start;
    });
    return samples.sort((a, b) => a - b)[5];
  };
  const oldMs = median();
  db.exec(migration);
  db.exec("ANALYZE");
  const after = await feed(db);
  assert.equal(after.rows.length, 100);
  assert.deepEqual(after.rows, before.rows);
  assert.doesNotMatch(after.plan, /TEMP B-TREE/);
  const newMs = median();
  t.diagnostic(`11 次查询中位数 ${oldMs.toFixed(3)} ms → ${newMs.toFixed(3)} ms, ${(oldMs / newMs).toFixed(1)}×`);
});
