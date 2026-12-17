import { ArchiveRestore, BookMarked, Copy, FolderTree, LayoutDashboard, Link2Off, PenLine, RefreshCcw, Settings, type LucideIcon } from "lucide-react";

export type RouteId = "home" | "library" | "duplicates" | "deadlinks" | "organize" | "rename" | "sync" | "backups" | "settings";

export interface Route {
  id: RouteId;
  label: string;
  icon: LucideIcon;
  section?: string;
  phase?: number;
  description: string;
}

export const routes: Route[] = [
  { id: "home", label: "Przegląd", icon: LayoutDashboard, description: "Stan Twoich zakładek w jednym miejscu" },
  { id: "library", label: "Biblioteka", icon: BookMarked, description: "Wszystkie zakładki ze wszystkich przeglądarek, w jednym drzewie" },
  { id: "duplicates", label: "Duplikaty", icon: Copy, section: "Porządki", phase: 2, description: "Te same strony zapisane wiele razy – scal je jednym kliknięciem" },
  { id: "deadlinks", label: "Martwe linki", icon: Link2Off, section: "Porządki", phase: 3, description: "Strony, które przestały działać lub się przeniosły" },
  { id: "organize", label: "Reorganizacja", icon: FolderTree, section: "Porządki", phase: 6, description: "Propozycje folderów pogrupowanych według tematu" },
  { id: "rename", label: "Nazwy", icon: PenLine, section: "Porządki", phase: 6, description: "Krótkie, czytelne nazwy mówiące, czym jest strona" },
  { id: "sync", label: "Synchronizacja", icon: RefreshCcw, section: "Zapis", phase: 4, description: "Bezpieczny zapis zmian do przeglądarek, z kopią zapasową" },
  { id: "backups", label: "Kopie zapasowe", icon: ArchiveRestore, section: "Zapis", description: "Kopie zakładek robione przed każdą zmianą – przywrócisz je jednym kliknięciem" },
  { id: "settings", label: "Ustawienia", icon: Settings, description: "Wygląd, przeglądarki i aktualizacje" },
];

export const routeById = Object.fromEntries(routes.map((r) => [r.id, r])) as Record<RouteId, Route>;
