import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { BOT_TEMPLATE_SKILL_TEXT } from "../catalog/botTemplateSkills.ts";
import {
  BOT_TEMPLATES,
  BOT_TEMPLATE_SETUP_FILE,
  botTemplate,
  type BotTemplate,
  type BotTemplateSchedule,
  type BotTemplateSkill,
} from "../catalog/botTemplates.ts";
import {
  botNow,
  type BotExternalWait,
  type BotItemNeedInput,
  type BotNeed,
  type BotNow,
  type BotNowInput,
} from "../domain/botNow.ts";
import {
  handOverThread,
  type HandOverThreadOutcome,
  type HandOverThreadSteps,
} from "../domain/handOverFlow.ts";
import {
  handOverClosedSideChat,
  type BotChatTarget,
  type ClosedSideChatHandoverResult,
  type ClosedSideChatReason,
} from "../domain/mailRouting.ts";
import * as BotRepository from "../store/BotRepository.ts";

export interface CreateBotBlankInput {
  readonly name: string;
  readonly clientRequestId?: string | undefined;
  readonly botId?: string | undefined;
  readonly projectBindings?: ReadonlyArray<BotRepository.BotProjectBinding> | undefined;
  readonly defaultMachine?: string | null | undefined;
  readonly mascot?: string | null | undefined;
  readonly activeEpoch?: number | undefined;
}

export interface SeedScheduleInput {
  readonly botId: string;
  readonly templateId: string;
  readonly schedule: BotTemplateSchedule;
  readonly timeZone: string;
}

export type SeedScheduleHook = (
  input: SeedScheduleInput,
) => Effect.Effect<void, BotRepository.BotRepositoryError>;

export interface CreateBotFromTemplateInput {
  readonly templateId: string;
  readonly name?: string | undefined;
  readonly clientRequestId?: string | undefined;
  readonly botId?: string | undefined;
  readonly projectBindings?: ReadonlyArray<BotRepository.BotProjectBinding> | undefined;
  readonly defaultMachine?: string | null | undefined;
  readonly mascot?: string | null | undefined;
  readonly timeZone?: string | undefined;
  readonly onSeedSchedule?: SeedScheduleHook | undefined;
}

export interface BotCustomSkillDefinition {
  readonly name: string;
  readonly content: string;
}

export interface BotCustomTemplateDefinition {
  readonly skills?: ReadonlyArray<string | BotCustomSkillDefinition> | undefined;
  readonly schedules?: ReadonlyArray<BotTemplateSchedule> | undefined;
  readonly soul?: string | undefined;
  readonly memory?: string | undefined;
  readonly setup?: unknown;
}

export interface SaveCustomTemplateInput {
  readonly templateId?: string | undefined;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly category?: string | null | undefined;
  readonly mascot?: string | null | undefined;
  readonly template: BotCustomTemplateDefinition;
}

export interface CreateBotFromCustomTemplateInput {
  readonly templateId: string;
  readonly name?: string | undefined;
  readonly clientRequestId?: string | undefined;
  readonly botId?: string | undefined;
  readonly projectBindings?: ReadonlyArray<BotRepository.BotProjectBinding> | undefined;
  readonly defaultMachine?: string | null | undefined;
  readonly mascot?: string | null | undefined;
  readonly timeZone?: string | undefined;
  readonly onSeedSchedule?: SeedScheduleHook | undefined;
}

export interface CopyBotInput {
  readonly sourceBotId: string;
  readonly name: string;
  readonly includeMemory: boolean;
  readonly clientRequestId?: string | undefined;
  readonly botId?: string | undefined;
  readonly projectBindings?: ReadonlyArray<BotRepository.BotProjectBinding> | undefined;
  readonly defaultMachine?: string | null | undefined;
  readonly mascot?: string | null | undefined;
}

export interface BotCreationResult {
  readonly bot: BotRepository.BotRecord;
  readonly homeChat: BotRepository.ChatRecord;
  readonly skills: ReadonlyArray<string>;
  readonly automations: ReadonlyArray<BotRepository.AutomationRecord>;
}

