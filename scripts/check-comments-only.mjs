/**
 * 「只碰注释」的尺子：验某一段提交范围里，每一条增删行都是注释行或空行。
 *
 * 判据（逐行）：`git diff -U0 <range>` 里以 `+` / `-` 开头的行，去掉首字符后必须以 `/*`、`*` 或 `//`
 * 开头，或者是空行（`trim()` 为空）。`${}` 模板串、错误消息、日志里的中文不是注释，判红。
 *
 * 为什么按提交范围扫、不扫工作树：工作树里可能有别的会话正在改的文件，扫全目录会把它们的改动
 * 一起报成「不是注释」。范围只框住要验的那几笔。
 *
 * 用法：
 *   node scripts/check-comments-only.mjs <range> -- <path...>
 *
 *   range 例：`HEAD`（工作树 vs HEAD）、`d9938c22..HEAD`、`abc123^..abc123`（单笔）
 *   path  例：`packages/sdk/src/session/Sessions.ts`（一个或多个，相对仓根）
 *
 * 例：
 *   node scripts/check-comments-only.mjs b9e1cd58^..b9e1cd58 -- packages/sdk/src/session/Sessions.ts
 *   node scripts/check-comments-only.mjs d9938c22..HEAD -- packages/sdk/src/session/Sessions.ts packages/sdk/src/app/App.ts
 *
 * 全绿退出码 0；有非注释改动则逐行列出并退出码 1；参数不对退出码 2。
 */
import { execFileSync } from "node:child_process";

const [range, ...rest] = process.argv.slice(2);
const paths = rest[0] === "--" ? rest.slice(1) : rest;
if (range === undefined || paths.length === 0) {
  console.error("用法：node scripts/check-comments-only.mjs <range> -- <path...>");
  process.exit(2);
}

const COMMENT = /^\s*(\/\*|\*|\/\/)/;
const repo = process.cwd();

const diff = execFileSync("git", ["diff", "-U0", range, "--", ...paths], {
  cwd: repo,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});

const bad = [];
let added = 0;
let removed = 0;
let cur = "";
for (const line of diff.split("\n")) {
  if (line.startsWith("+++ b/")) {
    cur = line.slice(6);
    continue;
  }
  if (
    line.startsWith("--- ") ||
    line.startsWith("@@") ||
    line.startsWith("diff ") ||
    line.startsWith("index ")
  ) {
    continue;
  }
  if (line.startsWith("+")) {
    added++;
    const body = line.slice(1);
    if (!COMMENT.test(body) && body.trim() !== "") bad.push({ file: cur, sign: "+", body });
  } else if (line.startsWith("-")) {
    removed++;
    const body = line.slice(1);
    if (!COMMENT.test(body) && body.trim() !== "") bad.push({ file: cur, sign: "-", body });
  }
}

console.log(`范围 ${range}：+${added} / -${removed} 行`);
if (bad.length === 0) {
  console.log("OK：全部增删行都是注释行或空行");
} else {
  console.log(`!! ${bad.length} 行不是注释：`);
  for (const one of bad) console.log(`  ${one.sign} ${one.file}: ${JSON.stringify(one.body)}`);
  process.exitCode = 1;
}
