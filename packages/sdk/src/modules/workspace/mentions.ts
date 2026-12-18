/**
 * `@` 提及要的那份文件清单：一个项目的 `cwd` 下，有哪些文件能被引用。
 *
 * 这一条的本体是旧版 `reference/agents/packages/host/src/modules/workspace/mentions.ts`（175 行）：
 * 扫哪个目录、哪些目录不进去、哪些文件不列、深度与条数上限、路径写法、排序、以及 `state` 那两档的
 * 语义，全部照它，一个数都不另定 —— 客户端那一侧是按那份答案写的（`reference/cli/src/session.ts:402-418`
 * 的 `listWorkspaceFiles`，`reference/cli/src/tui/screens/chat.tsx:421-443` 的轮询与
 * `reference/cli/src/tui/mention.ts:112-124` 的排序）。
 *
 * 为什么这件事在宿主：客户端在远端，那台机器上的盘它看不见，只有宿主摸得到 —— 「有哪些文件可以提」
 * 这个问题只能问宿主。旧版 `workspace.ts:44-55` 的注释说的是同一句话。
 */
import { readdir, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";

import type { App } from "../../app/App.js";
import type { Clock } from "../../app/ports.js";
import { HostError } from "../../link/hostError.js";

/**
 * 一次最多回这么多条。回的是字典序的前 500 条（整棵树走完再排序、再截断），多出来的那截安静地
 * 丢掉 —— 这是给 `@` 弹出来的候选清单用的，截断不是失败（旧版 `mentions.ts:8-12`）。
 */
const LIMIT = 500;

/** 路径最多这么多段（`src/deep/c.ts` 是 3 段）。旧版 `mentions.ts:14-15` */
const MAX_DEPTH = 6;

/**
 * 走一棵树最多花这么久。到点就停，把已经走到的那些交出去 —— 「超时即放弃」要的是别把宿主按在
 * 一次全盘遍历上，而不是一个字都不给（旧版 `mentions.ts:17-21`）。
 */
const SCAN_TIMEOUT_MS = 5_000;

/**
 * 同一棵树这么长时间内只走一遍：`@` 菜单里每敲一个字母都来问一次，筛不筛是另一件事
 * （旧版 `mentions.ts:23-24`）。
 */
const CACHE_TTL_MS = 15_000;

/**
 * 这几类目录整棵子树都不进：依赖、版本库、构建产物、覆盖率报告。它们的名字是固定的，藏在里面的
 * 几千个文件对 `@` 提及没有用，只会把 500 条的名额占满（旧版 `mentions.ts:26-42`）。
 *
 * `.next` 与 `.git` 本来就会被下面「隐藏目录跳过」那一条拦掉，这里再列一次是为了让这份清单自己
 * 读得通 —— 它要回答的是「哪些不该进」，不是「哪些不是隐藏目录」。
 */
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".next",
  "target",
  "vendor",
]);

/**
 * 问一次文件清单的两种回答：还在走，或者走完了。
 *
 * 第一次问一定是「还在走」：一棵大仓库走完要几秒，而 `@` 菜单等不起 —— 客户端拿到这一格就挂
 * 「扫描中…」，过一会儿再问，问到 `ready` 为止（轮询在客户端那一侧，见 `chat.tsx:421-443`）。
 *
 * 这里会出什么错：把「还在走」也写成 `ready` + 空清单 —— 客户端从此分不出「这个项目一个文件
 * 都没有」与「再等半秒就有了」，前者它会记成一份空索引。
 */
export type MentionFiles =
  { readonly state: "scanning" } | { readonly state: "ready"; readonly files: readonly string[] };

/**
 * 走好的清单：`cwd` 一起记着，项目搬过目录（或换了项目）就不认这一份。
 *
 * 键是 `workspaceId` 而不是 `cwd`（旧版 `mentions.ts:53-59`）：同一份缓存要能被「这个项目的文件
 * 清单」这个问题直接命中，而 `cwd` 是判定这份缓存还算不算数的那一格。
 *
 * 为什么允许有这么一份缓存：`@` 菜单里每敲一个字母就问一次，而一棵树走一遍是几秒 —— 不缓存就把
 * 一次敲字变成一次全盘遍历。失效条件只有两个，两个都得成立才认：**同一个 `cwd`**、**没超过 15 秒**。
 * 配置与目录改了就落在「换了一份清单」这件事上：目录一变 `cwd` 就不一样，内容变了最多等 15 秒。
 *
 * 这里会出什么错：只按 `workspaceId` 认缓存而不比 `cwd` —— 项目换了目录（同一个 id、另一个路径）
 * 之后的十五秒里，客户端拿到的还是旧目录的文件；或者干脆没有 TTL，一个进程跑到第二天还在回早上
 * 那份清单。
 */
const cache = new Map<
  string,
  { readonly cwd: string; readonly at: number; readonly files: string[] }
>();

/** 正在走的那几棵（键同上）：只走一遍，不排队（旧版 `mentions.ts:58-59`） */
const inFlight = new Set<string>();

/**
 * 这一条要用根的哪几格：项目那一张表（`cwd` 从行上读，不另存一份），与时钟（缓存那一条
 * 「五分钟内不再扫」的判据与扫描的截止时刻都读它）。
 */
export type MentionDeps = Pick<App, "workspaces" | "clock">;

