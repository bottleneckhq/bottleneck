import type { AgentProvider } from "#schema";
import { useEffect, useState } from "react";
import { cachedCatalog, loadCatalog } from "./agent-catalog";
import { errorMessage } from "./task-display";

export function useAgentCatalog(provider: AgentProvider) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState({ provider, loading: true, error: "" });
  useEffect(() => {
    let active = true;
    setState({ provider, loading: true, error: "" });
    void loadCatalog(provider).then(
      () => {
        if (active) setState({ provider, loading: false, error: "" });
      },
      (error: unknown) => {
        if (active) setState({ provider, loading: false, error: errorMessage(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [provider, revision]);
  return {
    catalog: cachedCatalog(provider),
    loading: state.provider !== provider || state.loading,
    error: state.provider === provider ? state.error : "",
    refresh: () => setRevision((value) => value + 1),
  };
}

export type AgentDiscovery = ReturnType<typeof useAgentCatalog>;

/**
 * A provider's catalog, loaded once and then shared. Cards use this so a board
 * of tasks doesn't restart the CLI on every mount. `null` loads nothing.
 */
export function useCachedAgentCatalog(provider: AgentProvider | null) {
  const [, setLoaded] = useState(0);
  useEffect(() => {
    if (!provider || cachedCatalog(provider)) return;
    let active = true;
    void loadCatalog(provider).then(
      () => {
        if (active) setLoaded((value) => value + 1);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [provider]);
  return provider ? cachedCatalog(provider) : undefined;
}
