import { execFileSync } from "node:child_process";
import { relative } from "node:path";
import { createServer } from "vite";

// 两个独立的 Vite 环境读取本地代码或指定版本的待测模块。其他依赖和基准输入保持一致。
export async function load(revision, modules, extraModules = []) {
  const server = await createServer({
    configFile: false, envDir: false, server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    plugins: revision ? [{
      name: "benchmark-baseline", enforce: "pre",
      load(id) {
        const path = relative(process.cwd(), id).replaceAll("\\", "/");
        if (modules.includes(path)) return execFileSync("git", ["show", revision + ":" + path], { encoding: "utf8" });
      },
    }] : [],
  });
  try {
    const api = {};
    for (const path of [...modules, ...extraModules]) {
      Object.assign(api, await server.ssrLoadModule("/" + path));
    }
    return api;
  } finally {
    await server.close();
  }
}
