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
    log.warn(t("无法读取「{where}」的权限：顶层同时写了 allow 与 deny，改为全部不允许", { where }));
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
            "无法读取「{where}」的 permissions.{dimension}：{ allow } 与 { deny } 中必须恰好写一个，因此该维度改为全部不允许",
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
        "无法读取「{where}」的权限：既没有逐维度的单元格，也没有顶层的 allow/deny，改为全部不允许",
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
