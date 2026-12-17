import { createContext, useContext, useEffect, useState } from "react";
import { appWindow } from "./tauri";

export type ThemePref = "system" | "light" | "dark";
type Resolved = "light" | "dark";

const KEY = "zk.theme";
const Ctx = createContext<{ pref: ThemePref; resolved: Resolved; setPref: (p: ThemePref) => void } | null>(null);

const media = () => window.matchMedia("(prefers-color-scheme: dark)");

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [pref, setPref] = useState<ThemePref>(() => (localStorage.getItem(KEY) as ThemePref) || "system");
  const [systemDark, setSystemDark] = useState(() => media().matches);

  useEffect(() => {
    const m = media();
    const h = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    m.addEventListener("change", h);
    return () => m.removeEventListener("change", h);
  }, []);

  const resolved: Resolved = pref === "system" ? (systemDark ? "dark" : "light") : pref;

  useEffect(() => {
    localStorage.setItem(KEY, pref);
    document.documentElement.dataset.theme = resolved;
    // Materiał Mica i natywny cień muszą wiedzieć, jaki jest motyw.
    appWindow.setTheme(pref === "system" ? null : pref);
  }, [pref, resolved]);

  return <Ctx.Provider value={{ pref, resolved, setPref }}>{children}</Ctx.Provider>;
}

export function useTheme() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useTheme poza ThemeProvider");
  return v;
}
