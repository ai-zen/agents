import { CLIENT_USER_AGENT } from "../../app/version.js";

export interface WireHeaderOptions {

  readonly apiKey: string;

  readonly headers?: Readonly<Record<string, string>>;

  readonly providerSessionHeader?: string;

  readonly providerSessionId?: string;
}

export function wireHeadersOf(options: WireHeaderOptions): Record<string, string> {
  const headers: Record<string, string> = {

    "user-agent": CLIENT_USER_AGENT,
    "content-type": "application/json",
    authorization: `Bearer ${options.apiKey}`,
  };
  if (options.providerSessionHeader !== undefined && options.providerSessionId !== undefined) {
    headers[options.providerSessionHeader] = options.providerSessionId;
  }
  return { ...headers, ...(options.headers ?? {}) };
}