export interface ResetHomeChatOptions {
  readonly chatId?: string | undefined;
  readonly title?: string | null | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

export interface CloseSideChatInput {
  readonly botId: string;
  readonly chatId: string;
  readonly reason?: ClosedSideChatReason | undefined;
  readonly pendingRuns?: readonly string[] | undefined;
  readonly pendingWaits?: readonly string[] | undefined;
  readonly pendingSystemWaits?: readonly string[] | undefined;
}

export interface CloseSideChatResult {
  readonly chat: BotRepository.ChatRecord;
  readonly handover: ClosedSideChatHandoverResult;
}

interface ResolvedSkill {
  readonly name: string;
  readonly content: string;
}

interface ResolvedCustomTemplate {
  readonly skills: ReadonlyArray<ResolvedSkill>;
  readonly schedules: ReadonlyArray<BotTemplateSchedule>;
  readonly soul: string | undefined;
  readonly memory: string | undefined;
  readonly setup: unknown;
}

const DEFAULT_TIME_ZONE = "UTC";
const BOT_SOUL_PATH = "SOUL.md";
const BOT_MEMORY_PATH = "MEMORY.md";

const normalizeTimeZone = (timeZone: string | undefined): string => {
  const trimmed = timeZone?.trim();
  return trimmed === undefined || trimmed.length === 0 ? DEFAULT_TIME_ZONE : trimmed;
};

const skillPath = (name: string): string => `skills/${name}/SKILL.md`;

const encodeJsonCodec = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeJson = (value: unknown): string => encodeJsonCodec(value);

const withRollback = <A, E>(
  deleteBot: (botId: string) => Effect.Effect<boolean, BotRepository.BotRepositoryError>,
  botId: string,
  effect: Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  effect.pipe(
    Effect.catchCause((cause) =>
      deleteBot(botId).pipe(Effect.ignore, Effect.andThen(Effect.failCause(cause))),
    ),
  );

const resolveCustomSkill = Effect.fn("BotService.resolveCustomSkill")(function* (
  entry: unknown,
  index: number,
) {
  if (typeof entry === "string") {
    if (!(entry in BOT_TEMPLATE_SKILL_TEXT)) {
      return yield* new BotRepository.BotValidationError({
        field: "skills",
        reason: `unknown skill ${entry}`,
      });
    }
    return {
      name: entry,
      content: BOT_TEMPLATE_SKILL_TEXT[entry as BotTemplateSkill],
    } satisfies ResolvedSkill;
  }
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return yield* new BotRepository.BotValidationError({
      field: "skills",
      reason: `skill at index ${index} must be a skill name or { name, content }`,
    });
  }
  const record = entry as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const content = typeof record.content === "string" ? record.content : "";
  if (name.length === 0 || name.includes("/") || name.includes("\\") || name.includes("..")) {
    return yield* new BotRepository.BotValidationError({
      field: "skills",
      reason: `skill at index ${index} has an invalid name`,
    });
  }
  if (content.length === 0) {
    return yield* new BotRepository.BotValidationError({
      field: "skills",
      reason: `skill ${name} must have content`,
    });
  }
  return { name, content } satisfies ResolvedSkill;
});

const resolveCustomSchedule = Effect.fn("BotService.resolveCustomSchedule")(function* (
  entry: unknown,
  index: number,
  templateName: string,
) {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return yield* new BotRepository.BotValidationError({
      field: "schedules",
      reason: `schedule at index ${index} must be an object`,
    });
  }
  const record = entry as Record<string, unknown>;
  const rrule = typeof record.rrule === "string" ? record.rrule.trim() : "";
  const prompt = typeof record.prompt === "string" ? record.prompt.trim() : "";
  if (rrule.length === 0 || prompt.length === 0) {
    return yield* new BotRepository.BotValidationError({
      field: "schedules",
      reason: `schedule at index ${index} needs rrule and prompt`,
    });
  }
  const id =
    typeof record.id === "string" && record.id.trim().length > 0
      ? record.id.trim()
      : `schedule-${index + 1}`;
  const when =
    typeof record.when === "string" && record.when.trim().length > 0
      ? record.when.trim()
      : "When scheduled";
  const what =
    typeof record.what === "string" && record.what.trim().length > 0
      ? record.what.trim()
      : templateName;
  return { id, when, what, rrule, prompt, enabledByDefault: false } satisfies BotTemplateSchedule;
});

