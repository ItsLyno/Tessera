import { lazy, Suspense, useEffect, type ComponentType } from "react";
import { useShallow } from "zustand/react/shallow";
import { useAccentTheme } from "./accent";
import { api } from "./api";
import { BackgroundLayer } from "./background";
import { DragGhost } from "./components/DragGhost";
import { GameRunning } from "./components/GameRunning";
import { InstallDialog } from "./components/InstallDialog";
import { Sidebar } from "./components/Sidebar";
import { Toaster } from "./components/Toaster";
import { Topbar } from "./components/Topbar";
import { highlightDropLine, resolveDropSpot } from "./dropZone";
import { Mods } from "./pages/Mods";
import { checkDue, primaryAction, useApp, type Page } from "./store";
import { useApplyWindowGlass } from "./windowGlass";

const Onboarding = lazy(() => import("./components/onboarding/Onboarding").then((m) => ({ default: m.Onboarding })));
const InstallWizard = lazy(() => import("./components/wizard/Wizard").then((m) => ({ default: m.InstallWizard })));
const FomodWizard = lazy(() => import("./components/FomodWizard").then((m) => ({ default: m.FomodWizard })));
const RootPicker = lazy(() => import("./components/RootPicker").then((m) => ({ default: m.RootPicker })));
const Builds = lazy(() => import("./pages/Builds").then((m) => ({ default: m.Builds })));
const Catalog = lazy(() => import("./pages/Catalog").then((m) => ({ default: m.Catalog })));
const Release = lazy(() => import("./pages/Release").then((m) => ({ default: m.Release })));
const Settings = lazy(() => import("./pages/Settings").then((m) => ({ default: m.Settings })));

const STATUS_POLL_MS = 3000;
const CHECK_TICK_MS = 10 * 60_000;

function checkIfDue() {
  const { settings, lastCheck, checkUpdates } = useApp.getState();
  if (settings && checkDue(settings.updateCheckHours, lastCheck)) void checkUpdates();
}

const pages: Record<Page, ComponentType> = {
  mods: Mods,
  catalog: Catalog,
  builds: Builds,
  release: Release,
};

