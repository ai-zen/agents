import { z } from "zod";

import { HostError } from "../../../app/errors.js";
import { credentialRowSchema } from "../../credentials/records.js";
import { hostProcedure, type HostRoutes } from "../t.js";

export const credentialsRoutes = {
  "credentials.create": hostProcedure
    .input(z.object({ note: z.string() }))
    .output(z.object({ credential: credentialRowSchema, token: z.string() }))
    .mutation(async ({ input, ctx }) => await ctx.app.credentials.create(input.note)),
  "credentials.list": hostProcedure
    .input(z.void())
    .output(z.object({ credentials: z.array(credentialRowSchema) }))
    .query(async ({ ctx }) => ({ credentials: await ctx.app.credentials.list() })),
  "credentials.revoke": hostProcedure
    .input(z.object({ credential_id: z.string() }))
    .output(z.object({ credential: credentialRowSchema }))
    .mutation(async ({ input, ctx }) => {
      const revoked = await ctx.app.credentials.revoke(input.credential_id);
      if (revoked === undefined) {
        throw new HostError(
          "credential-missing",
          ctx.app.translator.t('The store has no credential with id "{credential_id}"', {
            credential_id: input.credential_id,
          }),
          { entity: "credential", credential_id: input.credential_id },
        );
      }
      return { credential: revoked.credential };
    }),
} as const satisfies HostRoutes;
