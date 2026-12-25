import { createClient } from "#api";

/** All renderer data operations use the public API over IPC. */
export const api = createClient({
  clientVersion: "0.0.0",
  transport: async (request) => {
    const result = await window.bottleneck.invoke(request);
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.data;
  },
});