export default function App() {
  const {
    page,
    fomodJob,
    settingsOpen,
    setFomodJob,
    rootJob,
    setRootJob,
    status,
    build,
    progress,
    settings,
    onboardingOpen,
    tourSeen,
    closeOnboarding,
    setPage,
    startUpdate,
    wizardOpen,
  } = useApp(
    useShallow((s) => ({
      page: s.page,
      fomodJob: s.fomodJob,
      settingsOpen: s.settingsOpen,
      setFomodJob: s.setFomodJob,
      rootJob: s.rootJob,
      setRootJob: s.setRootJob,
      status: s.status,
      build: s.build,
      progress: s.progress,
      settings: s.settings,
      onboardingOpen: s.onboardingOpen,
      tourSeen: s.tourSeen,
      closeOnboarding: s.closeOnboarding,
      setPage: s.setPage,
      startUpdate: s.startUpdate,
      wizardOpen: s.wizard !== null,
    })),
  );
  // First start without any MO2 instance, a player updating from a launcher before the tour, or re-opened from
  // Settings. A game without an instance shows its own setup in place of the mod list.
  const firstRun = primaryAction(status, build, !!progress, settings) === "setup" && settings?.instances.length === 0;
  const showOnboarding = onboardingOpen || firstRun || (!!settings && !tourSeen);
  const PageView = pages[page];
  useAccentTheme();
  useApplyWindowGlass();

  useEffect(() => {
    const {
      refreshStatus,
      refreshBuild,
      checkLauncherUpdate,
      onUpdateEvent,
      onUpdateFinished,
      onVerifyEvent,
      onAuthorEvent,
      onBackupEvent,
      onBackupFinished,
      refreshNexus,
      onNexusJob,
      refreshDownloads,
      refreshLocalMods,
    } = useApp.getState();
    void refreshBuild();
    void checkLauncherUpdate();
    void refreshNexus();
    void refreshStatus().then(() => {
      const { settings, lastCheck, refreshRequires } = useApp.getState();
      if (settings && checkDue(settings.updateCheckHours, lastCheck)) {
        void refreshRequires();
        const at = Date.now();
        useApp.setState({ lastCheck: at });
        try {
          localStorage.setItem("lyno.lastUpdateCheck", String(at));
        } catch {
        }
      }
    });
    void refreshDownloads();
    void api.nexusLimits().then((l) => l && useApp.setState({ nexusLimits: l }));
    const poll = setInterval(() => {
      if (!document.hidden) void refreshStatus();
    }, STATUS_POLL_MS);
    const onVisibility = () => {
      if (!document.hidden) void refreshStatus();
    };
    document.addEventListener("visibilitychange", onVisibility);
    const checks = setInterval(checkIfDue, CHECK_TICK_MS);
    const unlisten = api.onUpdate(onUpdateEvent, (f) => onUpdateFinished(f.ok, f.error));
    const unlistenVerify = api.onVerifyProgress(onVerifyEvent);
    const unlistenAuthor = api.onAuthorEvent(onAuthorEvent);
    const unlistenBackup = api.onBackup(onBackupEvent, onBackupFinished);
    const unlistenCovers = api.onCoversChanged(() => void useApp.getState().refreshGames());
    const takeLink = () =>
      void api.libraryTakeLink().then((link) => {
        if (link) useApp.setState({ libraryLink: link, page: "builds", settingsOpen: false });
      });
    takeLink();
    const unlistenLink = api.onLibraryLink(takeLink);
    const unlistenNexus = api.onNexus({
      job: onNexusJob,
      check: (p) => useApp.setState({ nexusChecking: p }),
      changed: () => {
        void refreshNexus();
        void refreshStatus();
        void refreshLocalMods();
      },
      link: () => {},
      limits: (l) => useApp.setState({ nexusLimits: l }),
      webQueue: (items) => useApp.setState({ nexusWebQueue: items }),
    });
    const unlistenDrop = api.onFileDrop({
      over: (at) => {
        const hit = resolveDropSpot(at.x, at.y);
        highlightDropLine(hit ? hit.lineY : null);
        const inside = hit !== null;
        if (useApp.getState().fileOver !== inside) useApp.setState({ fileOver: inside });
      },
      leave: () => {
        highlightDropLine(null);
        if (useApp.getState().fileOver) useApp.setState({ fileOver: false });
      },
      drop: (paths, at) => {
        const spot = resolveDropSpot(at.x, at.y);
        highlightDropLine(null);
        if (useApp.getState().fileOver) useApp.setState({ fileOver: false });
        for (const p of paths) void useApp.getState().installArchive(p, spot?.after ?? null);
        if (paths.length > 0) useApp.getState().setPage("mods");
      },
    });
    return () => {
      clearInterval(poll);
      clearInterval(checks);
      document.removeEventListener("visibilitychange", onVisibility);
      void unlisten.then((f) => f());
      void unlistenVerify.then((f) => f());
      void unlistenAuthor.then((f) => f());
      void unlistenLink.then((f) => f());
      void unlistenBackup.then((f) => f());
      void unlistenNexus.then((f) => f());
      void unlistenCovers.then((f) => f());
      void unlistenDrop.then((f) => f());
    };
  }, []);

  if (showOnboarding) {
    return (
      <Suspense fallback={null}>
        <Onboarding
          canClose={onboardingOpen && !firstRun && tourSeen}
          onClose={closeOnboarding}
          onFinish={(startBuildInstall) => {
            closeOnboarding();
            setPage("mods");
            if (startBuildInstall) void startUpdate();
          }}
        />
      </Suspense>
    );
  }

  return (
    <Toaster>
      <div className="flex h-full">
        <Sidebar />
        <div className="relative isolate flex min-w-0 flex-1 flex-col bg-bg">
          <BackgroundLayer fade className="absolute inset-x-0 top-0 -z-10 h-34 [mask-image:linear-gradient(to_bottom,#000_70%,transparent)]" />
          <Topbar />
          <main className={`relative min-h-0 flex-1 overflow-y-auto ${page === "mods" ? "" : "px-6 pt-5 pb-6"}`}>
            <Suspense fallback={null}>
              <PageView />
            </Suspense>
          </main>
        </div>
        <Suspense fallback={null}>
          {fomodJob !== null && <FomodWizard key={fomodJob} jobId={fomodJob} onClose={() => setFomodJob(null)} />}
          {rootJob !== null && <RootPicker key={rootJob} jobId={rootJob} onClose={() => setRootJob(null)} />}
          {settingsOpen && <Settings />}
          {wizardOpen && <InstallWizard />}
        </Suspense>
        <InstallDialog />
        <GameRunning />
        <DragGhost />
      </div>
    </Toaster>
  );
}
