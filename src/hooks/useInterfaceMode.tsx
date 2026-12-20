import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

export type InterfaceMode = "simple" | "advanced";
export const INTERFACE_MODE_KEY = "societyer:interface-mode";

function readMode(): InterfaceMode {
  try {
    return localStorage.getItem(INTERFACE_MODE_KEY) === "advanced" ? "advanced" : "simple";
  } catch {
    return "simple";
  }
}

// The workspace opts in. Public pages, print views and embedded forms outside
// the app shell keep their full context and never depend on a local preference.
const Mode = createContext<InterfaceMode>("advanced");
const ChangeMode = createContext<(mode: InterfaceMode) => void>(() => {});

export function InterfaceModeProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState(readMode);
  const change = useCallback((next: InterfaceMode) => {
    setMode(next);
    try {
      localStorage.setItem(INTERFACE_MODE_KEY, next);
    } catch {
      // Storage is optional. The choice still applies until the tab closes.
    }
  }, []);

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === INTERFACE_MODE_KEY || event.key === null) setMode(readMode());
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  return <ChangeMode.Provider value={change}>
    <Mode.Provider value={mode}>{children}</Mode.Provider>
  </ChangeMode.Provider>;
}

export function useInterfaceMode() {
  return useContext(Mode);
}

export function useSetInterfaceMode() {
  return useContext(ChangeMode);
}
