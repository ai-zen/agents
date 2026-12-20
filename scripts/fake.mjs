import { startFakeLlm } from "@ai-zen/fake-llm";

const DEFAULT_USAGE = { prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 };

const FALLBACK_TURNS = 512;

const DEFAULT_CONTENT = "假答复";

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

export async function startFake(options = {}) {
  const { port = 0, replies = [], reply } = options;
  const fill = turnOf(reply ?? { content: DEFAULT_CONTENT });
  const script = [...replies.map(turnOf), ...Array.from({ length: FALLBACK_TURNS }, () => fill)];

  const fake = await startFakeLlm({ port, verify: false, script });
  return { ...fake, url: fake.baseUrl };
}
