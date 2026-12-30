import { createContext, useContext } from "react";

import { initialVisibility } from "../../../shared/agent-visibility.js";

export * from "../../../shared/agent-visibility.js";

export const AgentVisibilityContext = createContext(initialVisibility);
export const useAgentVisibility = () => useContext(AgentVisibilityContext);
