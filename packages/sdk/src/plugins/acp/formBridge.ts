import {
  methods,
  type AgentConnection,
  type ClientCapabilities,
} from "@agentclientprotocol/sdk/experimental/v2";

import { describe } from "../../app/document.js";
import type { Log } from "../../app/ports.js";
import type { Translator } from "../../app/translator/index.js";
import type { FormAnswer, FormRequest } from "../form/types.js";
import type { Forms } from "../form/registry.js";
import {
  elicitationFormAdvertised,
  formAnswerOf,
  formFrameOf,
  formRouteOf,
  FormAsks,
} from "./forms.js";

export interface FormBridgeDeps {
  readonly forms: Pick<Forms, "answer">;
  readonly log: Log;
  readonly t: Translator;
  readonly track: (task: Promise<unknown>) => void;
}

export class FormBridge {
  private readonly asks = new FormAsks();

  private advertised = false;

  constructor(private readonly deps: FormBridgeDeps) {}

  advertise(capabilities: ClientCapabilities | null | undefined): void {
    this.advertised = elicitationFormAdvertised(capabilities);
  }

  forgetSession(session_id: string): void {
    this.asks.forget(session_id);
  }

  clear(): void {
    this.asks.clear();
  }

  routeForms(client: AgentConnection["client"], frame: unknown): void {
    const shown = formFrameOf(frame);
    if (shown.kind === "other") return;
    if (shown.kind === "broken") {
      this.deps.log.warn(
        this.deps.t("[acp] cannot read the forms in an update: {why}", {
          why: this.deps.t(shown.why),
        }),
      );
      return;
    }
    this.asks.retain(
      shown.session_id,
      shown.forms.map((form) => form.id),
    );
    for (const form of shown.forms) {
      const controller = this.asks.claim(shown.session_id, form.id);

      if (controller === undefined) continue;
      this.askForm(client, form, controller);
    }
  }

  private askForm(
    client: AgentConnection["client"],
    form: FormRequest,
    controller: AbortController,
  ): void {
    const route = formRouteOf(form, this.advertised, this.deps.t);
    if (route.kind === "cancel") {
      this.deps.log.warn(
        this.deps.t('[acp] form "{form_id}" is answered "cancel" here: {why}', {
          form_id: form.id,
          why: route.reason,
        }),
      );
      this.deps.track(this.answerForm(form.id, { action: "cancel" }));
      return;
    }
    this.deps.track(
      client
        .request(methods.client.elicitation.create, route.params, {
          cancellationSignal: controller.signal,
          stopWaitingOnCancel: true,
        })
        .then(
          (response) => {
            const answer = formAnswerOf(response);
            if (answer === undefined) {
              this.deps.log.warn(
                this.deps.t(
                  '[acp] the answer for form "{form_id}" holds a value that cannot go back to the host',
                  {
                    form_id: form.id,
                  },
                ),
              );
              this.deps.track(this.answerForm(form.id, { action: "cancel" }));
              return;
            }
            this.deps.track(this.answerForm(form.id, answer));
          },
          (cause: unknown) => {
            if (controller.signal.aborted) return;
            this.deps.log.warn(
              this.deps.t('[acp] cannot ask the client for form "{form_id}": {why}', {
                form_id: form.id,
                why: describe(cause),
              }),
            );
            this.deps.track(this.answerForm(form.id, { action: "cancel" }));
          },
        ),
    );
  }

  private async answerForm(form_id: string, answer: FormAnswer): Promise<void> {
    try {
      await this.deps.forms.answer(form_id, answer);
    } catch (cause) {
      this.deps.log.warn(
        this.deps.t('[acp] cannot answer form "{form_id}": {why}', {
          form_id,
          why: describe(cause),
        }),
      );
    }
  }
}
