import { z } from "zod";

export const credentialRowSchema = z.object({
  id: z.string(),

  digest: z.string(),

  note: z.string(),
  created_at: z.number(),

  revoked_at: z.number().nullable(),
});

export type CredentialRow = z.infer<typeof credentialRowSchema>;
