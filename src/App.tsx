import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { useCallback, useEffect, useState } from "react";
import { CommandPalette } from "./components/shell/CommandPalette";
import { Sidebar } from "./components/shell/Sidebar";
import { TitleBar } from "./components/shell/TitleBar";
import "./components/shell/shell.css";
import { ToastProvider } from "./components/ui";
import { LibraryProvider } from "./lib/library";
import { pageVariants } from "./lib/motion";
import { routeById, type RouteId } from "./lib/routes";
import { ThemeProvider } from "./lib/theme";
import { ComingSoon } from "./pages/ComingSoon";
import { Dashboard } from "./pages/Dashboard";
import { LibraryView } from "./pages/LibraryView";
import { Backups } from "./pages/Backups";
import { Duplicates } from "./pages/Duplicates";
import { DeadLinks } from "./pages/DeadLinks";
import { LinkCheckProvider } from "./lib/linkcheck";
import { ChangesBar } from "./components/shell/ChangesBar";
import { ErrorBoundary } from "./components/shell/ErrorBoundary";
import { UpdateNotifier } from "./components/update/UpdateNotifier";
import { UpdaterProvider } from "./lib/updater";
import "./pages/duplicates.css";
import { Settings } from "./pages/Settings";
import { Sync } from "./pages/Sync";
import { Rename } from "./pages/Rename";
import { Organize } from "./pages/Organize";
import { SuggestionsProvider } from "./lib/suggestions";
import "./pages/pages.css";

export default function App() {
  const [route, setRoute] = useState<RouteId>("home");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const r = routeById[route];
  const full = route === "library";

  const navigate = useCallback((id: RouteId) => setRoute(id), []);
  const openSettings = useCallback(() => setRoute("settings"), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPaletteOpen((o) => !o); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <ThemeProvider>
      {/* "user" = szanuj systemowe „Efekty animacji” w Windows */}
      <MotionConfig reducedMotion="user">
        <ToastProvider>
          <LibraryProvider>
          <LinkCheckProvider>
          <UpdaterProvider>
          <SuggestionsProvider>
            <UpdateNotifier onOpen={openSettings} />
            <div className="app">
              <TitleBar onSearch={() => setPaletteOpen(true)} />
              <Sidebar current={route} onNavigate={navigate} />
              <main className="content">
                <div className="content__scroll" style={full ? { overflow: "hidden" } : undefined}>
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div key={route} className={`page ${full ? "page--full" : ""}`} variants={pageVariants} initial="initial" animate="animate" exit="exit">
                      {route !== "home" && (
                        <header className="page__header">
                          <div>
                            <h1 className="page__title">{r.label}</h1>
                            <p className="page__subtitle">{r.description}</p>
                          </div>
                        </header>
                      )}
                      <ErrorBoundary key={route}>
                      {route === "home" && <Dashboard onNavigate={navigate} />}
                      {route === "library" && <LibraryView />}
                      {route === "settings" && <Settings />}
                      {route === "backups" && <Backups />}
                      {route === "duplicates" && <Duplicates />}
                      {route === "deadlinks" && <DeadLinks />}
                      {route === "sync" && <Sync onNavigate={navigate} />}
                      {route === "rename" && <Rename onNavigate={navigate} />}
                      {route === "organize" && <Organize onNavigate={navigate} />}
                      {r.phase && <ComingSoon route={r} />}
                      </ErrorBoundary>
                    </motion.div>
                  </AnimatePresence>
                </div>
                <ChangesBar onSync={() => navigate("sync")} />
              </main>
            </div>
            <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} onNavigate={navigate} />
          </SuggestionsProvider>
          </UpdaterProvider>
          </LinkCheckProvider>
          </LibraryProvider>
        </ToastProvider>
      </MotionConfig>
    </ThemeProvider>
  );
}
