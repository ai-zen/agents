/**
 * 用户级记忆：`<数据根>/v2/memory/memory.md` 那一份人可编辑的 md，以及把它读成一条消息的那一处。
 *
 * 只做一件事：**造那一条消息**（`role: system` + `hidden` + 来源 `{ kind: "system", label: "记忆" }`，
 * 正文是路径加文件此刻的内容）。消息什么时候落进哪一段记忆由调用方定：
 * - `Sessions.create` 建一段人开的会话那一刻（`lineage === null`）；
 * - `handoff/Swap.commitSwap` 交接完成、记忆换成新那一份那一刻（交接算记忆层面的新会话）。
 *
 * 两处都在同一个时刻读盘：**注入那一刻读一次，此后谁都不再读**。于是用户改了 `memory.md` 只影响
 * 此后新建的会话与交接过去的新记忆 —— 已经活着的那几段各自手里那一份原样留着，唤醒、重启、重开
 * 都不去盘上换一份新的（`PRD 04-session` 的「关掉再打开」：记忆在，一个字没动）。
 *
 * 上限只在这里判，**写口不加按路径的判据**：今天权限按工具名判，按路径是另一套机制。超了只注前
 * `MEMORY_MAX_CHARS` 个字符，并在正文里明说被截断 —— 模型看得见，能自己回去把文件改小。
 *
 * 子文件只给路径：主文件里写了什么就注什么，模型要读别的 md 自己去 `read`。
 *
 * 这里不做什么：不建那个文件、不建那个目录（用户没写过就没有文件，那一条照样注入，正文为空）；
 * 不从会话历史里蒸馏出任何一句（记忆只有「agent 自己写进这个文件」这一条来路）。
 */
import { readFileSync } from "node:fs";

import { AgentNS, Message } from "@ai-zen/agents-core";

import { describe } from "../../app/document.js";
import type { Log } from "../../app/ports.js";

/** 注入那一行的来源标签：界面上按它说「这一条是宿主注入的，不是谁说的话」 */
export const MEMORY_SOURCE_LABEL = "记忆";

/** 主文件的字符上限：注入那一刻判，超了只注前这么多 */
export const MEMORY_MAX_CHARS = 4096;

/**
 * 造那一条记忆消息。读盘失败只有一种正常情形（文件不在：用户还没写过），那时正文只有用法那两段；
 * 其余失败（权限、是目录……）记一行日志，正文同样只有那两段 —— 不因为一份记忆读不出来就把这一段
 * 会话建不起来。
 *
 * 三个取值都不是随便挑的：`hidden` 与 `source` 两格是「不许被数进用户说的话」那一格的判据
 * （`core/src/AgentNS.ts` 的 `Message.source` 那一段）；`status: completed` 是「这一条已经写完了」，
 * 缺着的那一条不进请求体（内核 `visibleMessages()` 只放行这两档）。
 */
export function memoryMessage(file: string, log: Log): AgentNS.Message {
  return new Message({
    role: AgentNS.Role.System,
    content: noteText(file, readText(file, log)),
    status: AgentNS.MessageStatus.Completed,
    hidden: true,
    source: { kind: "system", label: MEMORY_SOURCE_LABEL },
  });
}

/**
 * 那一条的正文：路径与两条用法，加上文件此刻的内容。
 *
 * 文件不在（或一个字都没有）时只有那两段：模型要知道这个文件存在、在哪儿、自己可以改它、还能在
 * 它旁边建子文件；正文为空是「还没有人写过」的实情，不是漏了。
 */
function noteText(file: string, text: string): string {
  const usage = [
    `Your memory across sessions lives in the memory file ${file}.`,
    "You can edit that file at any time, and you can create more .md files next to it and reference them from that file. A change takes effect in sessions created afterwards, not in this one.",
  ];
  if (text === "") return usage.join("\n");
  const shown =
    text.length > MEMORY_MAX_CHARS
      ? `The content below is truncated: the file is ${text.length} characters long, so only its first ${MEMORY_MAX_CHARS} characters are shown. Shorten the file to have the rest read in full.\n\n${text.slice(0, MEMORY_MAX_CHARS)}`
      : text;
  return [...usage, shown].join("\n\n");
}

/** 盘上那一份此刻的内容；不在就是空串（见 {@link memoryMessage}） */
function readText(file: string, log: Log): string {
  try {
    return readFileSync(file, "utf-8");
  } catch (cause) {
    // 文件不在是常态（用户还没写过它）：不记日志，正文留空
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") {
      log.warn(`Cannot read the memory file "${file}": ${describe(cause)}`);
    }
    return "";
  }
}
