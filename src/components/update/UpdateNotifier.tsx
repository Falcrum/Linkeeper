import { useEffect, useRef } from "react";
import { useToast } from "../ui";
import { useUpdater } from "../../lib/updater";

/** Gdy sprawdzenie w tle znajdzie nową wersję – jedno dyskretne powiadomienie na wersję. */
export function UpdateNotifier({ onOpen }: { onOpen: () => void }) {
  const { status, version } = useUpdater();
  const toast = useToast();
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (status === "available" && version && shown.current !== version) {
      shown.current = version;
      toast.show({ text: `Dostępna nowa wersja ${version}`, actionLabel: "Zobacz", onAction: onOpen });
    }
  }, [status, version, toast, onOpen]);
  return null;
}
