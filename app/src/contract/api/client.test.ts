import { uuidv7 } from "#schema";
import { expect, test, vi } from "vitest";
import { ZodError } from "zod";

import { createClient } from "./client.js";
import { API_VERSION_HEADER, CLIENT_VERSION_HEADER } from "./version.js";
import type { ApiRequest } from "./index.js";

test("sends version headers and parses the output", async () => {
  const seen: unknown[] = [];
  const client = createClient({
    clientVersion: "0.0.0",
    transport: (request) => {
      seen.push(request);
      return Promise.resolve({ projects: [] });
    },
  });

  await expect(client.call("projects.list", {})).resolves.toEqual({ projects: [] });
  expect(seen).toEqual([
    {
      operation: "projects.list",
      input: {},
      headers: {
        [API_VERSION_HEADER]: "1",
        [CLIENT_VERSION_HEADER]: "0.0.0",
      },
    },
  ]);
});

test("rejects an output that does not match the contract", async () => {
  const client = createClient({
    clientVersion: "0.0.0",
    transport: () => Promise.resolve({ projects: [{ id: "nope" }] }),
  });

  await expect(client.call("projects.list", {})).rejects.toThrow();
});

test("rejects input that does not match the contract before calling the transport", async () => {
  let calls = 0;
  const client = createClient({
    clientVersion: "0.0.0",
    transport: () => {
      calls += 1;
      return Promise.resolve({});
    },
  });

  await expect(
    client.call("tasks.create", { projectId: uuidv7(1_700_000_000_000), title: "", body: "" }),
  ).rejects.toThrow();
  expect(calls).toBe(0);
});

test("creates a task with a provider, model, and effort level", async () => {
  const seen: unknown[] = [];
  const client = createClient({
    clientVersion: "0.0.0",
    transport: (request) => {
      seen.push(request.input);
      return Promise.reject(new Error("stop after recording the input"));
    },
  });
  const input = {
    projectId: uuidv7(1_700_000_000_000),
    title: "Fix the flaky test",
    body: "The sync test fails on CI about once a day.",
    provider: "grok",
    model: "grok-4.5",
    effortLevel: "high",
  } as const;

  await expect(client.call("tasks.create", input)).rejects.toThrow(/stop/);
  expect(seen).toEqual([input]);
});

test("requires a client version", () => {
  expect(() =>
    createClient({
      clientVersion: "",
      transport: () => Promise.resolve({}),
    }),
  ).toThrow(/clientVersion/);
});

test("parses input before transport and ignores unknown response fields", async () => {
  const transport = vi
    .fn<(request: ApiRequest) => Promise<unknown>>()
    .mockResolvedValue({ tasks: [], futureField: true });
  const client = createClient({ clientVersion: "0.2.0", transport });
  // A future caller may send extra fields, even though this version's TS type omits them.
  const input = { status: "queued" as const, futureFilter: true };
  await expect(client.call("tasks.list", input)).resolves.toEqual({ tasks: [] });
  expect(transport).toHaveBeenCalledExactlyOnceWith({
    operation: "tasks.list",
    input: { status: "queued" },
    headers: { [API_VERSION_HEADER]: "1", [CLIENT_VERSION_HEADER]: "0.2.0" },
  });
  expect(input.futureFilter).toBe(true);
});

test("sends null preferences explicitly without filling omitted defaults", async () => {
  const failure = new Error("record request only");
  const transport = vi.fn<(request: ApiRequest) => Promise<unknown>>().mockRejectedValue(failure);
  const client = createClient({ clientVersion: "0.2.0", transport });
  const input = { projectId: uuidv7(1), title: "Fix CI", body: "" };
  await expect(client.call("tasks.create", input)).rejects.toBe(failure);
  await expect(
    client.call("tasks.create", { ...input, provider: null, model: null, effortLevel: null }),
  ).rejects.toBe(failure);
  expect(transport.mock.calls.map(([request]) => request.input)).toEqual([
    input,
    { ...input, provider: null, model: null, effortLevel: null },
  ]);
});

test("preserves input validation errors and never calls transport", async () => {
  const transport = vi.fn<(request: ApiRequest) => Promise<unknown>>();
  const client = createClient({ clientVersion: "0.2.0", transport });
  const call = client.call("tasks.create", { projectId: uuidv7(1), title: "", body: "" });
  await expect(call).rejects.toBeInstanceOf(ZodError);
  await expect(call).rejects.toMatchObject({
    issues: expect.arrayContaining([expect.objectContaining({ path: ["title"] })]),
  });
  expect(transport).not.toHaveBeenCalled();
});

test("preserves output validation errors with the failing response path", async () => {
  const transport = vi
    .fn<(request: ApiRequest) => Promise<unknown>>()
    .mockResolvedValue({ projects: "invalid" });
  const client = createClient({ clientVersion: "0.2.0", transport });
  const call = client.call("projects.list", {});
  await expect(call).rejects.toBeInstanceOf(ZodError);
  await expect(call).rejects.toMatchObject({
    issues: expect.arrayContaining([expect.objectContaining({ path: ["projects"] })]),
  });
  expect(transport).toHaveBeenCalledTimes(1);
});

test.each(["reject", "throw"])(
  "propagates transport errors (%s) without retrying",
  async (mode) => {
    const failure = new Error("transport unavailable");
    const transport = vi.fn<(request: ApiRequest) => Promise<unknown>>().mockImplementation(() => {
      if (mode === "throw") throw failure;
      return Promise.reject(failure);
    });
    const client = createClient({ clientVersion: "0.2.0", transport });
    await expect(client.call("projects.list", {})).rejects.toBe(failure);
    expect(transport).toHaveBeenCalledTimes(1);
  },
);

test("routes successive operations and validates each response independently", async () => {
  const transport = vi
    .fn<(request: ApiRequest) => Promise<unknown>>()
    .mockResolvedValueOnce({ projects: [] })
    .mockResolvedValueOnce({ apiVersion: 1, minSupportedVersion: "0.1.0", latestVersion: "0.2.0" });
  const client = createClient({ clientVersion: "0.2.0", transport });
  await expect(client.call("projects.list", {})).resolves.toEqual({ projects: [] });
  await expect(client.call("meta.versions", {})).resolves.toEqual({
    apiVersion: 1,
    minSupportedVersion: "0.1.0",
    latestVersion: "0.2.0",
  });
  expect(transport.mock.calls.map(([request]) => request.operation)).toEqual([
    "projects.list",
    "meta.versions",
  ]);
  for (const [request] of transport.mock.calls) {
    expect(request.headers).toEqual({
      [API_VERSION_HEADER]: "1",
      [CLIENT_VERSION_HEADER]: "0.2.0",
    });
  }
});
