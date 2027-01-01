// 测试（vitest）直接跑 TypeScript 源码，旁边没有编译好的 worker.js：起一个很小
// 的引导脚本，用 Node 自带的类型剥离 + 解析钩子把 worker.ts 的 .js 导入指到 .ts。
export const SOURCE_WORKER_BOOTSTRAP = `
const { registerHooks, stripTypeScriptTypes } = require("node:module");
const { readFileSync, existsSync } = require("node:fs");
const { fileURLToPath } = require("node:url");
const { workerData } = require("node:worker_threads");
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (cause) {
      if (specifier.endsWith(".js") && context.parentURL && context.parentURL.startsWith("file:")) {
        try {
          const url = new URL(specifier.slice(0, -3) + ".ts", context.parentURL);
          if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
        } catch {}
      }
      throw cause;
    }
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) {
      const source = readFileSync(fileURLToPath(url), "utf8");
      return { format: "module", source: stripTypeScriptTypes(source), shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
import(workerData.entry).catch((error) => {
  process.nextTick(() => {
    throw error;
  });
});
`;
