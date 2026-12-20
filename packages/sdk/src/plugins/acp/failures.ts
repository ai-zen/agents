import { RequestError } from "@agentclientprotocol/sdk/experimental/v2";

const INVALID_PARAMS = -32602;
const RESOURCE_NOT_FOUND = -32002;
const INTERNAL_ERROR = -32603;

const CODE_OF_CATEGORY: Readonly<Record<string, number>> = {
  "invalid-params": INVALID_PARAMS,
  "not-found": RESOURCE_NOT_FOUND,
  unsupported: -32601,
  cancelled: -32800,
  auth: -32000,
  busy: INVALID_PARAMS,
  internal: INTERNAL_ERROR,
};

function codeOfCategory(category: string | undefined): number {
  return category === undefined ? INTERNAL_ERROR : (CODE_OF_CATEGORY[category] ?? INTERNAL_ERROR);
}

export function invalidParams(message: string): RequestError {
  return new RequestError(INVALID_PARAMS, message);
}

export function failureOfCategory(
  category: string | undefined,
  message: string,
  sessionId: string | undefined,
): RequestError {
  const code = codeOfCategory(category);
  const data = code === RESOURCE_NOT_FOUND && sessionId !== undefined ? { sessionId } : undefined;
  return new RequestError(code, message, data);
}

export interface RpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data: { readonly code: string };
}

export function rpcErrorOf(code: string, message: string): RpcErrorObject {
  return { code: codeOfCategory(code), message, data: { code } };
}
