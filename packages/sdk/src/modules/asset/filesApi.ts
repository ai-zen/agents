import type { ConfigEndpoint } from "../config/Config.js";
import type { Fetch } from "../../app/ports.js";
import { wireHeadersOf } from "../models/wireHeaders.js";
import { describe } from "../../app/document.js";

const FILE_ID = /"id"\s*:\s*"([^"]+)"/;

export type FileUpload =
  | { readonly ok: true; readonly fileId: string }
  | { readonly ok: false; readonly status: number | undefined; readonly message: string };

export async function uploadFile(
  endpoint: ConfigEndpoint,
  file: { readonly bytes: Uint8Array; readonly mime: string; readonly name: string },

  options: { readonly fetch: Fetch; readonly providerSessionId?: string },
): Promise<FileUpload> {
  const url = `${endpoint.baseUrl}/files`;
  const form = new FormData();
  form.set("purpose", "user_data");

  form.set("file", new Blob([new Uint8Array(file.bytes)], { type: file.mime }), file.name);

  const headers = wireHeadersOf({
    apiKey: endpoint.apiKey,
    headers: endpoint.headers,
    ...(endpoint.providerSessionHeader === undefined
      ? {}
      : { providerSessionHeader: endpoint.providerSessionHeader }),
    ...(options.providerSessionId === undefined
      ? {}
      : { providerSessionId: options.providerSessionId }),
  });

  delete headers["content-type"];

  let response: Response;
  try {
    response = await options.fetch(url, { method: "POST", headers, body: form });
  } catch (cause) {
    return {
      ok: false,
      status: undefined,
      message: `传不进「${url}」：连不上端点（${describe(cause)}）`,
    };
  }
  if (!response.ok) {

    const said = await response.text().catch(() => "");
    const detail = said.trim() === "" ? "" : `：${clip(said)}`;
    return {
      ok: false,
      status: response.status,
      message: `传不进「${url}」：端点回了 HTTP ${response.status} ${response.statusText}${detail}`,
    };
  }

  const text = await response.text();
  const found = FILE_ID.exec(text);
  if (found === null) {
    return {
      ok: false,
      status: response.status,
      message: `读不出「${url}」回话里的 file id：它回的是「${clip(text)}」`,
    };
  }
  return { ok: true, fileId: found[1] as string };
}

function clip(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= 300 ? oneLine : `${oneLine.slice(0, 300)}…`;
}
