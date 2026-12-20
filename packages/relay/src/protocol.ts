import { z } from "zod";

export const CONTROL_PATH = "/c";

export const ATTACH_PATH = "/a";

export const CLIENT_PATH_PREFIX = "/h/";

export const HEALTH_PATH = "/healthz";

export const hostIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export type HostId = z.infer<typeof hostIdSchema>;

export const helloMessageSchema = z.object({
  type: z.literal("hello"),
  hostId: hostIdSchema,
  hostVersion: z.string(),
});
export type HelloMessage = z.infer<typeof helloMessageSchema>;

export const registeredMessageSchema = z.object({
  type: z.literal("registered"),
  hostId: hostIdSchema,
  replaced: z.boolean(),
});
export type RegisteredMessage = z.infer<typeof registeredMessageSchema>;

export const attachMessageSchema = z.object({
  type: z.literal("attach"),
  attachId: z.string().min(16),
});
export type AttachMessage = z.infer<typeof attachMessageSchema>;

export const attachedMessageSchema = z.object({
  type: z.literal("attached"),
  attachId: z.string().min(16),
});
export type AttachedMessage = z.infer<typeof attachedMessageSchema>;

export const controlMessageSchema = z.discriminatedUnion("type", [
  helloMessageSchema,
  registeredMessageSchema,
  attachMessageSchema,
]);
export type ControlMessage = z.infer<typeof controlMessageSchema>;

export function parseControlMessage(raw: unknown): ControlMessage | undefined {
  const parsed = controlMessageSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function decodeFrame(data: unknown): unknown {
  try {
    const text = typeof data === "string" ? data : String(data);
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function controlUrlOf(base: string): string {
  return `${base}${CONTROL_PATH}`;
}

export function attachUrlOf(base: string): string {
  return `${base}${ATTACH_PATH}`;
}

export function clientUrlOf(base: string, hostId: string): string {
  return `${base}${CLIENT_PATH_PREFIX}${hostId}`;
}

export function hostIdOfClientPath(pathname: string): string | undefined {
  if (!pathname.startsWith(CLIENT_PATH_PREFIX)) return undefined;
  const hostId = pathname.slice(CLIENT_PATH_PREFIX.length);
  return hostIdSchema.safeParse(hostId).success ? hostId : undefined;
}

export const CONTROL_HEARTBEAT_MS = 5_000;

export const CONTROL_PONG_WAIT_MS = 3_000;

export const HELLO_TIMEOUT_MS = 5_000;

export const ATTACH_TTL_MS = 10_000;

export const RECONNECT_BASE_MS = 250;
export const RECONNECT_MAX_MS = 5_000;

export const MIN_KEY_LENGTH = 32;

export const CLOSE_REPLACED = 4001;

export const CLOSE_UNKNOWN_ATTACH = 4004;

export const CLOSE_POLICY = 1008;

export const CLOSE_GOING_AWAY = 1001;
