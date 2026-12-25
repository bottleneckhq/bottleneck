import {
  API_VERSION,
  API_VERSION_HEADER,
  CLIENT_VERSION_HEADER,
  operations,
  type OperationName,
  type Operations,
} from "#api";
import type { z } from "zod";

import type { InvokeErrorCode, InvokeResult } from "../../shared/ipc.js";

type Output<N extends OperationName> = z.input<Operations[N]["output"]>;

export type Handler<N extends OperationName> = (
  input: z.output<Operations[N]["input"]>,
) => Output<N> | Promise<Output<N>>;

/** Operations without a handler answer `not_implemented`. */
export type Handlers = { [N in OperationName]?: Handler<N> };

/** Thrown by a handler to return a specific error code instead of `internal`. */
export class ApiError extends Error {
  readonly code: InvokeErrorCode;

  constructor(code: InvokeErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Validates and runs one call. Kept free of Electron so it can be tested directly;
 * `register.ts` decides whether the sender is trusted.
 */
export async function handleInvoke(
  handlers: Handlers,
  request: unknown,
  trustedSender: boolean,
): Promise<InvokeResult> {
  if (!trustedSender)
    return fail("forbidden", "Calls are only accepted from Bottleneck's own window");
  if (!isRequest(request)) return fail("invalid_request", "Malformed request");
  const clientVersion = request.headers[CLIENT_VERSION_HEADER];
  if (typeof clientVersion !== "string" || clientVersion.trim().length === 0) {
    return fail("invalid_request", "Client version is required");
  }

  const version = request.headers[API_VERSION_HEADER];
  if (version !== String(API_VERSION)) {
    return fail("unsupported_version", `API version ${String(version)} is not supported`);
  }
  if (!Object.hasOwn(operations, request.operation)) {
    return fail("unknown_operation", `Unknown operation ${request.operation}`);
  }

  const name = request.operation as OperationName;
  const definition = operations[name];
  const handler = handlers[name] as ((input: unknown) => unknown) | undefined;
  if (!handler) return fail("not_implemented", `${name} is not implemented yet`);

  const input = definition.input.safeParse(request.input);
  if (!input.success) {
    // Zod's own message is a JSON dump; list every issue readably instead.
    const message = input.error.issues
      .map(({ path, message }) => (path.length ? `${path.join(".")}: ${message}` : message))
      .join("; ");
    return fail("invalid_input", message || "Invalid input");
  }

  try {
    const output = definition.output.safeParse(await handler(input.data));
    if (!output.success) return fail("invalid_output", "Operation returned an invalid result");
    return { ok: true, data: output.data };
  } catch (error) {
    if (error instanceof ApiError) return fail(error.code, error.message);
    return fail("internal", "The operation failed");
  }
}

function fail(code: InvokeErrorCode, message: string): InvokeResult {
  return { ok: false, error: { code, message } };
}

function isRequest(
  value: unknown,
): value is { operation: string; input: unknown; headers: Record<string, unknown> } {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate["operation"] === "string" &&
    typeof candidate["headers"] === "object" &&
    candidate["headers"] !== null &&
    !Array.isArray(candidate["headers"])
  );
}
