import { RequestError } from "@agentclientprotocol/sdk/experimental/v2";

import { HOST_ERROR_CODES, type HostErrorCategory, type HostErrorCode } from "../../app/errors.js";

const INVALID_PARAMS = -32602;
const RESOURCE_NOT_FOUND = -32002;
const INTERNAL_ERROR = -32603;

const CODE_OF_CATEGORY: Readonly<Record<HostErrorCategory, number>> = {
  "invalid-params": INVALID_PARAMS,
  "not-found": RESOURCE_NOT_FOUND,
  unsupported: -32601,
  unauthorized: -32000,
  busy: INVALID_PARAMS,
  internal: INTERNAL_ERROR,
};

function categoryOf(code: string): HostErrorCategory {
  return Object.prototype.hasOwnProperty.call(HOST_ERROR_CODES, code)
    ? HOST_ERROR_CODES[code as HostErrorCode]
    : "internal";
}

export function invalidParams(message: string): RequestError {
  return new RequestError(INVALID_PARAMS, message);
}

export function failureOfCategory(
  code: HostErrorCode | undefined,
  message: string,
  session_id: string | undefined,
): RequestError {
  const category = code === undefined ? "internal" : HOST_ERROR_CODES[code];
  const data: { code?: HostErrorCode; session_id?: string } = {};
  if (code !== undefined) data.code = code;
  if (category === "not-found" && session_id !== undefined) data.session_id = session_id;
  return new RequestError(
    CODE_OF_CATEGORY[category],
    message,
    Object.keys(data).length === 0 ? undefined : data,
  );
}

export interface RpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data: { readonly code: string };
}

export function rpcErrorOf(code: string, message: string): RpcErrorObject {
  return { code: CODE_OF_CATEGORY[categoryOf(code)], message, data: { code } };
}
