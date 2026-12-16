/** `@ai-zen/agents-relay` 的入口：起一台中转、停它。命令行是 `cli.ts`。 */
export { startRelay, type Relay, type RelayOptions } from "./Relay.js";
export { Online, type HostSlot, type PendingAttach, type Retired } from "./Online.js";
export {
  ATTACH_PATH,
  ATTACH_TTL_MS,
  CLOSE_GOING_AWAY,
  CLOSE_POLICY,
  CLOSE_REPLACED,
  CLOSE_UNKNOWN_ATTACH,
  CLIENT_PATH_PREFIX,
  CONTROL_HEARTBEAT_MS,
  CONTROL_PATH,
  CONTROL_PONG_WAIT_MS,
  HEALTH_PATH,
  HELLO_TIMEOUT_MS,
  MIN_KEY_LENGTH,
  RECONNECT_BASE_MS,
  RECONNECT_MAX_MS,
  attachMessageSchema,
  attachedMessageSchema,
  clientUrlOf,
  controlMessageSchema,
  controlUrlOf,
  attachUrlOf,
  helloMessageSchema,
  hostIdOfClientPath,
  hostIdSchema,
  parseControlMessage,
  registeredMessageSchema,
} from "./protocol.js";
export type {
  AttachMessage,
  AttachedMessage,
  ControlMessage,
  HelloMessage,
  HostId,
  RegisteredMessage,
} from "./protocol.js";
