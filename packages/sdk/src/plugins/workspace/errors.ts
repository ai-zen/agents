import { HostError } from "../../app/errors.js";

export function workspaceMissing(
  id: string,
  t: (text: string, params?: Record<string, string | number>) => string,
  message: string,
): HostError {
  return new HostError("workspace-missing", t(message, { workspace_id: id }), {
    entity: "workspace",
    workspace_id: id,
  });
}
