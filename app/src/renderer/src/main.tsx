import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { copyReferences } from "./board/copy-references";
import "./tokens.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

document.addEventListener("copy", copyReferences);

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
