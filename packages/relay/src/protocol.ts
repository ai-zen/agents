/**
 * 中转控制面那一套：三条路径、四种消息、四个时间常量、三个关闭码 —— **只有这一处**。
 *
 * 宿主那一侧（`@ai-zen/agents-sdk/relay`）与中转自己都 import 这一份，所以两边写不漂。
 * 它不是 HostApi 那两张过程表：没有动词、不进 tRPC 路由器、中转一个字节的 tRPC 都不解
 * （见 `.ai-zen/pm-reports/relay-design.md` ②.1）。形状照本仓既有的 zod 口径（`z.object`）。
 *
 * 那几个数是 PM 2026-12-16 定死的常量（「8787 / ping 5 s / 判死 3 s / 待配对 10 s 定死，不实测」）：
 * 心跳那一组与 `packages/sdk/src/server-client/hostClient.ts:187-188` 的 keepAlive 同数
 *（同一个问题：socket 还在、对端不理人），另两个没有先例读数，是这一笔拍下的。
 */
import { z } from "zod";

/** 宿主登记与收 `attach` 的那条控制连接 */
export const CONTROL_PATH = "/c";
/** 宿主为某个客户端回拨出来的那条数据连接 */
export const ATTACH_PATH = "/a";
/** 客户端连进来的那一条：`/h/<hostId>` */
export const CLIENT_PATH_PREFIX = "/h/";
/** 运维探活：`GET /healthz` → `200 ok` */
export const HEALTH_PATH = "/healthz";

/**
 * 路由键（也是宿主进 URL 路径的那一格）。它**不是凭据** —— 会被访问日志记下；
 * 凭据仍是客户端在 tRPC 握手那一帧里交的令牌，中转只是原样透传。
 */
export const hostIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export type HostId = z.infer<typeof hostIdSchema>;

/** 宿主 → 中转（`/c` 连上之后第一帧，只一次） */
export const helloMessageSchema = z.object({
  type: z.literal("hello"),
  hostId: hostIdSchema,
  hostVersion: z.string(),
});
export type HelloMessage = z.infer<typeof helloMessageSchema>;

/** 中转 → 宿主（`/c`）：登记好了；`replaced` 说这一条是不是顶掉了同 id 的旧连接 */
export const registeredMessageSchema = z.object({
  type: z.literal("registered"),
  hostId: hostIdSchema,
  replaced: z.boolean(),
});
export type RegisteredMessage = z.infer<typeof registeredMessageSchema>;

/** 中转 → 宿主（`/c`）：有个客户端在等，你去 `/a` 连回来 */
export const attachMessageSchema = z.object({
  type: z.literal("attach"),
  attachId: z.string().min(16),
});
export type AttachMessage = z.infer<typeof attachMessageSchema>;

/** 宿主 → 中转（`/a` 连上之后第一帧，只一次）：我来认领那个 `attachId` */
export const attachedMessageSchema = z.object({
  type: z.literal("attached"),
  attachId: z.string().min(16),
});
export type AttachedMessage = z.infer<typeof attachedMessageSchema>;

/** 控制连接上的三种（哪一侧收哪几种由 `type` 分岔：中转只认 `hello`，宿主只认 `registered` / `attach`） */
export const controlMessageSchema = z.discriminatedUnion("type", [
  helloMessageSchema,
  registeredMessageSchema,
  attachMessageSchema,
]);
export type ControlMessage = z.infer<typeof controlMessageSchema>;

/**
 * 一帧解回一个控制消息：不是文本、不是 JSON、形状不对，一律 `undefined`
 *（调用点按 `undefined` 走「协议不合法」那一支：`1008` 关掉，不猜也不宽放）。
 */
export function parseControlMessage(raw: unknown): ControlMessage | undefined {
  const parsed = controlMessageSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** 一帧数据（`ws` 交上来的那份）解成对象；解不动就是 `undefined` */
export function decodeFrame(data: unknown): unknown {
  try {
    const text = typeof data === "string" ? data : String(data);
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** 宿主默认登记到哪一条控制连接：`<base>/c`（`base` 已去掉尾斜杠） */
export function controlUrlOf(base: string): string {
  return `${base}${CONTROL_PATH}`;
}

/** 宿主回拨数据连接的那个地址：`<base>/a` */
export function attachUrlOf(base: string): string {
  return `${base}${ATTACH_PATH}`;
}

/** 客户端连的那一条：`<base>/h/<hostId>`（给日志与用例拼地址用） */
export function clientUrlOf(base: string, hostId: string): string {
  return `${base}${CLIENT_PATH_PREFIX}${hostId}`;
}

/** 路径是不是 `/h/<hostId>`，是就把 id 拆出来（不是或 id 不合法就是 `undefined`） */
export function hostIdOfClientPath(pathname: string): string | undefined {
  if (!pathname.startsWith(CLIENT_PATH_PREFIX)) return undefined;
  const hostId = pathname.slice(CLIENT_PATH_PREFIX.length);
  return hostIdSchema.safeParse(hostId).success ? hostId : undefined;
}

// ── 时间（毫秒）与关闭码 ────────────────────────────────────────────────────────────────
//
// 两侧各自判半开（中转 → 宿主 与 宿主 → 中转 各一组 ping/pong）：每一侧都要独立知道自己这一头
// 死了 —— 中转必须摘掉别人的线上登记，宿主必须知道该重连（不然它自以为连着、永远不拨）。

/** 控制连接的心跳间隔（ws ping） */
export const CONTROL_HEARTBEAT_MS = 5_000;
/** 发出 ping 之后等 pong 的上界；超了就判对面没了 */
export const CONTROL_PONG_WAIT_MS = 3_000;
/** `/c` 连上之后等 `hello` 的上界 */
export const HELLO_TIMEOUT_MS = 5_000;
/** 一个客户端连上来之后，等宿主 `/a` 认领 `attachId` 的上界（过时就把客户端放掉） */
export const ATTACH_TTL_MS = 10_000;
/** 宿主拨控制连接的重连退避：`min(250 · 2^attempt, 5 000)`，再乘 0.8~1.2 的抖动 */
export const RECONNECT_BASE_MS = 250;
export const RECONNECT_MAX_MS = 5_000;

/** 预共享密钥最短长度：短了可以猜，等于没有这一道门（中转与宿主那两侧各自判一次） */
export const MIN_KEY_LENGTH = 32;

/** 顶号：同 `hostId` 的另一个控制连接登记了 —— 收到这一码的宿主**停止重连** */
export const CLOSE_REPLACED = 4001;
/** `/a` 上认不出那个 `attachId`（过时 / 已被收掉 / epoch 不对） */
export const CLOSE_UNKNOWN_ATTACH = 4004;
/** 协议不合法（帧过不了 schema、该来 hello 却来了别的、二进制帧） */
export const CLOSE_POLICY = 1008;
/** 走开：控制连接没了连带收掉的数据连接、过时的待配对 */
export const CLOSE_GOING_AWAY = 1001;
