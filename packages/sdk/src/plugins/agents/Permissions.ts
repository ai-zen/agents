import { z } from "zod";

import { asArray, asRecord } from "../../app/document.js";
import type { Log } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";

export const dimensionSchema = z.enum(["tools", "skills", "mcps"]);

export type Dimension = z.infer<typeof dimensionSchema>;

export type PermissionNames = Readonly<Record<Dimension, readonly string[]>>;

export type DimensionRule =
  { readonly allow: readonly string[] } | { readonly deny: readonly string[] };

export type Permissions = Readonly<Record<Dimension, DimensionRule>>;

const DIMENSIONS = dimensionSchema.options;

export const DENY_ALL: Permissions = {
  tools: { allow: [] },
  skills: { allow: [] },
  mcps: { allow: [] },
};

function listed(names: readonly string[], name: string): boolean {
  return names.includes("*") || names.includes(name);
}

export function verdictOf(
  permissions: Permissions,
  dimension: Dimension,
  name: string,
): "not-allowed" | "denied" | undefined {
  const rule = permissions[dimension] ?? DENY_ALL[dimension];
  if ("allow" in rule) {
    return listed(rule.allow, name) ? undefined : "not-allowed";
  }
  return listed(rule.deny, name) ? "denied" : undefined;
}

export function permissionsIn(
  value: unknown,
  where: string,
  log: Log,
  t: Translator = passThrough,
): Permissions {
  const given = asRecord(value);
  const topAllow = given.allow === undefined ? undefined : asRecord(given.allow);
  const topDeny = given.deny === undefined ? undefined : asRecord(given.deny);

  if (topAllow !== undefined && topDeny !== undefined) {
    log.warn(
      t(
        'Cannot read the permissions of "{where}": allow and deny are both present at the top level, nothing is allowed',
        { where },
      ),
    );
    return DENY_ALL;
  }

  const rules = {} as Record<Dimension, DimensionRule>;
  let cells = 0;

  for (const dimension of DIMENSIONS) {
    const cell = given[dimension];
    if (cell !== undefined) {
      cells += 1;
      const raw = asRecord(cell);
      const allow = raw.allow === undefined ? undefined : namesIn(raw.allow);
      const deny = raw.deny === undefined ? undefined : namesIn(raw.deny);
      if ((allow === undefined) === (deny === undefined)) {
        log.warn(
          t(
            'Cannot read permissions.{dimension} of "{where}": exactly one of { allow } or { deny } is required, nothing is allowed in that dimension',
            { where, dimension },
          ),
        );
        rules[dimension] = { allow: [] };
      } else if (allow !== undefined) {
        rules[dimension] = { allow };
      } else {
        rules[dimension] = { deny: deny === undefined ? [] : deny };
      }
      continue;
    }

    if (topAllow !== undefined) {
      rules[dimension] = { allow: namesIn(topAllow[dimension]) };
    } else if (topDeny !== undefined) {
      rules[dimension] = { deny: namesIn(topDeny[dimension]) };
    } else {
      rules[dimension] = { allow: [] };
    }
  }

  if (cells === 0 && topAllow === undefined && topDeny === undefined && value !== undefined) {
    log.warn(
      t(
        'Cannot read the permissions of "{where}": neither a cell per dimension nor a top-level allow/deny, nothing is allowed',
        {
          where,
        },
      ),
    );
  }
  return rules;
}

function namesIn(value: unknown): readonly string[] {
  return asArray(value).filter((name): name is string => typeof name === "string" && name !== "");
}
