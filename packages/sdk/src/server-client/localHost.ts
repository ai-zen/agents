import type { Paths } from "../app/App.js";
import { localToken } from "../plugins/credentials/local.js";
import { isProcessAlive, readHostFile, type HostFileInfo } from "./hostFile.js";

export type LocalHostLookup =
  | { readonly ok: true; readonly info: HostFileInfo; readonly token: string }
  | { readonly ok: false; readonly problem: "unreadable"; readonly cause: unknown }
  | { readonly ok: false; readonly problem: "missing" }
  | { readonly ok: false; readonly problem: "dead"; readonly info: HostFileInfo }
  | { readonly ok: false; readonly problem: "no-token"; readonly info: HostFileInfo };

export function localHostOf(paths: Paths, givenToken?: string): LocalHostLookup {
  let info: HostFileInfo | undefined;
  try {
    info = readHostFile(paths.hostFile);
  } catch (cause) {
    return { ok: false, problem: "unreadable", cause };
  }
  if (info === undefined) return { ok: false, problem: "missing" };
  if (!isProcessAlive(info.pid)) return { ok: false, problem: "dead", info };

  const token = givenToken ?? localToken(paths.tokenFile);
  if (token === "") return { ok: false, problem: "no-token", info };
  return { ok: true, info, token };
}
