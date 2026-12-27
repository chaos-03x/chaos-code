import type {
  DesktopBridge,
  DesktopT3ImportMode,
  DesktopT3ImportProgress,
  DesktopT3ImportStatus,
} from "@t3tools/contracts/ipc";
import { msg, useGT } from "gt-react";
import { useEffect, useState, type ReactNode } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { formatBytes } from "../../lib/formatBytes";
import { Button, InlineButton } from "../ui/button";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsSection } from "./settingsLayout";

const DEFAULT_CHAOS_DATA_DIR = "~/.chaos-code/userdata";
const EXCLUDED_SENSITIVE_ITEMS = [
  "auth_*",
  "peer_environment_links",
  "environment-id",
  "secrets/",
] as const;
const ACTIVE_PHASES = new Set([
  "inspecting",
  "copying_database",
  "sanitizing_database",
  "copying_attachments",
  "copying_config",
]);

interface T3ImportBridge {
  readonly getT3ImportStatus: NonNullable<DesktopBridge["getT3ImportStatus"]>;
  readonly startT3Import: NonNullable<DesktopBridge["startT3Import"]>;
  readonly getT3ImportProgress: NonNullable<DesktopBridge["getT3ImportProgress"]>;
  readonly openChaosDataFolder: NonNullable<DesktopBridge["openChaosDataFolder"]>;
  readonly relaunchForT3Import: NonNullable<DesktopBridge["relaunchForT3Import"]>;
  readonly pickFolder: DesktopBridge["pickFolder"];
}

function getT3ImportBridge(): T3ImportBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = window.desktopBridge;
  if (
    bridge === undefined ||
    typeof bridge.getT3ImportStatus !== "function" ||
    typeof bridge.startT3Import !== "function" ||
    typeof bridge.getT3ImportProgress !== "function"
  ) {
    return null;
  }
  return bridge as T3ImportBridge;
}

function isActivePhase(phase: DesktopT3ImportProgress["phase"] | undefined): boolean {
  return phase !== undefined && ACTIVE_PHASES.has(phase);
}

function ImportInfoRow({
  title,
  description,
  control,
}: {
  readonly title: string;
  readonly description: ReactNode;
  readonly control?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-xl px-3 py-3 @min-[32rem]/settings-row:grid @min-[32rem]/settings-row:grid-cols-[minmax(0,1fr)_auto] @min-[32rem]/settings-row:items-center @min-[32rem]/settings-row:gap-8 sm:px-4">
      <div className="min-w-0 flex-1 space-y-1">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        <div className="space-y-1 text-xs leading-relaxed text-muted-foreground">{description}</div>
      </div>
      {control === undefined ? null : (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{control}</div>
      )}
    </div>
  );
}

