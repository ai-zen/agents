/**
 * `@ai-zen/agents-sdk/relay` 的入口：宿主连中转到中转那一路（`startRelayLink`）与两样身份的读写
 * （`hostId` / `hostKey`，`identity.ts`）。
 *
 * 为什么不并进包根：这一格拖进一行 `ws` 客户端，而包根是业务域那一侧用的（同 `server-client` 那一条子路径的
 * 理由）。`packages/host` 的 `cli.ts` 与用例从这里拿；客户端（`cli`）不引它。
 */
export { readOrCreateHostId, readRelayKey, hostIdProblem, relayKeyProblem } from "./identity.js";
export { startRelayLink } from "./RelayLink.js";
export type { RelayLink, RelayLinkOptions } from "./RelayLink.js";
