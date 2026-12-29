export const CREATE_SESSION_TOOL = "create_session";

export const READ_SESSION_STATUS_TOOL = "read_session_status";

export const POST_MESSAGE_TOOL = "post_message";

export const WAKE_SESSION_TOOL = "wake_session";

export const UPDATE_SESSION_TOOL = "update_session";

export type PeerSessionActivity = "working" | "pending" | "idle";

export type PeerSessionRejectReason =
  "model-unresolved" | "no-caller" | "agent-missing" | "workspace-missing";

export type PeerSessionCreated =
  | { ok: true; session_id: string; label: string }
  | { ok: false; reason: PeerSessionRejectReason; hint?: string };

export type PeerSessionStatus =
  | { found: false; status: null }
  | {
      found: true;

      status: PeerSessionActivity | null;

      alive: boolean;
      label: string;

      lastMessage: string | null;
    };

export type PeerSessionWakeRejectReason = "model-unresolved";

export type PeerSessionWoken =
  | { found: false }
  | { found: true; label: string; delivered: boolean }
  | { found: true; label: string; delivered: false; reason: PeerSessionWakeRejectReason };

export type PeerSessionSendRejectReason = "gone" | "dead" | "paused";

export type PeerSessionUpdateRejectReason =
  "nothing-to-update" | "lineage-self" | "lineage-missing" | "lineage-cycle";

export type PeerSessionUpdated =
  | { found: false }
  | {
      found: true;
      ok: true;
      session_id: string;
      name: string;
      lineage: string | null;
    }
  | { found: true; ok: false; reason: PeerSessionUpdateRejectReason };

export type PeerSessionPosted =
  { ok: true; owned: boolean } | { ok: false; reason: PeerSessionSendRejectReason };
