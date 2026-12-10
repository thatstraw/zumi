import { useEffect } from "react";
import { useApp } from "@/store/app";
import { AppShell } from "@/components/layout/AppShell";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Dashboard } from "@/features/dashboard/Dashboard";
import { InterfacesPage } from "@/features/interfaces/InterfacesPage";
import { TestsPage } from "@/features/tests/TestsPage";
import { SessionsPage } from "@/features/sessions/SessionsPage";
import { SettingsPage } from "@/features/settings/SettingsPage";

export default function App() {
  const init = useApp((s) => s.init);
  const page = useApp((s) => s.page);
  const ready = useApp((s) => s.ready);
  useEffect(() => {
    init();
  }, [init]);

  return (
    <TooltipProvider>
      <AppShell>
        {!ready ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Discovering interfaces…</div>
        ) : page === "dashboard" ? (
          <Dashboard />
        ) : page === "interfaces" ? (
          <InterfacesPage />
        ) : page === "tests" ? (
          <TestsPage />
        ) : page === "sessions" ? (
          <SessionsPage />
        ) : (
          <SettingsPage />
        )}
      </AppShell>
    </TooltipProvider>
  );
}
