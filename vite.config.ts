import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { packCatalog } from './src/lib/courseCatalog.ts'
import { capacityHistory } from './src/lib/preselection.ts'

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
        for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()) {
          const path = name.split(sep).join('/')
          // 不分发旧聚合表、Pages 配置和源码映射。
          if (!/^(?:assets|data|img)\//.test(path) &&
              !/^(?:index\.html|(?:app_config|data_manifest|plan_courses|major_requirements|student-record-demo)\.json)$/.test(path)) continue
          const file = join(dir, name)
          if (path.endsWith('.map') || !statSync(file).isFile()) continue
          const bytes = readFileSync(file)
          files[path] = { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
        }
        // Pages 会将 /index.html 重定向到根路径，直接携带构建时的 HTML 原文。
        const index = readFileSync(join(dir, 'index.html'), 'utf8')
        writeFileSync(join(dir, 'release.json'), JSON.stringify({ version: 1, files, index }))
      },
    },
  ],
  server: {
    host: true,
  },
})
