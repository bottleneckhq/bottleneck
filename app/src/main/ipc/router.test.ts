import { API_VERSION_HEADER, CLIENT_VERSION_HEADER } from "#api";
import { uuidv7 } from "#schema";
import { describe, expect, test } from "vitest";

import { ApiError, handleInvoke, type Handlers } from "./router.js";

const headers = { [API_VERSION_HEADER]: "1", [CLIENT_VERSION_HEADER]: "0.0.0" };
const request = (operation: string, input: unknown = {}) => ({ operation, input, headers });

const handlers: Handlers = {
  "meta.versions": () => ({ apiVersion: 1, minSupportedVersion: "0.0.0", latestVersion: "0.0.0" }),
  "projects.get": ({ id }) => {
    throw new ApiError("not_found", `Project ${id} not found`);
  },
  "projects.list": () => ({ projects: [{ id: "not-a-uuid" }] }) as never,
};

const code = async (req: unknown, trusted = true) => {
  const result = await handleInvoke(handlers, req, trusted);
  return result.ok ? "ok" : result.error.code;
};

describe("handleInvoke", () => {
  test("answers a valid call", async () => {
    await expect(handleInvoke(handlers, request("meta.versions"), true)).resolves.toEqual({
      ok: true,
      data: { apiVersion: 1, minSupportedVersion: "0.0.0", latestVersion: "0.0.0" },
    });
  });

  test("rejects untrusted senders before anything else", async () => {
    expect(await code(request("meta.versions"), false)).toBe("forbidden");
  });

  test("rejects malformed requests and other API versions", async () => {
    expect(await code("meta.versions")).toBe("invalid_request");
    expect(
      await code({
        ...request("meta.versions"),
        headers: { ...headers, [API_VERSION_HEADER]: "2" },
      }),
    ).toBe("unsupported_version");
  });

  test("rejects unknown and unimplemented operations", async () => {
    expect(await code(request("tasks.explode"))).toBe("unknown_operation");
    expect(await code(request("constructor"))).toBe("unknown_operation");
    expect(await code(request("tasks.list"))).toBe("not_implemented");
  });

  test("validates input and output against the contract", async () => {
    expect(await code(request("projects.get", { id: "nope" }))).toBe("invalid_input");
    expect(await code(request("projects.list"))).toBe("invalid_output");
  });

  test("passes a handler's ApiError code through", async () => {
    expect(await code(request("projects.get", { id: uuidv7() }))).toBe("not_found");
  });

  test.each([
    null,
    [],
    { [API_VERSION_HEADER]: "1" },
    { ...headers, [CLIENT_VERSION_HEADER]: 1 },
    { ...headers, [CLIENT_VERSION_HEADER]: " " },
  ])("rejects malformed headers: %j", async (value) => {
    expect(await code({ ...request("meta.versions"), headers: value })).toBe("invalid_request");
  });

  test("does not call a handler for invalid input", async () => {
    let calls = 0;
    const result = await handleInvoke(
      {
        "projects.get": () => {
          calls++;
          throw new Error("Should not be called");
        },
      },
      request("projects.get", { id: "invalid" }),
      true,
    );
    expect(result.ok).toBe(false);
    expect(calls).toBe(0);
  });

  test("does not expose internal exceptions or invalid output contents", async () => {
    const failing: Handlers = {
      "projects.list": () => {
        throw new Error("SQL failed at /private/user/bottleneck.db");
      },
    };
    expect(await handleInvoke(failing, request("projects.list"), true)).toEqual({
      ok: false,
      error: { code: "internal", message: "The operation failed" },
    });
    expect(await handleInvoke(handlers, request("projects.list"), true)).toEqual({
      ok: false,
      error: { code: "invalid_output", message: "Operation returned an invalid result" },
    });
  });
});