/**
 * 给客户端「`@` 提及」用的文件清单：项目 `cwd` 下的普通文件，相对 `cwd` 的路径，正斜杠，字典序，
 * 最多 {@link LIMIT} 条。
 *
 * `query` 给了就按子串筛（大小写不敏感，比对的是相对路径）：客户端那边每敲一个字母就再来问一次，
 * 筛在这儿省掉的是整份清单过 wire（旧版 `mentions.ts:73-74`）。
 *
 * 两种 `not_found` 分得开（旧版 `mentions.ts:76-77`）：项目行没有（`{ workspaceId }` 撑得住），与
 * 项目行还在、但那台机器上的目录已经不在了（多带一个 `cwd`，客户端能把那个路径原样说给用户）。
 *
 * 这里会出什么错：把「目录不在」也当成「还在扫」交出去 —— 客户端会一直轮询到二十次上限，最后给
 * 用户看一份空清单，而真正该说的是那个路径已经不在了。
 */
export async function listMentionFiles(
  deps: MentionDeps,
  workspaceId: string,
  query?: string,
): Promise<MentionFiles> {
  const row = deps.workspaces.row(workspaceId);
  if (row === undefined) {
    throw new HostError(
      "not-found",
      "workspace-missing",
      `找不到项目「${workspaceId}」：库上没有这一行`,
      { entity: "workspace", workspaceId },
    );
  }

  // `cwd` 从行上现取：这一格是「这个项目在哪个目录」，不是这份清单自己的属性
  const cwd = row.cwd;
  const hit = cache.get(workspaceId);
  if (hit !== undefined && hit.cwd === cwd && deps.clock.now() - hit.at < CACHE_TTL_MS) {
    return { state: "ready", files: filterOf(hit.files, query) };
  }

  // 目录不在就当场说：这是「项目还在、那台机器上的目录没了」，与「还在扫」是两件事
  const info = await stat(cwd).catch(() => null);
  if (info === null || !info.isDirectory()) {
    throw new HostError(
      "not-found",
      "workspace-cwd-missing",
      `项目「${workspaceId}」的目录「${cwd}」已经不在了`,
      { entity: "workspace", workspaceId, cwd },
    );
  }

  // 第一次问只回「扫着」，走完落进缓存，下一次问就是 `ready`
  if (!inFlight.has(workspaceId)) {
    inFlight.add(workspaceId);
    void listIn(cwd, deps.clock)
      .then((files) => cache.set(workspaceId, { cwd, at: deps.clock.now(), files }))
      .catch(() => undefined)
      .finally(() => inFlight.delete(workspaceId));
  }

  return { state: "scanning" };
}

/**
 * 走一遍 `cwd`，回相对路径。
 *
 * 为什么自己走、不问 git（`git ls-files`）：那条路在前置条件上就会失败 —— `git` 不在、`cwd` 不是
 * 一个仓库、`.git` 是个文件（worktree 与 submodule 就是）时，它给的是一条错误，而 `cwd` 是用户给出的
 * 任意一个目录，仓库只是它碰巧可能是的样子。更要紧的是口径：这里要的是「这棵树里有什么」，不是
 * 「git 管着什么」—— 没被跟踪的文件（刚建出来还没 `git add` 的那个）在 `git ls-files` 里不存在，
 * 而那恰恰是 `@` 最想提到的（旧版 `mentions.ts:120-133` 整段理由）。
 *
 * 只看路径，不读内容：这棵树里一个文件的正文都不打开，也不 `stat` 它多大 —— 「单个文件超过 2MB
 * 不去读」因此在这里不构成一条分支，这里没有读的那一步。
 *
 * 顺序：整棵树走完，再排序，最后截断。于是截断掉的是字典序的尾巴，而不是「先遇上的那 500 个」
 * —— 后者会随文件系统返回目录项的顺序变，同一棵树问两次能给出两份不一样的清单。
 *
 * 这里会出什么错：边走到 `found.length >= LIMIT` 边提前收手 —— 交回的清单随目录项顺序变，
 * 同一棵树两次调用能给出两份不一样的答案，而客户端拿它当「这就是全部候选」。
 */
async function listIn(cwd: string, clock: Clock): Promise<string[]> {
  const found: string[] = [];
  const deadline = clock.now() + SCAN_TIMEOUT_MS;

  const walk = async (directory: string, depth: number): Promise<void> => {
    // 到点就停：交出走到哪儿算哪儿，别把宿主按在一次全盘遍历上
    if (clock.now() > deadline) return;

    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (clock.now() > deadline) return;

      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        // 隐藏目录整棵跳过：`.git` 与 `.next` 之外还有 `.venv`、`.cache` 这些，逐个列名字列不完
        if (entry.name.startsWith(".")) continue;
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
        // 目录到了第 5 段就不再往里：它里面的文件是第 7 段，越过了 6 层的上限
        if (depth < MAX_DEPTH - 1) await walk(full, depth + 1);
        continue;
      }

      // 只收普通文件。符号链接两条 `is*()` 都为假，于是既不会跟进去，也不会被列出来 —— 跟进去的话
      // 一条指回上层目录的链接会让遍历停不下来
      if (!entry.isFile()) continue;
      found.push(relative(cwd, full).split(sep).join("/"));
    }
  };

  await walk(cwd, 0);
  return found.sort().slice(0, LIMIT);
}

/** 缓存那一份按 `query` 现筛：同一个 `@` 词里每敲一个字母都会走到这里，筛不重新扫盘 */
function filterOf(files: readonly string[], query: string | undefined): readonly string[] {
  const needle = query?.toLowerCase();
  if (needle === undefined) return files;
  return files.filter((path) => path.toLowerCase().includes(needle));
}
