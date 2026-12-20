import AsyncQueue from "@ai-zen/async-queue";
import {
  fetchEventSource,
  type EventSourceMessage,
  type FetchEventSourceInit,
} from "@ai-zen/node-fetch-event-source";

import { AgentError } from "@ai-zen/agents-core";

import { describe } from "../../app/document.js";

export function eventsFrom(
  url: string,
  init: FetchEventSourceInit,
): AsyncIterable<EventSourceMessage> {
  const callerOnopen = init.onopen;

  const queue = new AsyncQueue<EventSourceMessage>();
  let received = 0;
  let failure: unknown;

  const settle = (cause?: unknown): void => {
    if (cause !== undefined && failure === undefined) failure = cause;
    queue.done();
  };

  const signal = init.signal;
  const aborted = (): void => settle(new Error("Aborted"));
  if (signal?.aborted === true) aborted();
  else signal?.addEventListener("abort", aborted, { once: true });

  void fetchEventSource(url, {
    ...init,
    onopen: async (response) => {
      if (!response.ok) {

        const detail = (await response.text()).replace(/\s+/g, " ").trim().slice(0, 300);
        throw new AgentError(
          "request-failed",
          `读不出端点的回话：HTTP ${response.status}${detail === "" ? "" : ` ${detail}`}`,
        );
      }

      await callerOnopen?.(response);
    },
    onmessage: (message) => {
      received += 1;
      queue.push(message);
    },
    onclose: () => settle(),
    onerror: (cause) => {
      throw cause;
    },
  }).then(
    () => settle(),
    (cause: unknown) => settle(cause),
  );

  return (async function* () {
    for await (const message of queue) yield message;

    if (failure === undefined) {

      if (init.signal?.aborted === true) {
        throw new AgentError("request-failed", `读不了「${url}」这一条流：它被中止了`);
      }
      return;
    }
    if (failure instanceof AgentError) throw failure;

    if (received === 0) {
      throw new AgentError("request-failed", `连不上「${url}」：${describe(failure)}`);
    }
    throw new AgentError("stream-failed", `读不了这条流：${describe(failure)}`, {
      cause: failure,
    });
  })();
}
