import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'static-release-manifest',
      apply: 'build',
      writeBundle({ dir }) {
        if (!dir) throw new Error('静态发布需要构建目录')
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
