import { z } from "zod";

export const credentialRowSchema = z.object({
  id: z.string(),

  digest: z.string(),

  note: z.string(),
  createdAt: z.number(),

  revokedAt: z.number().nullable(),
});

export type CredentialRow = z.infer<typeof credentialRowSchema>;