const resolveCustomTemplate = Effect.fn("BotService.resolveCustomTemplate")(function* (
  record: BotRepository.CustomTemplateRecord,
) {
  const raw = record.template;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return yield* new BotRepository.BotValidationError({
      field: "template",
      reason: `custom template ${record.templateId} is not an object`,
    });
  }
  const definition = raw as Record<string, unknown>;
  const rawSkills = Array.isArray(definition.skills) ? definition.skills : [];
  const skills: ResolvedSkill[] = [];
  for (let index = 0; index < rawSkills.length; index += 1) {
    skills.push(yield* resolveCustomSkill(rawSkills[index], index));
  }
  const rawSchedules = Array.isArray(definition.schedules) ? definition.schedules : [];
  const schedules: BotTemplateSchedule[] = [];
  for (let index = 0; index < rawSchedules.length; index += 1) {
    schedules.push(yield* resolveCustomSchedule(rawSchedules[index], index, record.name));
  }
  return {
    skills,
    schedules,
    soul: typeof definition.soul === "string" ? definition.soul : undefined,
    memory: typeof definition.memory === "string" ? definition.memory : undefined,
    setup: definition.setup,
  } satisfies ResolvedCustomTemplate;
});

const make = Effect.gen(function* () {
  const repository = yield* BotRepository.BotRepository;

  const findExistingByClientRequestId = Effect.fn("BotService.findExistingByClientRequestId")(
    function* (clientRequestId: string | undefined) {
      if (clientRequestId === undefined) return null;
      const bots = yield* repository.listBots();
      return bots.find((bot) => bot.clientRequestId === clientRequestId) ?? null;
    },
  );

  const openOrGetHomeChat: BotService["Service"]["openOrGetHomeChat"] = Effect.fn(
    "BotService.openOrGetHomeChat",
  )(function* (botId) {
    const openHomes = yield* repository.listChats(botId, { kind: "home", status: "open" });
    const existing = openHomes.at(-1) ?? openHomes[0];
    if (existing !== undefined) return existing;
    return yield* repository.createChat({ botId, kind: "home", title: "Home" });
  });

  const existingCreation = Effect.fn("BotService.existingCreation")(function* (
    bot: BotRepository.BotRecord,
    skills: ReadonlyArray<string>,
  ) {
    const homeChat = yield* openOrGetHomeChat(bot.botId);
    const automations = yield* repository.listAutomations(bot.botId);
    return { bot, homeChat, skills, automations } satisfies BotCreationResult;
  });

  const seedSchedule = Effect.fn("BotService.seedSchedule")(function* (params: {
    readonly botId: string;
    readonly templateId: string;
    readonly schedule: BotTemplateSchedule;
    readonly timeZone: string;
    readonly chatId: string;
    readonly clientRequestId?: string | undefined;
    readonly onSeedSchedule?: SeedScheduleHook | undefined;
  }) {
    if (params.onSeedSchedule !== undefined) {
      yield* params.onSeedSchedule({
        botId: params.botId,
        templateId: params.templateId,
        schedule: params.schedule,
        timeZone: params.timeZone,
      });
    }
    return yield* repository.upsertAutomation({
      automationId: `${params.botId}:${params.templateId}:${params.schedule.id}`,
      botId: params.botId,
      chatId: params.chatId,
      kind: "schedule",
      name: params.schedule.what,
      description: params.schedule.when,
      schedule: params.schedule.rrule,
      timeZone: params.timeZone,
      enabled: false,
      status: "paused",
      config: {
        templateId: params.templateId,
        scheduleId: params.schedule.id,
        when: params.schedule.when,
        what: params.schedule.what,
        prompt: params.schedule.prompt,
      },
    });
  });

  const createBotBlank: BotService["Service"]["createBotBlank"] = Effect.fn(
    "BotService.createBotBlank",
  )(function* (input) {
    const existing = yield* findExistingByClientRequestId(input.clientRequestId);
    if (existing !== null) return yield* existingCreation(existing, []);

    const bot = yield* repository.createBot({
      name: input.name,
      clientRequestId: input.clientRequestId,
      botId: input.botId,
      projectBindings: input.projectBindings,
      defaultMachine: input.defaultMachine,
      mascot: input.mascot,
      activeEpoch: input.activeEpoch,
    });
    return yield* withRollback(
      (botId) => repository.deleteBot(botId),
      bot.botId,
      Effect.gen(function* () {
        const homeChat = yield* openOrGetHomeChat(bot.botId);
        return { bot, homeChat, skills: [], automations: [] } satisfies BotCreationResult;
      }),
    );
  });

  const createBotFromTemplate: BotService["Service"]["createBotFromTemplate"] = Effect.fn(
    "BotService.createBotFromTemplate",
  )(function* (input) {
    const template = botTemplate(input.templateId);
    if (template === null) {
      return yield* new BotRepository.BotValidationError({
        field: "templateId",
        reason: `unknown template ${input.templateId}`,
      });
    }
    const skillPaths = template.skills.map(skillPath);
    const existing = yield* findExistingByClientRequestId(input.clientRequestId);
    if (existing !== null) return yield* existingCreation(existing, skillPaths);

    const timeZone = normalizeTimeZone(input.timeZone);
    const bot = yield* repository.createBot({
      name: input.name ?? template.name,
      templateId: template.id,
      clientRequestId: input.clientRequestId,
      botId: input.botId,
      projectBindings: input.projectBindings,
      defaultMachine: input.defaultMachine,
      mascot: input.mascot ?? template.mascot,
    });
    return yield* withRollback(
      (botId) => repository.deleteBot(botId),
      bot.botId,
      Effect.gen(function* () {
        const homeChat = yield* openOrGetHomeChat(bot.botId);
        const skills: string[] = [];
        for (const skill of template.skills) {
          yield* repository.writeHomeFile({
            botId: bot.botId,
            path: skillPath(skill),
            content: BOT_TEMPLATE_SKILL_TEXT[skill],
            clientRequestId:
              input.clientRequestId === undefined
                ? undefined
                : `${input.clientRequestId}:skill:${skill}`,
          });
          skills.push(skillPath(skill));
        }
        const setup = {
          templateId: template.id,
          name: template.name,
          line: template.line,
          firstChat: template.firstChat,
          watches: template.watches,
          does: template.does,
          reports: template.reports,
          connectors: template.connectors,
          needsSetup: template.needsSetup ?? null,
          schedules: template.schedules,
          events: template.events,
          skills: template.skills,
        };
        yield* repository.writeHomeFile({
          botId: bot.botId,
          path: BOT_TEMPLATE_SETUP_FILE,
          content: encodeJson(setup),
          clientRequestId:
            input.clientRequestId === undefined ? undefined : `${input.clientRequestId}:setup`,
        });
        const automations = yield* Effect.forEach(template.schedules, (schedule) =>
          seedSchedule({
            botId: bot.botId,
            templateId: template.id,
            schedule,
            timeZone,
            chatId: homeChat.chatId,
            clientRequestId: input.clientRequestId,
            onSeedSchedule: input.onSeedSchedule,
          }),
        );
        return { bot, homeChat, skills, automations } satisfies BotCreationResult;
      }),
    );
  });

  const createBotFromCustomTemplate: BotService["Service"]["createBotFromCustomTemplate"] =
    Effect.fn("BotService.createBotFromCustomTemplate")(function* (input) {
      const templates = yield* repository.listCustomTemplates();
      const record = templates.find((candidate) => candidate.templateId === input.templateId);
      if (record === undefined) {
        return yield* new BotRepository.BotNotFoundError({
          entity: "template",
          id: input.templateId,
        });
      }
      const definition = yield* resolveCustomTemplate(record);
      const skillPaths = definition.skills.map((skill) => skillPath(skill.name));
      const existing = yield* findExistingByClientRequestId(input.clientRequestId);
      if (existing !== null) return yield* existingCreation(existing, skillPaths);

      const timeZone = normalizeTimeZone(input.timeZone);
      const bot = yield* repository.createBot({
        name: input.name ?? record.name,
        templateId: record.templateId,
        clientRequestId: input.clientRequestId,
        botId: input.botId,
        projectBindings: input.projectBindings,
        defaultMachine: input.defaultMachine,
        mascot: input.mascot ?? record.mascot ?? undefined,
      });
      return yield* withRollback(
        (botId) => repository.deleteBot(botId),
        bot.botId,
        Effect.gen(function* () {
          const homeChat = yield* openOrGetHomeChat(bot.botId);
          const skills: string[] = [];
          for (const skill of definition.skills) {
            yield* repository.writeHomeFile({
              botId: bot.botId,
              path: skillPath(skill.name),
              content: skill.content,
              clientRequestId:
                input.clientRequestId === undefined
                  ? undefined
                  : `${input.clientRequestId}:skill:${skill.name}`,
            });
            skills.push(skillPath(skill.name));
          }
          if (definition.soul !== undefined) {
            yield* repository.writeHomeFile({
              botId: bot.botId,
              path: BOT_SOUL_PATH,
              content: definition.soul,
              clientRequestId:
                input.clientRequestId === undefined ? undefined : `${input.clientRequestId}:soul`,
            });
          }
          if (definition.memory !== undefined) {
            yield* repository.writeHomeFile({
              botId: bot.botId,
              path: BOT_MEMORY_PATH,
              content: definition.memory,
              clientRequestId:
                input.clientRequestId === undefined ? undefined : `${input.clientRequestId}:memory`,
            });
          }
          if (definition.setup !== undefined) {
            yield* repository.writeHomeFile({
              botId: bot.botId,
              path: BOT_TEMPLATE_SETUP_FILE,
              content: encodeJson(definition.setup),
              clientRequestId:
                input.clientRequestId === undefined ? undefined : `${input.clientRequestId}:setup`,
            });
          }
          const automations = yield* Effect.forEach(definition.schedules, (schedule) =>
            seedSchedule({
              botId: bot.botId,
              templateId: record.templateId,
              schedule,
              timeZone,
              chatId: homeChat.chatId,
              clientRequestId: input.clientRequestId,
              onSeedSchedule: input.onSeedSchedule,
            }),
          );
          return { bot, homeChat, skills, automations } satisfies BotCreationResult;
        }),
      );
    });

  const copyBot: BotService["Service"]["copyBot"] = Effect.fn("BotService.copyBot")(
    function* (input) {
      const source = yield* repository.getBot(input.sourceBotId);
      const template = botTemplate(source.templateId ?? undefined);
      const existing = yield* findExistingByClientRequestId(input.clientRequestId);
      if (existing !== null) {
        return yield* existingCreation(
          existing,
          template === null ? [] : template.skills.map(skillPath),
        );
      }

      const bot = yield* repository.createBot({
        name: input.name,
        templateId: source.templateId,
        clientRequestId: input.clientRequestId,
        botId: input.botId,
        projectBindings: input.projectBindings ?? source.projectBindings,
        defaultMachine:
          input.defaultMachine === undefined ? source.defaultMachine : input.defaultMachine,
        mascot: input.mascot === undefined ? source.mascot : input.mascot,
      });
      return yield* withRollback(
        (botId) => repository.deleteBot(botId),
        bot.botId,
        Effect.gen(function* () {
          const homeChat = yield* openOrGetHomeChat(bot.botId);
          const skills: string[] = [];
          if (template !== null) {
            for (const skill of template.skills) {
              yield* repository.writeHomeFile({
                botId: bot.botId,
                path: skillPath(skill),
                content: BOT_TEMPLATE_SKILL_TEXT[skill],
                clientRequestId:
                  input.clientRequestId === undefined
                    ? undefined
                    : `${input.clientRequestId}:skill:${skill}`,
              });
              skills.push(skillPath(skill));
            }
          }
          if (input.includeMemory) {
            const soul = yield* repository.readHomeFile(source.botId, BOT_SOUL_PATH);
            if (soul.content !== null) {
              yield* repository.writeHomeFile({
                botId: bot.botId,
                path: BOT_SOUL_PATH,
                content: soul.content,
                clientRequestId:
                  input.clientRequestId === undefined ? undefined : `${input.clientRequestId}:soul`,
              });
            }
            const memory = yield* repository.readHomeFile(source.botId, BOT_MEMORY_PATH);
            if (memory.content !== null) {
              yield* repository.writeHomeFile({
                botId: bot.botId,
                path: BOT_MEMORY_PATH,
                content: memory.content,
                clientRequestId:
                  input.clientRequestId === undefined
                    ? undefined
                    : `${input.clientRequestId}:memory`,
              });
            }
          }
          const sourceAutomations = yield* repository.listAutomations(source.botId);
          const automations = yield* Effect.forEach(sourceAutomations, (automation) =>
            repository.upsertAutomation({
              automationId: `${bot.botId}:copy:${automation.automationId}`,
              botId: bot.botId,
              chatId: automation.chatId === null ? null : homeChat.chatId,
              kind: automation.kind,
              name: automation.name,
              description: automation.description,
              schedule: automation.schedule,
              timeZone: automation.timeZone,
              enabled: automation.enabled,
              status: automation.status,
              eventSource: automation.eventSource,
              eventName: automation.eventName,
              config: automation.config,
            }),
          );
          return { bot, homeChat, skills, automations } satisfies BotCreationResult;
        }),
      );
    },
  );

  const resetHomeChat: BotService["Service"]["resetHomeChat"] = Effect.fn(
    "BotService.resetHomeChat",
  )(function* (botId, options = {}) {
    return yield* repository.resetHomeChat({
      botId,
      chatId: options.chatId,
      title: options.title,
      metadata: options.metadata,
    });
  });

  const openSideChat: BotService["Service"]["openSideChat"] = Effect.fn("BotService.openSideChat")(
    function* (botId, title) {
      const home = yield* openOrGetHomeChat(botId);
      return yield* repository.createChat({
        botId,
        kind: "side",
        title,
        parentChatId: home.chatId,
        metadata: { parentChatId: home.chatId },
      });
    },
  );

  const closeSideChat: BotService["Service"]["closeSideChat"] = Effect.fn(
    "BotService.closeSideChat",
  )(function* (input) {
    const chats = yield* repository.listChats(input.botId);
    const side = chats.find((chat) => chat.chatId === input.chatId);
    if (side === undefined) {
      return yield* new BotRepository.BotNotFoundError({ entity: "chat", id: input.chatId });
    }
    if (side.kind !== "side") {
      return yield* new BotRepository.BotValidationError({
        field: "chatId",
        reason: "must reference a side chat",
      });
    }
    const home = yield* openOrGetHomeChat(input.botId);
    const homeTarget: BotChatTarget = {
      id: home.chatId,
      kind: "home",
      open: home.status === "open",
      sessionId: home.status === "open" ? home.chatId : null,
      title: home.title,
    };
    const handover = handOverClosedSideChat({
      sideChatId: input.chatId,
      reason: input.reason ?? "closed",
      home: homeTarget,
      pendingRuns: input.pendingRuns,
      pendingWaits: input.pendingWaits,
      systemWaits: input.pendingSystemWaits,
    });
    const chat = yield* repository.closeChat(input.chatId);
    return { chat, handover } satisfies CloseSideChatResult;
  });

  const readHomeFile: BotService["Service"]["readHomeFile"] = (botId, path) =>
    repository.readHomeFile(botId, path);

  const writeHomeFile: BotService["Service"]["writeHomeFile"] = (input) =>
    repository.writeHomeFile(input);

  const listMemoryRevisions: BotService["Service"]["listMemoryRevisions"] = (botId, options) =>
    repository.listMemoryRevisions(botId, options);

  const undoMemoryRevision: BotService["Service"]["undoMemoryRevision"] = (input) =>
    repository.undoMemoryRevision(input);

  const createItem: BotService["Service"]["createItem"] = (input) => repository.createItem(input);

  const listItems: BotService["Service"]["listItems"] = (botId, options) =>
    repository.listItems(botId, options);

  const updateItem: BotService["Service"]["updateItem"] = (input) => repository.updateItem(input);

  const addItemComment: BotService["Service"]["addItemComment"] = (input) =>
    repository.addItemComment(input);

  const linkItemResource: BotService["Service"]["linkItemResource"] = (input) =>
    repository.linkItemResource(input);

  const upsertWait: BotService["Service"]["upsertWait"] = (input) => repository.upsertWait(input);

  const resolveWait: BotService["Service"]["resolveWait"] = (input) =>
    repository.resolveWait(input);

  const getBotNow: BotService["Service"]["getBotNow"] = Effect.fn("BotService.getBotNow")(
    function* (botId, input = {}) {
      const home = yield* openOrGetHomeChat(botId);
      const items = yield* repository.listItems(botId);
      const waits = yield* repository.listActiveWaits({ botId });

      const itemNeeds: BotItemNeedInput[] = [];
      for (const item of items) {
        if (item.status !== "needs_you" && item.status !== "waiting") continue;
        itemNeeds.push({
          key: item.itemId,
          status: item.status,
          title: item.title,
          ...(item.chatId === null ? {} : { chatId: item.chatId }),
        });
      }

      const externalWaits: BotExternalWait[] = [];
      const waitAsks: BotNeed[] = [];
      for (const wait of waits) {
        const ask = typeof wait.metadata.ask === "string" ? wait.metadata.ask : wait.kind;
        const chatId = wait.chatId ?? undefined;
        if (ask === "decision" || ask === "approval" || ask === "owner-action") {
          if (ask === "approval") {
            const tool = typeof wait.metadata.tool === "string" ? wait.metadata.tool : undefined;
            waitAsks.push({
              kind: "approval",
              key: `wait:${wait.waitId}`,
              title: wait.reason,
              ...(chatId === undefined ? {} : { chatId }),
              ...(tool === undefined ? {} : { tool }),
            });
          } else {
            waitAsks.push({
              kind: ask,
              key: `wait:${wait.waitId}`,
              title: wait.reason,
              ...(chatId === undefined ? {} : { chatId }),
            });
          }
          continue;
        }
        externalWaits.push({
          key: `wait:${wait.waitId}`,
          label: wait.reason,
          reason: wait.reason,
          ...(chatId === undefined ? {} : { chatId }),
        });
      }

      return botNow({
        ...input,
        items: [...itemNeeds, ...(input.items ?? [])],
        asks: [...waitAsks, ...(input.asks ?? [])],
        externalWaits: [...externalWaits, ...(input.externalWaits ?? [])],
        homeChatId: input.homeChatId ?? home.chatId,
      });
    },
  );

  const handOffThreadToBot: BotService["Service"]["handOffThreadToBot"] = (
    steps: HandOverThreadSteps,
  ): Effect.Effect<HandOverThreadOutcome> => Effect.promise(() => handOverThread(steps));

  const listTemplates: BotService["Service"]["listTemplates"] = () =>
    Effect.succeed(BOT_TEMPLATES as ReadonlyArray<BotTemplate>);

  const saveCustomTemplate: BotService["Service"]["saveCustomTemplate"] = (input) =>
    repository.saveCustomTemplate(input);

  const listCustomTemplates: BotService["Service"]["listCustomTemplates"] = () =>
    repository.listCustomTemplates();

  const deleteCustomTemplate: BotService["Service"]["deleteCustomTemplate"] = (templateId) =>
    repository.deleteCustomTemplate(templateId);

  return BotService.of({
    createBotBlank,
    createBotFromTemplate,
    createBotFromCustomTemplate,
    copyBot,
    openOrGetHomeChat,
    resetHomeChat,
    openSideChat,
    closeSideChat,
    readHomeFile,
    writeHomeFile,
    listMemoryRevisions,
    undoMemoryRevision,
    createItem,
    listItems,
    updateItem,
    addItemComment,
    linkItemResource,
    upsertWait,
    resolveWait,
    getBotNow,
    handOffThreadToBot,
    listTemplates,
    saveCustomTemplate,
    listCustomTemplates,
    deleteCustomTemplate,
  });
});

