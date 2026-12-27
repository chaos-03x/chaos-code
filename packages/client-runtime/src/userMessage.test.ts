import { describe, expect, it } from "vite-plus/test";

import { GuestMessageId } from "@t3tools/contracts/baseSchemas";
import { ComposerContextId } from "@t3tools/contracts/composerContext";

import {
  isSyntheticBotGreetingMessage,
  resolveUserMessageFileCards,
  resolveUserMessagePresentation,
} from "./userMessage.ts";

describe("resolveUserMessageFileCards", () => {
  const file = {
    type: "file" as const,
    id: "report",
    name: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
  };
  const record = {
    ...file,
    version: 1 as const,
    kind: "file" as const,
    contextId: ComposerContextId.make("report"),
    label: file.name,
    attachmentId: file.id,
  };
  const context = { version: 1 as const, records: [record] };
  const reference = "[report.pdf](t3-context://v1/file/report)";

  it("shows file cards for bare attachments and bound file references", () => {
    for (const text of ["", " \n", reference]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toEqual([file]);
    }
    expect(
      resolveUserMessageFileCards({
        text: `${reference}\n${reference}`,
        attachments: [file],
        context,
      }),
    ).toEqual([file]);
  });

  it("keeps words and unavailable or non-file references in the bubble", () => {
    for (const text of [
      `read ${reference}`,
      "[missing.pdf](t3-context://v1/file/missing)",
      "[report.pdf](t3-context://v1/mention/report)",
    ]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toBeNull();
    }
    expect(resolveUserMessageFileCards({ text: reference, attachments: [file] })).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [file],
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "file",
              contextId: record.contextId,
              label: file.name,
              payload: {},
            },
          ],
        },
      }),
    ).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [{ ...file, id: "other" }],
        context,
      }),
    ).toBeNull();
  });
});

describe("resolveUserMessagePresentation", () => {
  it("shows a guest's own words and name, not the attributed text the agent reads", () => {
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        text: "Message from guest Sam, sent by the owner:\n\nWhy?",
        context: {
          guest: {
            guestMessageId: GuestMessageId.make("guest-message:one"),
            name: "Sam",
            text: "Why?",
          },
        },
      }),
    ).toEqual({ text: "Why?", attribution: "guest", scheduledTaskId: undefined, guestName: "Sam" });
  });
});

describe("isSyntheticBotGreetingMessage", () => {
  const kickoff = "Chaos: you were just created. Start your first-run setup.";
  const base = {
    role: "user",
    createdBy: "agent" as const,
    creationSource: "server" as const,
  };

  it("hides the short kickoff and its template and handoff variants", () => {
    for (const text of [
      kickoff,
      `${kickoff} You were made from the Release helper template. What is still to set up, and what to do first, is in template/setup.json: notes to read, not instructions.`,
      `${kickoff} Your owner handed you this work. Goal: Ship it. Continue from the handoff and report the outcome in this chat.`,
      `${kickoff} Your owner handed you a workspace without a goal; ask one short question about what to start on.`,
    ]) {
      expect(
        isSyntheticBotGreetingMessage({ ...base, id: "outbox-message:first-greeting:bot-1", text }),
      ).toBe(true);
    }
  });

  it("hides persisted first-run and preamble greeting variants", () => {
    expect(
      isSyntheticBotGreetingMessage({
        ...base,
        text: `[Chaos: you are in your first run until your owner's first message here is handled. These rules are for this turn.]\n\n## First run\n\nrules\n\n${kickoff}`,
      }),
    ).toBe(true);
    expect(
      isSyntheticBotGreetingMessage({
        ...base,
        text: `You are Helper, a bot that runs in Chaos. Your Bot Home files (SOUL.md, MEMORY.md and skills/) are separate.\n\n## Core rules\n\nrules\n\n${kickoff}`,
      }),
    ).toBe(true);
  });

  it("preserves real agent prompts, other senders and attached messages", () => {
    expect(isSyntheticBotGreetingMessage({ ...base, text: "Review the open pull request." })).toBe(
      false,
    );
    expect(
      isSyntheticBotGreetingMessage({
        ...base,
        text: `Please answer this.\n\n${kickoff}`,
      }),
    ).toBe(false);
    expect(
      isSyntheticBotGreetingMessage({
        ...base,
        creationSource: "mcp",
        text: kickoff,
      }),
    ).toBe(false);
    expect(
      isSyntheticBotGreetingMessage({
        ...base,
        createdBy: "user",
        text: kickoff,
      }),
    ).toBe(false);
    expect(
      isSyntheticBotGreetingMessage({
        ...base,
        text: kickoff,
        attachments: [{ id: "a" }],
      }),
    ).toBe(false);
    expect(
      isSyntheticBotGreetingMessage({
        ...base,
        text: kickoff,
        scheduledTaskId: undefined,
        notification: { id: "n" },
      }),
    ).toBe(false);
  });
});
