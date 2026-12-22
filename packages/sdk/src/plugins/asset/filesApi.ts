import type { ConfigEndpoint } from "../config/Config.js";
import type { Fetch } from "../../app/ports.js";
import { wireHeadersOf } from "../models/wireHeaders.js";
import { describe } from "../../app/document.js";
import { passThrough, type Translator } from "../../app/translator/index.js";

const FILE_ID = /"id"\s*:\s*"([^"]+)"/;

export type FileUpload =
  | { readonly ok: true; readonly fileId: string }
  | { readonly ok: false; readonly status: number | undefined; readonly message: string };

export async function uploadFile(
  endpoint: ConfigEndpoint,
  file: { readonly bytes: Uint8Array; readonly mime: string; readonly name: string },

  options: { readonly fetch: Fetch; readonly providerSessionId?: string },
  t: Translator = passThrough,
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
      message: t("无法上传到「{url}」：无法连接端点（{why}）", { url, why: describe(cause) }),
    };
  }
  if (!response.ok) {
    const said = await response.text().catch(() => "");
    const body = clip(said);
    return {
      ok: false,
      status: response.status,
      message:
        body === ""
          ? t("无法上传到「{url}」：端点返回 HTTP {status} {text}", {
              url,
              status: response.status,
              text: response.statusText,
            })
          : t("无法上传到「{url}」：端点返回 HTTP {status} {text}：{body}", {
              url,
              status: response.status,
              text: response.statusText,
              body,
            }),
    };
  }

  const text = await response.text();
  const found = FILE_ID.exec(text);
  if (found === null) {
    return {
      ok: false,
      status: response.status,
      message: t("无法从「{url}」的响应中读取 file id：响应内容为「{body}」", {
        url,
        body: clip(text),
      }),
    };
  }
  return { ok: true, fileId: found[1] as string };
}

function clip(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= 300 ? oneLine : `${oneLine.slice(0, 300)}…`;
}