export class BotService extends Context.Service<
  BotService,
  {
    readonly createBotBlank: (
      input: CreateBotBlankInput,
    ) => Effect.Effect<BotCreationResult, BotRepository.BotRepositoryError>;
    readonly createBotFromTemplate: (
      input: CreateBotFromTemplateInput,
    ) => Effect.Effect<BotCreationResult, BotRepository.BotRepositoryError>;
    readonly createBotFromCustomTemplate: (
      input: CreateBotFromCustomTemplateInput,
    ) => Effect.Effect<BotCreationResult, BotRepository.BotRepositoryError>;
    readonly copyBot: (
      input: CopyBotInput,
    ) => Effect.Effect<BotCreationResult, BotRepository.BotRepositoryError>;
    readonly openOrGetHomeChat: (
      botId: string,
    ) => Effect.Effect<BotRepository.ChatRecord, BotRepository.BotRepositoryError>;
    readonly resetHomeChat: (
      botId: string,
      options?: ResetHomeChatOptions,
    ) => Effect.Effect<BotRepository.ResetHomeChatResult, BotRepository.BotRepositoryError>;
    readonly openSideChat: (
      botId: string,
      title: string,
    ) => Effect.Effect<BotRepository.ChatRecord, BotRepository.BotRepositoryError>;
    readonly closeSideChat: (
      input: CloseSideChatInput,
    ) => Effect.Effect<CloseSideChatResult, BotRepository.BotRepositoryError>;
    readonly readHomeFile: (
      botId: string,
      path: string,
    ) => Effect.Effect<BotRepository.HomeFileReadResult, BotRepository.BotRepositoryError>;
    readonly writeHomeFile: (
      input: BotRepository.WriteHomeFileInput,
    ) => Effect.Effect<BotRepository.WriteHomeFileResult, BotRepository.BotRepositoryError>;
    readonly listMemoryRevisions: (
      botId: string,
      options?: BotRepository.ListMemoryRevisionsOptions,
    ) => Effect.Effect<
      ReadonlyArray<BotRepository.MemoryRevisionRecord>,
      BotRepository.BotRepositoryError
    >;
    readonly undoMemoryRevision: (
      input: BotRepository.UndoMemoryRevisionInput,
    ) => Effect.Effect<BotRepository.UndoMemoryRevisionResult, BotRepository.BotRepositoryError>;
    readonly createItem: (
      input: BotRepository.CreateItemInput,
    ) => Effect.Effect<BotRepository.ItemRecord, BotRepository.BotRepositoryError>;
    readonly listItems: (
      botId: string,
      options?: BotRepository.ListItemsOptions,
    ) => Effect.Effect<ReadonlyArray<BotRepository.ItemRecord>, BotRepository.BotRepositoryError>;
    readonly updateItem: (
      input: BotRepository.UpdateItemInput,
    ) => Effect.Effect<BotRepository.ItemRecord, BotRepository.BotRepositoryError>;
    readonly addItemComment: (
      input: BotRepository.AddItemCommentInput,
    ) => Effect.Effect<BotRepository.ItemCommentRecord, BotRepository.BotRepositoryError>;
    readonly linkItemResource: (
      input: BotRepository.LinkItemResourceInput,
    ) => Effect.Effect<BotRepository.ItemLinkRecord, BotRepository.BotRepositoryError>;
    readonly upsertWait: (
      input: BotRepository.UpsertWaitInput,
    ) => Effect.Effect<BotRepository.WaitRecord, BotRepository.BotRepositoryError>;
    readonly resolveWait: (
      input: string | BotRepository.ResolveWaitInput,
    ) => Effect.Effect<BotRepository.WaitRecord, BotRepository.BotRepositoryError>;
    readonly getBotNow: (
      botId: string,
      input?: BotNowInput,
    ) => Effect.Effect<BotNow, BotRepository.BotRepositoryError>;
    readonly handOffThreadToBot: (
      steps: HandOverThreadSteps,
    ) => Effect.Effect<HandOverThreadOutcome>;
    readonly listTemplates: () => Effect.Effect<ReadonlyArray<BotTemplate>>;
    readonly saveCustomTemplate: (
      input: SaveCustomTemplateInput,
    ) => Effect.Effect<BotRepository.CustomTemplateRecord, BotRepository.BotRepositoryError>;
    readonly listCustomTemplates: () => Effect.Effect<
      ReadonlyArray<BotRepository.CustomTemplateRecord>,
      BotRepository.BotRepositoryError
    >;
    readonly deleteCustomTemplate: (
      templateId: string,
    ) => Effect.Effect<boolean, BotRepository.BotRepositoryError>;
  }
>()("t3/bots/runtime/BotService") {}

export const layer: Layer.Layer<BotService, never, BotRepository.BotRepository> = Layer.effect(
  BotService,
  make,
);
