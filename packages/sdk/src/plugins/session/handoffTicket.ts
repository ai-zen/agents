import type { Translator } from "../../app/translator/index.js";
import { HostError } from "../../app/errors.js";

export interface HandoffTicket {
  readonly signal: AbortSignal;
}

interface HandoffEntry {
  readonly controller: AbortController;
}

export class HandoffTickets {
  private readonly handing = new Map<string, HandoffEntry>();

  constructor(private readonly onChanged: (id: string) => void) {}

  isHandingOff(id: string): boolean {
    return this.handing.has(id);
  }

  suppressesPersist(id: string): boolean {
    return this.handing.has(id);
  }

  begin(id: string, t: Translator): HandoffTicket {
    if (this.handing.has(id)) {
      throw new HostError(
        "handoff-in-progress",
        t('Session "{session_id}" is being handed off: try again once this handoff has finished', {
          session_id: id,
        }),
        {
          entity: "session",
          session_id: id,
          reason: "handoff-in-progress",
        },
      );
    }
    const entry: HandoffEntry = { controller: new AbortController() };
    this.handing.set(id, entry);

    this.onChanged(id);
    return { signal: entry.controller.signal };
  }

  end(id: string): void {
    this.handing.delete(id);
    this.onChanged(id);
  }

  cancel(id: string): boolean {
    const entry = this.handing.get(id);
    if (entry === undefined) return false;

    this.handing.delete(id);

    this.onChanged(id);
    entry.controller.abort();
    return true;
  }
}
