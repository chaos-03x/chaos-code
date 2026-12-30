import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { BotWorkspaceView } from "../components/bots/BotWorkspaceView";
import { BotSettingsModal } from "../components/bots/settings/BotSettingsModal";
import { ThreadRouteView } from "../components/ThreadRouteView";
import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { SidebarInset } from "../components/ui/sidebar";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { retainThreadFindForRoute } from "../components/chat/threadFindStore";
import { ThreadLinkPrompt } from "../components/promptLinks/ThreadLinkPrompt";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { useBotCapabilityMirror, useBotsStore } from "../components/bots/useBotsController";

function ChatRouteLayout() {
  // Render both routes here so draft promotion keeps the same ChatView mounted.
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  useBotCapabilityMirror();
  const workspaceOpen = useBotsStore((state) => state.ui.workspaceOpen);
  const preparingBotId = useBotsStore((state) => state.ui.preparingBotId);
  const settingsDrawerOpen = useBotsStore((state) => state.ui.settingsDrawerOpen);
  const botsSupported = useBotsStore(
    (state) => state.botCapableEnvironmentIds !== null && state.botCapableEnvironmentIds.length > 0,
  );
  const showBotWorkspace =
    botsSupported && !modalOpen && (workspaceOpen || preparingBotId !== null);
  const routeKey =
    shownTarget === null
      ? "none"
      : shownTarget.kind === "server"
        ? `${shownTarget.threadRef.environmentId}:${shownTarget.threadRef.threadId}`
        : `draft:${shownTarget.draftId}`;
  const previousRouteKeyRef = useRef(routeKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- navigating to another thread closes a Bot settings or preparing overlay
  useEffect(() => {
    if (previousRouteKeyRef.current === routeKey) return;
    previousRouteKeyRef.current = routeKey;
    const state = useBotsStore.getState();
    if (state.ui.workspaceOpen) state.closeWorkspace();
    if (state.ui.preparingBotId !== null) state.clearPreparingBot();
    if (state.ui.settingsDrawerOpen) state.closeSettingsDrawer();
  }, [routeKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closing Bot settings when a full-size app modal opens keeps two native modals from stacking
  useEffect(() => {
    if (!modalOpen || !settingsDrawerOpen) return;
    useBotsStore.getState().closeSettingsDrawer();
  }, [modalOpen, settingsDrawerOpen]);
  return (
    <>
      <div className={showBotWorkspace ? "hidden" : "contents"} inert={showBotWorkspace}>
        {shownTarget?.kind === "server" && !modalOpen ? (
          <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
        ) : null}
        {shownTarget ? (
          <ThreadRouteView target={shownTarget} background={modalOpen} />
        ) : modalOpen ? (
          <SidebarInset className="h-dvh" />
        ) : (
          <Outlet />
        )}
        {modalOpen ? <Outlet /> : null}
      </div>
      {showBotWorkspace ? <BotWorkspaceView /> : null}
      {botsSupported && !modalOpen ? <BotSettingsModal /> : null}
      <GlobalVoiceInputIndicator hidden={modalOpen} />
    </>
  );
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: async ({ context, location }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    return { appModalPage: isAppModalPage(location.pathname) };
  },
  component: ChatRouteLayout,
  // Every match carries the whole location's params, so this layout sees the thread route's too.
  onEnter: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onStay: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onLeave: () => retainThreadFindForRoute({ modalPage: false, threadRef: null }),
});

function retainThreadFindForRouteMatch(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  retainThreadFindForRoute({
    modalPage,
    threadRef: target?.kind === "server" ? target.threadRef : null,
  });
}
