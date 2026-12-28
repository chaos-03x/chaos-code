import { createFileRoute, redirect } from "@tanstack/react-router";

import { BotGroupsRoutePage } from "../components/bots/groups/BotGroupsRoutePage";
import { validateBotGroupRouteSearch } from "../components/bots/groups/botGroupNavigation";

function BotGroupRouteView() {
  const search = Route.useSearch();
  return <BotGroupsRoutePage search={search} />;
}

export const Route = createFileRoute("/bot-group")({
  beforeLoad: async ({ context }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  validateSearch: validateBotGroupRouteSearch,
  component: BotGroupRouteView,
});
