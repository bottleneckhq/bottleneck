import type { z } from "zod";

import { operations, type OperationName, type Operations } from "./operations.js";
import { API_VERSION, API_VERSION_HEADER, CLIENT_VERSION_HEADER } from "./version.js";

export interface ApiRequestHeaders {
  [API_VERSION_HEADER]: string;
  [CLIENT_VERSION_HEADER]: string;
}

export interface ApiRequest {
  operation: OperationName;
  input: unknown;
  headers: ApiRequestHeaders;
}

/** Host-provided IPC, HTTP, or in-process call. This package does not implement one. */
export type Transport = (request: ApiRequest) => Promise<unknown>;

export interface BottleneckClient {
  call<Name extends OperationName>(
    name: Name,
    input: z.input<Operations[Name]["input"]>,
  ): Promise<z.output<Operations[Name]["output"]>>;
}

export interface CreateClientOptions {
  transport: Transport;
  clientVersion: string;
}

export function createClient(options: CreateClientOptions): BottleneckClient {
  if (options.clientVersion.length === 0) {
    throw new Error("clientVersion is required");
  }

  const headers: ApiRequestHeaders = {
    [API_VERSION_HEADER]: String(API_VERSION),
    [CLIENT_VERSION_HEADER]: options.clientVersion,
  };

  return {
    async call<Name extends OperationName>(
      name: Name,
      input: z.input<Operations[Name]["input"]>,
    ): Promise<z.output<Operations[Name]["output"]>> {
      const definition = operations[name];
      const parsedInput = definition.input.parse(input);
      const raw = await options.transport({
        operation: name,
        input: parsedInput,
        headers,
      });
      // `operations[name]` is a union of every operation, so the parsed output
      // is a union too. The signature above is the single operation the caller named.
      return definition.output.parse(raw) as z.output<Operations[Name]["output"]>;
    },
  };
}
