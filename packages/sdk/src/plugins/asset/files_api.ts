import type { EndpointRow } from "../models/records.js";
import type { Fetch } from "../../app/ports.js";
import { wireHeadersOf } from "../models/wireHeaders.js";
import { clipText, describe } from "../../app/document.js";
import { passThrough, type Translator } from "../../app/translator/index.js";

const FILE_ID = /"id"\s*:\s*"([^"]+)"/;

export type FileUpload =
  | { readonly ok: true; readonly fileId: string }
  | { readonly ok: false; readonly status: number | undefined; readonly message: string };

export async function uploadFile(
  endpoint: EndpointRow,
  file: { readonly bytes: Uint8Array; readonly mime: string; readonly name: string },

  options: { readonly fetch: Fetch; readonly provider_session_id?: string },
  t: Translator = passThrough,
): Promise<FileUpload> {
  const url = `${endpoint.base_url}/files`;
  const form = new FormData();
  form.set("purpose", "user_data");

  form.set("file", new Blob([new Uint8Array(file.bytes)], { type: file.mime }), file.name);

  const headers = wireHeadersOf({
    api_key: endpoint.api_key,
    headers: endpoint.headers,
    ...(endpoint.provider_session_header === undefined
      ? {}
      : { provider_session_header: endpoint.provider_session_header }),
    ...(options.provider_session_id === undefined
      ? {}
      : { provider_session_id: options.provider_session_id }),
  });

  delete headers["content-type"];

  let response: Response;
  try {
    response = await options.fetch(url, { method: "POST", headers, body: form });
  } catch (cause) {
    return {
      ok: false,
      status: undefined,
      message: t('Could not upload to "{url}": cannot reach the endpoint ({why})', {
        url,
        why: describe(cause),
      }),
    };
  }
  if (!response.ok) {
    const said = await response.text().catch(() => "");
    const body = clipText(said, undefined, true);
    return {
      ok: false,
      status: response.status,
      message:
        body === ""
          ? t('Could not upload to "{url}": the endpoint answered HTTP {status} {text}', {
              url,
              status: response.status,
              text: response.statusText,
            })
          : t('Could not upload to "{url}": the endpoint answered HTTP {status} {text}: {body}', {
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
      message: t(
        'Could not read a file id from the response of "{url}": the response body was "{body}"',
        {
          url,
          body: clipText(text, undefined, true),
        },
      ),
    };
  }
  return { ok: true, fileId: found[1] as string };
}
