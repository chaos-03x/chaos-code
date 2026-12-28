import { createBotModelDefaultsEnvironmentAtoms } from "@t3tools/client-runtime/state/botModelDefaults";

import { connectionAtomRuntime } from "../connection/runtime";

export {
  botModelDefaultsFromRecord,
  botModelDefaultsFromUpdateValue,
  botModelDefaultsProjectId,
  canEditBotModelDefaults,
  sameBotModelSelection,
  type BotModelDefaults,
  type BotModelDefaultsUpdateInput,
} from "@t3tools/client-runtime/state/botModelDefaults";

export const botModelDefaultsEnvironment =
  createBotModelDefaultsEnvironmentAtoms(connectionAtomRuntime);
