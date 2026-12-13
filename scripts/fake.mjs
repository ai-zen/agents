/**
 * 三套自验脚本与已发布的 `@ai-zen/fake-llm@0.0.1` 之间的唯一一处翻译。
 *
 * 两者不是同一个 API：已发布那一版按「剧本」回话 —— 剧本里的 assistant 轮与请求按到达序一一对应，
 * 用完就回 400 `script_exhausted`；而这三套脚本要的是「一条兜底回复，来多少次答多少次」。差别只有
 * 这一条，翻译就在这一个文件里，脚本里一行判据都不改（那是验收尺子，不该为了换一个假端点去重写）。
 *
 * 翻译规则：
 * - `replies` 按原顺序排成剧本的 assistant 轮，后面接 `reply` 复制若干份当兜底；两者都没给时兜底
 *   也用原来那版的缺省话术（「假答复」）。原版是「取空了就回到 `reply`」，这里用足量的重复来顶。
 * - `usage: { prompt_tokens, completion_tokens }` → `{ inputTokens, outputTokens }`，**缺省值保持与
 *   原版一致**（21 / 7）：`core-tools.mjs` 有一处判据断言默认用量是 `21`，换了缺省值那条会假红。
 * - `verify: false`：已发布那一版默认会拿剧本里的 user / tool 轮去核每次请求是否对齐，而这三套脚本
 *   的对齐断言写在自己那套 `check()` 里（读 `fake.requests` 逐格比）。两边都做一次，改剧本就要改两处。
 * - 交回来的 `url` 补成 `.baseUrl`：脚本里写的是 `fake.url`（原版的名字），其余
 *   （`requests` / `hold` / `close` / `port`）原样透传。
 */

import { startFakeLlm } from "@ai-zen/fake-llm";

/** 原版缺省用量：三格都要，`total_tokens` 在线上由已发布那一版自己按两项相加 */
const DEFAULT_USAGE = { prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 };

/** 兜底回复铺多少份：够任何一种脚本从头跑到尾都用不完，用完也是 400 `script_exhausted` */
const FALLBACK_TURNS = 512;

/** 原版取空之后的缺省话术 */
const DEFAULT_CONTENT = "假答复";

/**
 * 一条回复 → 剧本里的一轮 assistant。
 * `toolCalls` 非空时正文不再发（与内核那一侧「要调工具」与「说完了」是两种回话一致）。
 * `reasoning` 原样透传：已发布那一版把它当 OpenAI 的 `reasoning_content` / Anthropic 的 thinking 块
 * 逐片发出去，而内核把那些片拼成 `reasoning.text`（`ChatCompletionsModel.ts:378-386`）。这里不过一手，
 * 线上那条推理就永远没有来源 —— 它是这三套脚本里唯一能造出推理的地方。
 */
function turnOf(reply) {
  const usage = reply.usage ?? DEFAULT_USAGE;
  return {
    role: "assistant",
    ...(reply.content === undefined ? {} : { content: reply.content }),
    ...(reply.reasoning === undefined ? {} : { reasoning: reply.reasoning }),
    ...(reply.toolCalls === undefined ? {} : { toolCalls: reply.toolCalls }),
    usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens },
  };
}

/**
 * 起一台假端点。入参与原版同形（`{ port, reply, replies }`），交回的对象与原版同形（多了 `.url`）。
 */
export async function startFake(options = {}) {
  const { port = 0, replies = [], reply } = options;
  const fill = turnOf(reply ?? { content: DEFAULT_CONTENT });
  const script = [...replies.map(turnOf), ...Array.from({ length: FALLBACK_TURNS }, () => fill)];

  const fake = await startFakeLlm({ port, verify: false, script });
  return { ...fake, url: fake.baseUrl };
}
