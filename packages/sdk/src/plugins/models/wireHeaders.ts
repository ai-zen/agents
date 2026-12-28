import { CLIENT_USER_AGENT } from "../../app/version.js";

export interface WireHeaderOptions {
  readonly api_key: string;

  readonly headers?: Readonly<Record<string, string>>;

  readonly provider_session_header?: string;

  readonly provider_session_id?: string;
}

export function wireHeadersOf(options: WireHeaderOptions): Record<string, string> {
  const headers: Record<string, string> = {
    "user-agent": CLIENT_USER_AGENT,
    "content-type": "application/json",
    authorization: `Bearer ${options.api_key}`,
  };
  if (options.provider_session_header !== undefined && options.provider_session_id !== undefined) {
    headers[options.provider_session_header] = options.provider_session_id;
  }
  return { ...headers, ...(options.headers ?? {}) };
}
