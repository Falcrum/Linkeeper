import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { appWindow, isTauri } from "./lib/tauri";
import "./styles/global.css";

if (isTauri) document.documentElement.classList.add("mica");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Okno startuje ukryte (visible: false), żeby nie mignęło pustym tłem –
// pokazujemy je dopiero po pierwszym renderze.
requestAnimationFrame(() => appWindow.show());
