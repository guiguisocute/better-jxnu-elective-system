import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { gzipSync } from 'node:zlib'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { packCatalog } from './src/lib/courseCatalog.ts'
import { capacityHistory } from './src/lib/preselection.ts'
import { bucketOf, indexPlans, shardUrl } from './src/lib/dataShards.ts'

function writeShards(dir: string, kind: 'plan' | 'detail', records: Record<string, unknown>, count: number) {
  const buckets: Record<string, unknown>[] = Array.from({ length: count }, () => Object.create(null))
  for (const [key, value] of Object.entries(records)) buckets[bucketOf(key, count)][key] = value
  const bodies = buckets.map(bucket => JSON.stringify(bucket))
  // 清单只需版本与桶数。版本覆盖所有分片的实际内容，空桶也返回可缓存的 {}。
  const revision = createHash('sha256').update(bodies.join('\n')).digest('hex').slice(0, 12)
  bodies.forEach((body, n) => writeFileSync(join(dir, shardUrl(kind, revision, n)), body))
  return { count, revision }
}

function writeDataAsset(dir: string, name: string, data: unknown) {
  const body = JSON.stringify(data)
  const hash = createHash('sha256').update(body).digest('hex').slice(0, 12)
  const url = `/data/${name}.${hash}.json`
  writeFileSync(join(dir, url), body)
  return url
}

// 仅在 dist 增加首屏目录，避免每次教务同步都向 git 重复提交相同的派生内容。
// 保留旧 courses 路径，已打开的旧页面仍能读取同一份 manifest。
function writePackedCatalog(dir: string) {
  const path = join(dir, 'data_manifest.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  if (!/^\/data\/courses\.[0-9a-f]{12}\.json$/.test(manifest.courses)) {
    throw new Error('课程目录路径异常')
  }
  const courses = JSON.parse(readFileSync(join(dir, manifest.courses), 'utf8'))
  manifest.packedCourses = writeDataAsset(dir, 'catalog', packCatalog(courses))
  const sections = JSON.parse(readFileSync(join(dir, 'formal_sections.json'), 'utf8'))
  manifest.capacityHistory = writeDataAsset(dir, 'capacity_history', capacityHistory(sections))
  if (!/^\/data\/course_details\.[0-9a-f]{12}\.json$/.test(manifest.courseDetails)) {
    throw new Error('课程详情路径异常')
  }
  const details = JSON.parse(readFileSync(join(dir, manifest.courseDetails), 'utf8'))
  const plans = indexPlans(
    JSON.parse(readFileSync(join(dir, 'plan_courses.json'), 'utf8')),
    JSON.parse(readFileSync(join(dir, 'major_requirements.json'), 'utf8')),
  )
  // 以现有数据的单次读取量和部署文件上限（2048）定桶数。质数减少连续课程号聚集。
  manifest.detailShards = writeShards(dir, 'detail', details, 397)
  manifest.planShards = writeShards(dir, 'plan', plans, 769)
  writeFileSync(path, JSON.stringify(manifest))
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'static-release-manifest',
      apply: 'build',
      writeBundle({ dir }) {
        if (!dir) throw new Error('静态发布需要构建目录')
        writePackedCatalog(dir)
        const files: Record<string, { size: number, sha256: string }> = {}
        const shards: typeof files = {}
        const parts: Buffer[] = []
        for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()) {
          const path = name.split(sep).join('/')
          // 不分发旧聚合表、Pages 配置和源码映射。
          if (!/^(?:assets|data|img)\//.test(path) &&
              !/^(?:index\.html|(?:app_config|data_manifest|plan_courses|major_requirements|student-record-demo)\.json)$/.test(path)) continue
          const file = join(dir, name)
          if (path.endsWith('.map') || !statSync(file).isFile()) continue
          const bytes = readFileSync(file)
          const info = { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
          if (/^data\/(?:plan|detail)\.[a-f0-9]{12}\.\d+\.json$/.test(path)) {
            shards[path] = info
            parts.push(bytes)
          } else {
            files[path] = info
          }
        }
        // 轮询清单只放分片清单的摘要。VPS 按清单顺序拆包逐项校验。旧更新器由 nginx 回源 Pages。
        const shardIndex = JSON.stringify(shards)
        const shardIndexHash = createHash('sha256').update(shardIndex).digest('hex')
        writeFileSync(join(dir, 'shards.json'), shardIndex)
        writeFileSync(join(dir, 'shards.bin'), gzipSync(Buffer.concat(parts)))
        // Pages 会将 /index.html 重定向到根路径，直接携带构建时的 HTML 原文。
        const index = readFileSync(join(dir, 'index.html'), 'utf8')
        writeFileSync(join(dir, 'release.json'), JSON.stringify({ version: 1, files, shardIndexHash, index }))
      },
    },
  ],
  server: {
    host: true,
  },
})
