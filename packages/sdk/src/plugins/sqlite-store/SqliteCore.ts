import { passThrough, type Translator } from "../../app/translator/index.js";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import type { AgentNS } from "@ai-zen/agents-core";

import { stderrLog, type Log } from "../../app/ports.js";
import { assetRowSchema } from "../asset/records.js";
import { credentialRowSchema } from "../credentials/records.js";
import { noticeRowSchema } from "../notice/records.js";
import { scheduleRowSchema } from "../schedules/records.js";
import { SNIPPET_LEAD, SNIPPET_LENGTH, TRIGRAM_MIN_LENGTH, searchTextOf } from "../search/text.js";
import { sessionRowSchema } from "../session/records.js";
import { sessionToolsSchema } from "../session/tools.js";
import { workspaceRowSchema } from "../workspace/records.js";
import type { ArchivedDatabase } from "../../store/archived.js";
import type {
  AssetsStore,
  CredentialsStore,
  InboxEntry,
  SessionInboxStore,
  MessageRow,
  SessionMessagesStore,
  NoticesStore,
  SchedulesStore,
  SearchStore,
  SessionsStore,
  SessionToolsStore,
  WorkspacesStore,
} from "../../store/Store.js";
import { openSchema } from "./open.js";

type SyncOf<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => Promise<infer R> ? (...args: A) => R : never;
};

type PayloadTable =
  "workspaces" | "sessions" | "session_tools" | "notices" | "schedules" | "credentials" | "assets";

type SqlBind = string | number;

const SNIPPET = `CASE
      WHEN instr(m.searchText, ?) > 0
        THEN substr(m.searchText, max(1, instr(m.searchText, ?) - ${SNIPPET_LEAD}), ${SNIPPET_LENGTH})
      ELSE substr(m.searchText, 1, ${SNIPPET_LENGTH})
    END AS snippet`;

