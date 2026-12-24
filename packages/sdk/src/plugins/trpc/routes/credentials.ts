import { z } from "zod";

import { HostError } from "../../../app/errors.js";
import { credentialRowSchema } from "../../credentials/records.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const credentialsRoutes = {
  "credentials.create": hostProcedure
    .input(z.object({ note: z.string() }))
    .output(z.object({ credential: credentialRowSchema, token: z.string() }))
    .mutation(({ input, ctx }) => ctx.app.credentials.create(input.note)),
  "credentials.list": hostProcedure
    .input(z.void())
    .output(z.object({ credentials: z.array(credentialRowSchema) }))
    .query(({ ctx }) => ({ credentials: ctx.app.credentials.list() })),
  "credentials.revoke": hostProcedure
    .input(z.object({ credentialId: z.string() }))
    .output(z.object({ credential: credentialRowSchema }))
    .mutation(({ input, ctx }) => {
      const revoked = ctx.app.credentials.revoke(input.credentialId);
      if (revoked === undefined) {
        throw new HostError(
          "credential-missing",
          ctx.app.translator.t("存储中没有 id 为「{credentialId}」的凭证", {
            credentialId: input.credentialId,
          }),
          { entity: "credential", credentialId: input.credentialId },
        );
      }
      return { credential: revoked.credential };
    }),
} as const satisfies HostRoutes;