export function ChaosDataImportCard({ mode }: { readonly mode: "welcome" | "settings" }) {
  const gt = useGT();
  const bridge = getT3ImportBridge();
  const supported = bridge !== null;
  const [status, setStatus] = useState<DesktopT3ImportStatus | null>(null);
  const [progress, setProgress] = useState<DesktopT3ImportProgress | null>(null);
  const [loading, setLoading] = useState(supported);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [openingFolder, setOpeningFolder] = useState(false);
  const [relaunching, setRelaunching] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    target: {
      target: "data folder path",
      unavailableMessage: msg("Clipboard API is unavailable while copying the data folder path."),
      failureMessage: msg("Failed to copy the data folder path to the clipboard."),
    },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the desktop host's T3 import status when the card mounts
  useEffect(() => {
    if (bridge === null) return;
    let cancelled = false;
    void bridge
      .getT3ImportStatus()
      .then((next) => {
        if (cancelled) return;
        setStatus(next);
        setProgress(next.progress);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  const active = busy || isActivePhase(progress?.phase ?? status?.progress.phase);
  const needsRelaunch =
    active === false &&
    (progress?.phase === "ready_to_relaunch" ||
      (progress?.phase === "completed" && progress.mode === "config_only") ||
      status?.pendingImportReady === true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls live background import progress while the host stages a snapshot
  useEffect(() => {
    if (bridge === null || !active) return;
    let cancelled = false;
    const poll = () => {
      void bridge
        .getT3ImportProgress()
        .then((next) => {
          if (!cancelled) setProgress(next);
        })
        .catch(() => undefined);
    };
    poll();
    const interval = window.setInterval(poll, 400);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [active, bridge]);

  const refreshStatus = (sourceDir?: string) => {
    if (bridge === null) return;
    setLoading(true);
    setError(null);
    void bridge
      .getT3ImportStatus(sourceDir)
      .then((next) => {
        setStatus(next);
        setProgress(next.progress);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setLoading(false));
  };

  const chooseFolder = () => {
    if (bridge === null || active) return;
    void bridge
      .pickFolder({ initialPath: status?.sourceDir ?? null })
      .then((picked) => {
        if (picked !== null) refreshStatus(picked);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
  };

  const runImport = (importMode: DesktopT3ImportMode) => {
    if (bridge === null || busy || active) return;
    setBusy(true);
    setError(null);
    setProgress({
      phase: "inspecting",
      mode: importMode,
      sourceDir: status?.sourceDir ?? null,
      targetDir: status?.targetDir ?? null,
      error: null,
      updatedAt: new Date().toISOString(),
    });
    void bridge
      .startT3Import({
        mode: importMode,
        ...(status?.sourceDir === undefined ? {} : { sourceDir: status.sourceDir }),
      })
      .then((next) => {
        setStatus(next);
        setProgress(next.progress);
      })
      .catch((cause: unknown) => {
        const message = cause instanceof Error ? cause.message : String(cause);
        setError(message);
        setProgress((current) =>
          current === null
            ? {
                phase: "failed",
                mode: importMode,
                sourceDir: status?.sourceDir ?? null,
                targetDir: status?.targetDir ?? null,
                error: message,
                updatedAt: new Date().toISOString(),
              }
            : { ...current, phase: "failed", error: message },
        );
      })
      .finally(() => setBusy(false));
  };

  const openFolder = () => {
    if (bridge === null || openingFolder) return;
    setError(null);
    setOpeningFolder(true);
    void bridge
      .openChaosDataFolder()
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setOpeningFolder(false));
  };

  const relaunch = () => {
    if (bridge === null || relaunching) return;
    setError(null);
    setRelaunching(true);
    void bridge.relaunchForT3Import().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause));
      setRelaunching(false);
    });
  };

  const phaseMessage = (() => {
    if (progress === null) return null;
    switch (progress.phase) {
      case "idle":
        return null;
      case "inspecting":
        return gt`Inspecting T3 Code data…`;
      case "copying_database":
        return gt`Copying database…`;
      case "sanitizing_database":
        return gt`Sanitizing database…`;
      case "copying_attachments":
        return gt`Copying attachments…`;
      case "copying_config":
        return gt`Copying settings and themes…`;
      case "ready_to_relaunch":
        return progress.mode === "incremental"
          ? gt`Incremental import ready. Relaunch Chaos to finish.`
          : gt`Snapshot ready. Relaunch Chaos to finish.`;
      case "completed":
        return progress.mode === "config_only"
          ? gt`Settings imported. Relaunch Chaos to finish.`
          : progress.mode === "incremental"
            ? gt`Incremental import complete.`
            : gt`Import complete.`;
      case "failed":
        return progress.error ?? gt`Import failed.`;
    }
  })();

  const errorMessage = error ?? (progress?.phase === "failed" ? progress.error : null);
  const incrementalSummary =
    progress?.incrementalSummary ?? status?.progress.incrementalSummary ?? null;
  const incrementalSummaryMessage =
    incrementalSummary === null
      ? null
      : gt`New threads: ${{ imported: incrementalSummary.threadsImported }}, skipped existing: ${{ skipped: incrementalSummary.threadsSkipped }}, new projects: ${{ projects: incrementalSummary.projectsImported }}, reused projects: ${{ reused: incrementalSummary.projectsReused }}, events: ${{ events: incrementalSummary.eventsImported }}, attachment files: ${{ attachments: incrementalSummary.attachmentsCopied }}.`;
  const targetDir = status?.targetDir ?? DEFAULT_CHAOS_DATA_DIR;
  const canImport = status?.sourceExists === true && !needsRelaunch;

  const sourceSummary =
    status === null
      ? null
      : status.sourceExists
        ? gt`Found T3 Code data: ${{ database: formatBytes(status.databaseBytes) }} database, ${{ attachments: formatBytes(status.attachmentBytes) }} attachments.`
        : gt`No T3 Code data found at this folder.`;

  if (mode === "welcome") {
    if (!supported || dismissed) return null;
    return (
      <div className="min-h-10 space-y-2 py-1">
        <p className="text-sm text-foreground">
          {gt`Bring your T3 Code history and settings into Chaos. Your original T3 Code data is never modified.`}
        </p>
        <p className="text-xs text-muted-foreground">
          {gt`Import settings only copies settings, keybindings, and themes. Import full snapshot replaces statev2.sqlite, attachments, themes, and settings on restart, archives existing state into a consistent backup generation, and pauses imported scheduled tasks.`}
        </p>
        <p className="text-xs text-muted-foreground">
          {gt`Import new threads is incremental: it keeps existing Chaos threads, projects, settings, and Bot links, and adds only T3 Code threads that are not already in Chaos, their missing projects, and referenced attachments.`}
        </p>
        {loading && status === null ? (
          <p className="text-xs text-muted-foreground">{gt`Checking for T3 Code data…`}</p>
        ) : null}
        {status !== null ? (
          <>
            <p className="text-xs text-muted-foreground">
              <code className="select-text break-all text-foreground/80">{status.sourceDir}</code>
              {sourceSummary === null ? null : <> · {sourceSummary}</>}
            </p>
            {status.targetHasBotsDatabase === true ? (
              <p role="note" className="text-xs text-destructive">
                {gt`This Chaos data folder already contains bots.sqlite. A full snapshot import replaces the shared database, so existing Bot native thread links may detach.`}
              </p>
            ) : null}
            {needsRelaunch ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-foreground">
                  {gt`Your import is ready to finish on restart.`}
                </span>
                <Button size="sm" disabled={relaunching} onClick={relaunch}>
                  {gt`Relaunch Chaos to finish`}
                </Button>
              </div>
            ) : null}
            {phaseMessage !== null ? (
              <p
                role={progress?.phase === "failed" ? "alert" : "status"}
                className={
                  progress?.phase === "failed"
                    ? "text-xs text-destructive"
                    : "text-xs text-muted-foreground"
                }
              >
                {phaseMessage}
              </p>
            ) : null}
            {incrementalSummaryMessage !== null && progress?.phase !== "failed" ? (
              <p role="status" className="text-xs text-muted-foreground">
                {incrementalSummaryMessage}
              </p>
            ) : null}
            {errorMessage !== null && progress?.phase !== "failed" ? (
              <p role="alert" className="text-xs text-destructive">
                {errorMessage}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={!canImport || active}
                onClick={() => runImport("config_only")}
              >
                {gt`Import settings only (instant)`}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!canImport || active}
                onClick={() => runImport("full_snapshot")}
              >
                {gt`Import full T3 Code snapshot`}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!canImport || active || status?.targetDatabaseExists !== true}
                onClick={() => runImport("incremental")}
              >
                {gt`Import new T3 Code threads (incremental)`}
              </Button>
              <Button size="sm" variant="outline" disabled={active} onClick={chooseFolder}>
                {gt`Choose another folder`}
              </Button>
              {needsRelaunch ? null : (
                <InlineButton tone="muted" disabled={active} onClick={() => setDismissed(true)}>
                  {gt`Skip and start fresh`}
                </InlineButton>
              )}
            </div>
            <p className="text-2xs text-muted-foreground">
              {gt`Never imported: auth_*, peer_environment_links, environment-id, secrets/.`}
            </p>
          </>
        ) : null}
      </div>
    );
  }

  return (
    <SettingsSection
      id="chaos-data"
      title={gt`Chaos data & T3 Code compatibility`}
      description={gt`Your local Chaos data folder and options for importing data from T3 Code.`}
    >
      <SettingsGroup>
        <ImportInfoRow
          title={gt`Data folder`}
          description={
            <span className="block space-y-1">
              <code className="block select-text break-all text-foreground/80">{targetDir}</code>
              <span className="block">
                {status === null
                  ? supported
                    ? loading
                      ? gt`Checking…`
                      : gt`Database size unavailable.`
                    : gt`Database size is shown in the Chaos desktop app.`
                  : status.targetDatabaseExists
                    ? gt`Database size: ${{ size: formatBytes(status.targetDatabaseBytes) }}`
                    : gt`No Chaos database yet.`}
              </span>
            </span>
          }
          control={
            <>
              {bridge?.openChaosDataFolder ? (
                <Button size="sm" variant="outline" disabled={openingFolder} onClick={openFolder}>
                  {openingFolder ? gt`Opening…` : gt`Open folder`}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                onClick={() => copyToClipboard(targetDir, undefined)}
              >
                {isCopied ? gt`Copied` : gt`Copy path`}
              </Button>
            </>
          }
        />
        <ImportInfoRow
          title={gt`T3 Code data`}
          description={
            <span className="block space-y-1">
              <code className="block select-text break-all text-foreground/80">
                {status?.sourceDir ?? "~/.t3/userdata"}
              </code>
              <span className="block">
                {status !== null
                  ? sourceSummary
                  : supported
                    ? loading
                      ? gt`Checking for T3 Code data…`
                      : gt`No T3 Code data found at this folder.`
                    : gt`Open the Chaos desktop app to detect and import T3 Code data.`}
              </span>
              {status !== null && status.sourceExists ? (
                <span className="block">
                  {gt`Settings, keybindings, and themes are detected from the source folder when present.`}
                </span>
              ) : null}
            </span>
          }
          control={
            bridge === null ? null : (
              <Button size="sm" variant="outline" disabled={active} onClick={chooseFolder}>
                {gt`Choose folder`}
              </Button>
            )
          }
        />
        {bridge === null ? null : (
          <ImportInfoRow
            title={gt`Import from T3 Code`}
            description={
              <span className="block space-y-1">
                <span className="block">
                  {gt`Import settings only copies settings, keybindings, and themes without touching your database. Import full snapshot replaces statev2.sqlite, attachments, themes, and settings on restart; existing state is archived into a consistent .pre-import-* backup generation (with statev2.sqlite.pre-import-*.bak and settings.json.pre-import-*.bak snapshots) before anything changes. Import new threads is incremental: it keeps all existing Chaos rows and Bot links, stages only missing T3 Code threads and their missing projects, and copies only their referenced attachments. Imported scheduled tasks are paused until you re-enable them. T3 Code's original data is never modified.`}
                </span>
                {status?.targetHasBotsDatabase === true ? (
                  <span role="note" className="block text-destructive">
                    {gt`This Chaos data folder already contains bots.sqlite. A full snapshot import replaces the shared database, so existing Bot native thread links may detach; a consistent bots.sqlite backup is kept inside the backup generation.`}
                  </span>
                ) : null}
                {phaseMessage !== null ? (
                  <span
                    role={progress?.phase === "failed" ? "alert" : "status"}
                    className={
                      progress?.phase === "failed"
                        ? "block text-destructive"
                        : "block text-foreground/80"
                    }
                  >
                    {phaseMessage}
                  </span>
                ) : null}
                {incrementalSummaryMessage !== null && progress?.phase !== "failed" ? (
                  <span role="status" className="block text-muted-foreground">
                    {incrementalSummaryMessage}
                  </span>
                ) : null}
                {errorMessage !== null && progress?.phase !== "failed" ? (
                  <span role="alert" className="block text-destructive">
                    {errorMessage}
                  </span>
                ) : null}
                {needsRelaunch ? (
                  <span className="block text-foreground/80">
                    {gt`Your import is ready to finish on restart.`}
                  </span>
                ) : null}
              </span>
            }
            control={
              <>
                {needsRelaunch ? (
                  <Button size="sm" disabled={relaunching} onClick={relaunch}>
                    {gt`Relaunch Chaos to finish`}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canImport || active}
                  onClick={() => runImport("config_only")}
                >
                  {gt`Import settings only`}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canImport || active}
                  onClick={() => runImport("full_snapshot")}
                >
                  {gt`Import full snapshot`}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canImport || active || status?.targetDatabaseExists !== true}
                  onClick={() => runImport("incremental")}
                >
                  {gt`Import new threads (incremental)`}
                </Button>
              </>
            }
          />
        )}
        <ImportInfoRow
          title={gt`Not imported from T3 Code`}
          description={
            <span className="block space-y-1">
              <span className="flex flex-wrap gap-1.5">
                {EXCLUDED_SENSITIVE_ITEMS.map((item) => (
                  <code
                    key={item}
                    className="rounded bg-muted px-1.5 py-0.5 text-foreground/80 select-text"
                  >
                    {item}
                  </code>
                ))}
              </span>
              <span className="block">
                {gt`Chaos keeps its own environment identity and never copies T3 Code's auth tokens or peer links.`}
              </span>
            </span>
          }
        />
      </SettingsGroup>
    </SettingsSection>
  );
}