function escapeLike(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function jsonOf(row: Record<string, SQLOutputValue>): unknown {
  const payload = row.payload;
  if (typeof payload !== "string") {
    throw new Error(`the payload column that was read is not a string: ${String(payload)}`);
  }
  return JSON.parse(payload) as unknown;
}

function jsonOfRow(row: Record<string, SQLOutputValue> | undefined): unknown {
  return row === undefined ? undefined : jsonOf(row);
}

function idOfPayload(payload: unknown, what: string, session_id: string): string {
  const id = (payload as { id?: unknown } | null | undefined)?.id;
  if (typeof id !== "string") {
    throw new Error(`${what} has no string id, and the SQLite store indexes by id: ${session_id}`);
  }
  return id;
}

export class SqliteCore {
  private readonly db: DatabaseSync;

  readonly archivedDatabase: ArchivedDatabase | undefined;

  private inBatch = false;

  constructor(file: string, log: Log = stderrLog, t: Translator = passThrough) {
    const opened = openSchema(file, log, t);
    this.db = opened.db;
    this.archivedDatabase = opened.archived;
  }

  readonly workspaces: SyncOf<WorkspacesStore> = {
    get: (id) => this.payloadOf("workspaces", id, workspaceRowSchema),
    byCwd: (cwd) => this.payloadWhere("workspaces", "cwd", cwd, workspaceRowSchema),

    put: (row) => this.upsertPayload("workspaces", row),

    list: () =>
      this.parseRows("SELECT payload FROM workspaces ORDER BY created_at DESC, id", (value) =>
        workspaceRowSchema.parse(value),
      ),
    delete: (id) => {
      this.db.prepare("DELETE FROM workspaces WHERE id = ?").run(id);
    },
  };

  readonly sessions: SyncOf<SessionsStore> = {
    get: (id) => this.payloadOf("sessions", id, sessionRowSchema),

    put: (row) => this.upsertPayload("sessions", row),

    list: () =>
      this.parseRows(
        `SELECT payload FROM sessions ORDER BY pinned DESC, updated_at DESC, created_at DESC`,
        (value) => sessionRowSchema.parse(value),
      ),
    listByWorkspace: (workspace_id) =>
      this.parseRows(
        `SELECT payload FROM sessions WHERE workspace_id = ?
         ORDER BY pinned DESC, updated_at DESC, created_at DESC`,
        (value) => sessionRowSchema.parse(value),
        workspace_id,
      ),
    delete: (id) => {
      this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    },
  };

  readonly sessionTools: SyncOf<SessionToolsStore> = {
    get: (session_id) =>
      this.payloadWhere("session_tools", "session_id", session_id, sessionToolsSchema),

    put: (session_id, tools) => {
      this.db
        .prepare(
          `INSERT INTO session_tools (session_id, payload) VALUES (?, ?)
           ON CONFLICT (session_id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(session_id, JSON.stringify(tools));
    },
    delete: (session_id) => {
      this.db.prepare("DELETE FROM session_tools WHERE session_id = ?").run(session_id);
    },
  };

  readonly sessionMessages: SyncOf<SessionMessagesStore> = {
    upsert: (session_id, message) => {
      const id = idOfPayload(message, "message payload", session_id);
      this.db
        .prepare(
          `INSERT INTO session_messages (id, session_id, seq, payload, searchText)
           VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM session_messages WHERE session_id = ?), ?, ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, searchText = excluded.searchText`,
        )
        .run(id, session_id, session_id, JSON.stringify(message), searchTextOf(message));
    },
    insertAfter: (session_id, afterId, messages) => {
      if (messages.length === 0) return;

      const found = this.db
        .prepare("SELECT seq FROM session_messages WHERE id = ? AND session_id = ?")
        .get(afterId, session_id)?.seq;
      const last = this.db
        .prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM session_messages WHERE session_id = ?")
        .get(session_id);
      const at = typeof found === "number" ? found : Number(last?.seq ?? 0);

      this.db
        .prepare("UPDATE session_messages SET seq = seq + ? WHERE session_id = ? AND seq > ?")
        .run(messages.length, session_id, at);

      const insert = this.db.prepare(
        `INSERT INTO session_messages (id, session_id, seq, payload, searchText) VALUES (?, ?, ?, ?, ?)`,
      );
      for (const [index, message] of messages.entries()) {
        const id = idOfPayload(message, "message payload", session_id);
        insert.run(id, session_id, at + 1 + index, JSON.stringify(message), searchTextOf(message));
      }
    },
    get: (id) =>
      jsonOfRow(this.db.prepare("SELECT payload FROM session_messages WHERE id = ?").get(id)) as
        MessageRow | undefined,
    listBySession: (session_id, options) => {
      const after = options?.after;
      if (after === undefined) {
        return this.payloadsBySession<MessageRow>("session_messages", session_id, -1);
      }
      const found = this.db
        .prepare("SELECT seq FROM session_messages WHERE id = ? AND session_id = ?")
        .get(after, session_id)?.seq;

      const from = typeof found === "number" ? found : -1;
      return this.payloadsBySession<MessageRow>("session_messages", session_id, from);
    },

    window: (session_id, message_id, options) => {
      const at = this.db
        .prepare("SELECT seq FROM session_messages WHERE id = ? AND session_id = ?")
        .get(message_id, session_id)?.seq;
      if (typeof at !== "number") return undefined;
      const before = Math.max(0, options?.before ?? 0);
      const after = Math.max(0, options?.after ?? 0);
      return this.db
        .prepare(
          "SELECT payload FROM session_messages WHERE session_id = ? AND seq BETWEEN ? AND ? ORDER BY seq",
        )
        .all(session_id, at - before, at + after)
        .map((row) => jsonOf(row) as MessageRow);
    },

    byKey: (session_id, key) =>
      jsonOfRow(
        this.db
          .prepare(
            `SELECT payload FROM session_messages
             WHERE session_id = ? AND json_extract(payload, '$.key') = ?
             ORDER BY seq LIMIT 1`,
          )
          .get(session_id, key),
      ) as MessageRow | undefined,

    reassign: (from_session_id, to_session_id, options) => {
      const kept = options?.keep ?? [];

      if (kept.length === 0) {
        const result = this.db
          .prepare("UPDATE session_messages SET session_id = ? WHERE session_id = ?")
          .run(to_session_id, from_session_id);
        return Number(result.changes);
      }
      const placeholders = kept.map(() => "?").join(", ");
      const result = this.db
        .prepare(
          `UPDATE session_messages SET session_id = ? WHERE session_id = ? AND id NOT IN (${placeholders})`,
        )
        .run(to_session_id, from_session_id, ...kept);
      return Number(result.changes);
    },

    delete: (id) =>
      Number(this.db.prepare("DELETE FROM session_messages WHERE id = ?").run(id).changes) > 0,
    deleteBySession: (session_id) => {
      this.db.prepare("DELETE FROM session_messages WHERE session_id = ?").run(session_id);
    },
  };

  readonly sessionInbox: SyncOf<SessionInboxStore> = {
    insert: (session_id, entry) => {
      const id = idOfPayload(entry, "inbox entry", session_id);
      this.db
        .prepare(
          `INSERT INTO session_inbox (id, session_id, seq, payload)
           VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM session_inbox WHERE session_id = ?), ?)
           ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
        )
        .run(id, session_id, session_id, JSON.stringify(entry));
    },
    listBySession: (session_id) =>
      this.payloadsBySession<InboxEntry>("session_inbox", session_id, -1),
    delete: (id) => {
      this.db.prepare("DELETE FROM session_inbox WHERE id = ?").run(id);
    },
    clear: (session_id) => {
      const result = this.db
        .prepare("DELETE FROM session_inbox WHERE session_id = ?")
        .run(session_id);
      return Number(result.changes);
    },
  };

  readonly notices: SyncOf<NoticesStore> = {
    put: (row) => this.upsertPayload("notices", row),
    get: (id) => this.payloadOf("notices", id, noticeRowSchema),
    list: () =>
      this.parseRows("SELECT payload FROM notices ORDER BY created_at DESC, id", (value) =>
        noticeRowSchema.parse(value),
      ),
    listBySession: (session_id) =>
      this.parseRows(
        "SELECT payload FROM notices WHERE session_id = ? ORDER BY created_at DESC, id",
        (value) => noticeRowSchema.parse(value),
        session_id,
      ),
    clear: () => {
      return Number(this.db.prepare("DELETE FROM notices").run().changes);
    },
    delete: (id) => {
      this.db.prepare("DELETE FROM notices WHERE id = ?").run(id);
    },
    clearBySession: (session_id) => {
      return Number(
        this.db.prepare("DELETE FROM notices WHERE session_id = ?").run(session_id).changes,
      );
    },
  };
  readonly schedules: SyncOf<SchedulesStore> = {
    get: (id) => this.payloadOf("schedules", id, scheduleRowSchema),
    put: (row) => this.upsertPayload("schedules", row),
    list: () =>
      this.parseRows("SELECT payload FROM schedules ORDER BY created_at, id", (value) =>
        scheduleRowSchema.parse(value),
      ),
    delete: (id) =>
      Number(this.db.prepare("DELETE FROM schedules WHERE id = ?").run(id).changes) > 0,
  };

  readonly credentials: SyncOf<CredentialsStore> = {
    put: (row) => this.upsertPayload("credentials", row),
    get: (id) => this.payloadOf("credentials", id, credentialRowSchema),
    byDigest: (digest) => this.payloadWhere("credentials", "digest", digest, credentialRowSchema),
    list: () =>
      this.parseRows("SELECT payload FROM credentials ORDER BY created_at DESC, id", (value) =>
        credentialRowSchema.parse(value),
      ),
  };

  readonly search: SyncOf<SearchStore> = {
    messages: (keyword, scope, limit) => {
      const useFts = [...keyword].length >= TRIGRAM_MIN_LENGTH;
      const conditions: string[] = [];

      conditions.push("m.hidden = 0");

      const params: string[] = [keyword, keyword];

      if (useFts) {
        conditions.push("session_messages_fts MATCH ?");

        params.push(`"${keyword.replace(/"/g, '""')}"`);
      } else {
        conditions.push("m.searchText LIKE ? ESCAPE '\\'");
        params.push(`%${escapeLike(keyword)}%`);
      }

      if (scope !== undefined && "session_ids" in scope) {
        if (scope.session_ids.length === 0) return [];
        conditions.push(`m.session_id IN (${scope.session_ids.map(() => "?").join(", ")})`);
        params.push(...scope.session_ids);
      } else if (scope !== undefined && "session_id" in scope) {
        conditions.push("m.session_id = ?");
        params.push(scope.session_id);
      } else if (scope !== undefined) {
        conditions.push("s.workspace_id = ?");
        params.push(scope.workspace_id);
      }

      const from = useFts
        ? "session_messages_fts JOIN session_messages m ON m.rowid = session_messages_fts.rowid"
        : "messages m";

      return this.db
        .prepare(
          `SELECT m.id AS message_id, m.session_id AS session_id,
                  json_extract(s.payload, '$.name') AS session_name,
                  m.payload AS payload, ${SNIPPET}
             FROM ${from}
             JOIN sessions s ON s.id = m.session_id
            WHERE ${conditions.join(" AND ")}
            ORDER BY m.created_at DESC, m.seq DESC
            LIMIT ?`,
        )
        .all(...params, limit)
        .map((row) => ({
          message_id: String(row.message_id),
          session_id: String(row.session_id),
          session_name: String(row.session_name),
          snippet: String(row.snippet),
          message: jsonOf(row) as AgentNS.Message,
        }));
    },

    sessions: (keyword, workspace_id, limit) => {
      const conditions = ["json_extract(payload, '$.name') LIKE ? ESCAPE '\\'"];
      const params: string[] = [`%${escapeLike(keyword)}%`];

      if (workspace_id !== undefined) {
        conditions.push("workspace_id = ?");
        params.push(workspace_id);
      }

      return this.db
        .prepare(
          `SELECT payload FROM sessions
            WHERE ${conditions.join(" AND ")}
            ORDER BY pinned DESC, created_at DESC
            LIMIT ?`,
        )
        .all(...params, limit)
        .map((row) => sessionRowSchema.parse(jsonOf(row)));
    },
  };

  readonly assets: SyncOf<AssetsStore> = {
    get: (id) => this.payloadOf("assets", id, assetRowSchema),

    put: (row) => this.upsertPayload("assets", row),
    delete: (id) => {
      this.db.prepare("DELETE FROM asset_files WHERE asset_id = ?").run(id);
      this.db.prepare("DELETE FROM assets WHERE id = ?").run(id);
    },
    list: () =>
      this.db
        .prepare("SELECT payload FROM assets ORDER BY created_at DESC, id")
        .all()
        .map((row) => assetRowSchema.parse(jsonOf(row))),
    putFile: (asset_id, endpoint_id, fileId) => {
      this.db
        .prepare(
          `INSERT INTO asset_files (asset_id, endpoint_id, fileId) VALUES (?, ?, ?)
           ON CONFLICT (asset_id, endpoint_id) DO UPDATE SET fileId = excluded.fileId`,
        )
        .run(asset_id, endpoint_id, fileId);
    },
    fileIdOf: (asset_id, endpoint_id) => {
      const found = this.db
        .prepare("SELECT fileId FROM asset_files WHERE asset_id = ? AND endpoint_id = ?")
        .get(asset_id, endpoint_id)?.fileId;
      return typeof found === "string" ? found : undefined;
    },
  };

  beginBatch(): void {
    if (this.inBatch) {
      throw new Error(
        "batch does not nest: an inner rollback would also undo the outer transaction",
      );
    }
    this.db.exec("BEGIN");
    this.inBatch = true;
  }

  commitBatch(): void {
    if (!this.inBatch) throw new Error("no batch is open to commit");
    this.db.exec("COMMIT");
    this.inBatch = false;
  }

  rollbackBatch(): void {
    if (!this.inBatch) throw new Error("no batch is open to roll back");
    this.inBatch = false;
    this.db.exec("ROLLBACK");
  }

  close(): void {
    this.db.close();
  }

  private payloadOf<T>(
    table: PayloadTable,
    id: string,
    parse: { parse(value: unknown): T },
  ): T | undefined {
    return this.payloadWhere(table, "id", id, parse);
  }

  private payloadWhere<T>(
    table: PayloadTable,
    column: string,
    value: string,
    parse: { parse(value: unknown): T },
  ): T | undefined {
    const payload = jsonOfRow(
      this.db.prepare(`SELECT payload FROM ${table} WHERE ${column} = ?`).get(value),
    );
    return payload === undefined ? undefined : parse.parse(payload);
  }

  private upsertPayload(table: PayloadTable, row: { readonly id: string }): void {
    this.db
      .prepare(
        `INSERT INTO ${table} (id, payload) VALUES (?, ?)
         ON CONFLICT (id) DO UPDATE SET payload = excluded.payload`,
      )
      .run(row.id, JSON.stringify(row));
  }

  private parseRows<T>(sql: string, parse: (value: unknown) => T, ...bind: SqlBind[]): T[] {
    return this.db
      .prepare(sql)
      .all(...bind)
      .map((row) => parse(jsonOf(row)));
  }

  private payloadsBySession<T>(
    table: "session_messages" | "session_inbox",
    session_id: string,
    afterSeq: number,
  ): T[] {
    return this.db
      .prepare(`SELECT payload FROM ${table} WHERE session_id = ? AND seq > ? ORDER BY seq`)
      .all(session_id, afterSeq)
      .map((row) => jsonOf(row) as T);
  }
}
