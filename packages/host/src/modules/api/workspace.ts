import { z } from "zod";

import { listMentionFiles } from "../workspace/mentions.js";
import { removeWorkspace } from "../workspace/remove.js";
import { defaultWorkspaceName } from "../workspace/service.js";
import type { HostApiDeps } from "./deps.js";
import type { Trpc } from "./trpc.js";

/**
 * 项目行过 wire 的那一份。形状只有 `workspace/types.ts` 那一处，这里是它的声明式影子。
 *
 * 没有修改 `cwd` 的入参，也没有搬家的 procedure：位置不可变，要换地方就是另一个项目。
 */
const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  cwd: z.string(),
  createdAt: z.number(),
});

export function workspaceRouter(deps: HostApiDeps, api: Trpc) {
  return api.router({
    /**
     * 列项目。`cwd` 不存在时照常列出来：列表报的是库里的事实，目录还在不在是另一件事，
     * 那件事要由看得见盘上东西的那一层说。
     */
    list: api.procedure.output(z.array(workspaceSchema)).query(() => deps.workspaces.list()),

    /**
     * 建一个项目。`cwd` 的归一化在 `WorkspaceService.create` 里做，这一层不再做一遍：
     * 两处各做一次，第二处就得处理「第一处的结果再进来一次」这种不存在的处境。
     *
     * 名字没给就取那个目录自己的名字（{@link defaultWorkspaceName}）：项目是「哪个目录」，
     * 它叫什么最自然的就是目录叫什么。这一格由宿主定、不让客户端传 —— 客户端手里那个路径可能
     * 还没归一化（远端宿主上的 `/srv/proj` 在一台 Windows 客户端上会被切成另一串字符串）。
     */
    create: api.procedure
      .input(z.object({ cwd: z.string().min(1), name: z.string().optional() }))
      .output(z.object({ workspace: workspaceSchema }))
      .mutation(({ input }) => ({
        workspace: deps.workspaces.create(input.name ?? defaultWorkspaceName(input.cwd), input.cwd),
      })),

    /**
     * 项目目录里的文件清单，给客户端的「`@` 提及」用。
     *
     * 这件事只能在宿主做：客户端在远端，读不到那台机器的盘。回的是相对 `cwd` 的路径（正斜杠、
     * 字典序、最多 500 条），`query` 给了就按子串筛（大小写不敏感，比对相对路径）——
     * 客户端每敲一个字母问一次，筛在这儿省掉的是整份清单过 wire。
     *
     * 第一次问只回 `{ state: "scanning" }`：走一棵树要几秒，`@` 菜单等不起。走完落进宿主的缓存
     * （十几秒），这段时间里的问都是 `ready`，筛在缓存那一份上做、不重新扫盘。
     *
     * 只有路径，没有大小也没有内容：那份清单是给人挑的，挑中之后读哪个文件是下一步的事。
     */
    files: api.procedure
      .input(z.object({ workspaceId: z.string().min(1), query: z.string().optional() }))
      .output(
        z.object({
          // 第一次问回 `scanning`：走完落进宿主那边的缓存，下一次问就是 `ready`
          state: z.enum(["scanning", "ready"]),
          files: z.array(z.string()),
        }),
      )
      .query(async ({ input }) => {
        const listed = await listMentionFiles(deps, input.workspaceId, input.query);
        return listed.state === "scanning"
          ? { state: "scanning" as const, files: [] }
          : { state: "ready" as const, files: [...listed.files] };
      }),

    /** 改名。只有名字这一格可改：`cwd` 与 `createdAt` 不在可改的事实里 */
    rename: api.procedure
      .input(z.object({ workspaceId: z.string().min(1), name: z.string().min(1) }))
      .output(z.object({ workspace: workspaceSchema }))
      .mutation(({ input }) => ({
        workspace: deps.workspaces.rename(input.workspaceId, input.name),
      })),

    /**
     * 删项目，连带它名下的会话。回去的那几段会话 id 就是这一次的代价：客户端在删之前用
     * `session.list` 数出来的也是同一批。
     */
    delete: api.procedure
      .input(z.object({ workspaceId: z.string().min(1) }))
      .output(z.object({ sessions: z.array(z.string()) }))
      .mutation(({ input }) => removeWorkspace(deps, input.workspaceId)),
  });
}
