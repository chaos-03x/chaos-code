// oxlint-disable effecttsgo/node-builtin-import -- builds temporary fixture trees and spawns the plain ESM guardrail script
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, describe, expect, it } from "vite-plus/test";

// @ts-expect-error -- plain ESM guardrail script has no declaration file
import { checkBotUiGrammar } from "./check-bot-ui-grammar.mjs";

type Surface = "web" | "mobile" | "all";

type Violation = {
  readonly rule: string;
  readonly file: string;
  readonly line?: number;
  readonly message: string;
};

type CheckResult = {
  readonly id: string;
  readonly title: string;
  readonly ok: boolean;
  readonly violations: ReadonlyArray<{
    readonly file: string;
    readonly line?: number;
    readonly message: string;
  }>;
};

type GrammarCheckResult = {
  readonly ok: boolean;
  readonly summary: {
    readonly checks: number;
    readonly passed: number;
    readonly failed: number;
    readonly violations: number;
    readonly webFiles: number;
    readonly mobileFiles: number;
  };
  readonly checks: ReadonlyArray<CheckResult>;
  readonly violations: ReadonlyArray<Violation>;
};

const checkGrammar = checkBotUiGrammar as (options?: {
  repoRoot?: string;
  surface?: Surface;
}) => GrammarCheckResult;

const SCRIPT_PATH = NodePath.resolve(import.meta.dirname, "check-bot-ui-grammar.mjs");
const tempDirs: string[] = [];

afterAll(() => {
  for (const directory of tempDirs) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

const WEB_CREATE_DIALOG_PATH = "apps/web/src/components/bots/BotCreateDialog.tsx";
const WEB_HOME_PANEL_PATH = "apps/web/src/components/bots/BotHomePanel.tsx";
const WEB_MACHINE_SWITCHER_PATH = "apps/web/src/components/bots/BotMachineSwitcher.tsx";
const WEB_HAND_TO_BOT_PATH = "apps/web/src/components/bots/HandToBotDialog.tsx";
const WEB_SIDEBAR_PATH = "apps/web/src/components/bots/BotSidebarSection.tsx";
const WEB_TOP_BAR_PATH = "apps/web/src/components/bots/BotTopBar.tsx";
const WEB_MACHINE_PANEL_PATH = "apps/web/src/components/bots/settings/BotMachineAuthorityPanel.tsx";
const WEB_MODEL_EDITOR_PATH = "apps/web/src/components/bots/settings/BotModelDefaultsEditor.tsx";
const WEB_SETTINGS_MODAL_PATH = "apps/web/src/components/bots/settings/BotSettingsModal.tsx";
const MOBILE_HOME_PATH = "apps/mobile/src/features/bots/BotHomeScreen.tsx";
const MOBILE_SETTINGS_PATH = "apps/mobile/src/features/bots/BotSettingsScreen.tsx";
const MOBILE_PRIMITIVES_PATH = "apps/mobile/src/features/bots/sections/botSectionPrimitives.tsx";
const MOBILE_PROFILE_PATH = "apps/mobile/src/features/bots/sections/BotProfileSection.tsx";
const MOBILE_MODEL_EDITOR_PATH =
  "apps/mobile/src/features/bots/sections/BotModelDefaultsEditor.tsx";
const MOBILE_FRAME_PATH = "apps/mobile/src/features/bots/sections/BotSectionFrame.tsx";
const MOBILE_CREATE_PATH = "apps/mobile/src/features/bots/BotCreateScreen.tsx";

const WEB_CREATE_DIALOG_IMPORT = `import {
  botTemplateCopy,
  resolveBotTemplatePreview,
} from "@t3tools/client-runtime/bots";`;

const BASE_FIXTURE_FILES: Record<string, string> = {
  [WEB_CREATE_DIALOG_PATH]: `${WEB_CREATE_DIALOG_IMPORT}
import { formatBotIntegrationLabel } from "./botPanelPrimitives";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Empty } from "../ui/empty";
import { useSaveFeedback } from "../settings/SaveFeedback";
import { useMcpCatalogServerDialog } from "../settings/McpServerDialog";

export function BotCreateDialog({ connectors = ["github"] }: { connectors?: string[] }) {
  const save = useSaveFeedback();
  const servers = useMcpCatalogServerDialog();
  void botTemplateCopy;
  void resolveBotTemplatePreview;
  void save;
  void servers;
  return (
    <div>
      <InputGroup>
        <InputGroupAddon />
        <InputGroupInput />
      </InputGroup>
      <Empty />
      {connectors.map((connector) => (
        <span key={connector}>{formatBotIntegrationLabel(connector)}</span>
      ))}
    </div>
  );
}
`,
  [WEB_HOME_PANEL_PATH]: `import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";

export function BotHomePanel() {
  return (
    <div className="shadow-none">
      <ThreadDetailsSection />
    </div>
  );
}
`,
  [WEB_MACHINE_SWITCHER_PATH]: `import { Button } from "../ui/button";

export function BotMachineSwitcher() {
  return <Button variant="ghost-muted">Switch</Button>;
}
`,
  [WEB_HAND_TO_BOT_PATH]: `export function HandToBotDialog() {
  return <div>Hand off</div>;
}
`,
  [WEB_SIDEBAR_PATH]: `export function BotSidebarSection() {
  return <div data-testid="bot-sidebar">Bots</div>;
}
`,
  [WEB_TOP_BAR_PATH]: `export function BotTopBar() {
  return <div>Bots</div>;
}
`,
  [WEB_MACHINE_PANEL_PATH]: `import { Button } from "../../ui/button";

export function BotMachineAuthorityPanel() {
  return <Button size="sm">Done</Button>;
}
`,
  [WEB_MODEL_EDITOR_PATH]: `import { Button } from "../../ui/button";

export function BotModelDefaultsEditor() {
  return <Button size="sm">Reset</Button>;
}
`,
  [MOBILE_HOME_PATH]: `import { NativeScrollView } from "../../../components/ui/NativeScrollView";

export function BotHomeScreen() {
  return <NativeScrollView />;
}
`,
  [MOBILE_SETTINGS_PATH]: `export function BotSettingsScreen() {
  return <div />;
}
`,
  [MOBILE_PRIMITIVES_PATH]: `import { View } from "react-native";

export function BotCard(props: { children: unknown }) {
  return <View className="gap-2">{props.children}</View>;
}
`,
  [MOBILE_PROFILE_PATH]: `import { Button } from "../../../components/ui/Button";

export function BotProfileSection() {
  return <Button label="Done" tone="text" onPress={() => {}} />;
}
`,
  [MOBILE_MODEL_EDITOR_PATH]: `import { Button } from "../../../components/ui/Button";

export function BotModelDefaultsEditor() {
  return <Button label="Reset" tone="text" onPress={() => {}} />;
}
`,
  [MOBILE_FRAME_PATH]: `import { NativeScrollView } from "../../../components/ui/NativeScrollView";
import { useSafeAreaInsets } from "react-native-safe-area-context";

export function BotSectionFrame(props: { children: unknown }) {
  const insets = useSafeAreaInsets();
  return (
    <NativeScrollView contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 40 }}>
      {props.children}
    </NativeScrollView>
  );
}
`,
  [MOBILE_CREATE_PATH]: `import { botTemplateCopy, resolveBotTemplatePreview } from "@t3tools/client-runtime/bots";
import { ListSection } from "../../components/ui/ListSection";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { SearchField } from "../../components/ui/SearchField";
import { EmptyState } from "../../components/ui/EmptyState";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Menu } from "../../components/ui/Menu";

export function BotCreateScreen() {
  return null;
}
`,
};

function createFixture(overrides: Record<string, string | null> = {}): string {
  const repoRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bot-ui-grammar-"));
  tempDirs.push(repoRoot);
  const files = { ...BASE_FIXTURE_FILES, ...overrides };
  for (const [relativePath, content] of Object.entries(files)) {
    if (content === null) continue;
    const absolutePath = NodePath.join(repoRoot, relativePath);
    NodeFS.mkdirSync(NodePath.dirname(absolutePath), { recursive: true });
    NodeFS.writeFileSync(absolutePath, content, "utf8");
  }
  return repoRoot;
}

function createMobileFrameSource(paddingBottom: string): string {
  return `import { NativeScrollView } from "../../../components/ui/NativeScrollView";
import { useSafeAreaInsets } from "react-native-safe-area-context";

export function BotSectionFrame(props: { children: unknown }) {
  const insets = useSafeAreaInsets();
  return (
    <NativeScrollView contentContainerStyle={{ paddingBottom: ${paddingBottom} }}>
      {props.children}
    </NativeScrollView>
  );
}
`;
}

function violationsForRule(result: GrammarCheckResult, rule: string): ReadonlyArray<Violation> {
  return result.violations.filter((violation) => violation.rule === rule);
}

describe("check-bot-ui-grammar", () => {
  it("passes a compliant Web + Mobile fixture tree for --surface all", () => {
    const result = checkGrammar({ repoRoot: createFixture() });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.summary.failed).toBe(0);
    expect(result.summary.webFiles).toBe(8);
    expect(result.summary.mobileFiles).toBe(7);
    expect(result.summary.checks).toBe(27);
  });

  it("supports --surface web and --surface mobile scoping", () => {
    const web = checkGrammar({ repoRoot: createFixture(), surface: "web" });
    expect(web.ok).toBe(true);
    expect(web.summary.webFiles).toBe(8);
    expect(web.summary.mobileFiles).toBe(0);
    expect(web.summary.checks).toBe(18);
    expect(web.checks.every((check) => check.id.startsWith("web/"))).toBe(true);

    const mobile = checkGrammar({ repoRoot: createFixture(), surface: "mobile" });
    expect(mobile.ok).toBe(true);
    expect(mobile.summary.webFiles).toBe(0);
    expect(mobile.summary.mobileFiles).toBe(7);
    expect(mobile.summary.checks).toBe(9);
    expect(mobile.checks.every((check) => check.id.startsWith("mobile/"))).toBe(true);
  });

  it("ignores comments before scanning source rules", () => {
    const base = BASE_FIXTURE_FILES[WEB_MACHINE_PANEL_PATH] ?? "";
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_MACHINE_PANEL_PATH]: base.replace(
          "<Button",
          `// <SettingsGroup /> border-dashed shadow-sm variant="outline"
/* <input aria-label="ignored" />
   <ToggleGroup />
   Platform.OS */
<Button`,
        ),
        [MOBILE_HOME_PATH]: `import { NativeScrollView } from "../../../components/ui/NativeScrollView";
// <ScrollView><div /></ScrollView>
/* Platform.OS; <input /> */
export function BotHomeScreen() {
  return <NativeScrollView />;
}
`,
      }),
    });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it("does not treat // inside regex literals as a line comment", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_MACHINE_PANEL_PATH]: `import { Button } from "../../ui/button";

export function BotMachineAuthorityPanel() {
  const sameLine = /https?:\\/\\//i; const a = <SettingsGroup />;
  const re = /https?:\\/\\//i;
  const b = <SettingsGroup />;
  return <Button size="sm">Done</Button>;
}
`,
        [MOBILE_HOME_PATH]: `import { NativeScrollView } from "../../../components/ui/NativeScrollView";

export function BotHomeScreen() {
  const re = /https?:\\/\\//i; return <ScrollView />;
}
`,
      }),
    });
    expect(result.ok).toBe(false);
    expect(violationsForRule(result, "web/right-panel-no-settings-group")).toHaveLength(2);
    expect(violationsForRule(result, "mobile/no-raw-scroll-view")).toHaveLength(1);
  });

  it("preserves line numbers when stripping multiline comments", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_MACHINE_PANEL_PATH]: `import { Button } from "../../ui/button";

/* line 3
   line 4
   line 5 */
export function BotMachineAuthorityPanel() {
  return (
    <div>
      <SettingsGroup />
    </div>
  );
}
`,
      }),
    });
    expect(result.ok).toBe(false);
    const violations = violationsForRule(result, "web/right-panel-no-settings-group");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.line).toBe(9);
  });

  it("isolates violations to the selected surface", () => {
    const webViolationBase = BASE_FIXTURE_FILES[WEB_MACHINE_PANEL_PATH] ?? "";
    const mobileViolation = `export function BotSettingsScreen() {
  const ios = Platform.OS === "ios";
  return <div>{String(ios)}</div>;
}
`;
    const repoRoot = createFixture({
      [WEB_MACHINE_PANEL_PATH]: webViolationBase.replace(
        '<Button size="sm">Done</Button>',
        "<SettingsGroup />",
      ),
      [MOBILE_SETTINGS_PATH]: mobileViolation,
    });

    const web = checkGrammar({ repoRoot, surface: "web" });
    expect(web.ok).toBe(false);
    expect(violationsForRule(web, "web/right-panel-no-settings-group")).toHaveLength(1);
    expect(web.violations.some((violation) => violation.rule.startsWith("mobile/"))).toBe(false);

    const mobile = checkGrammar({ repoRoot, surface: "mobile" });
    expect(mobile.ok).toBe(false);
    expect(violationsForRule(mobile, "mobile/no-platform-branching")).toHaveLength(1);
    expect(mobile.violations.some((violation) => violation.rule.startsWith("web/"))).toBe(false);

    const all = checkGrammar({ repoRoot, surface: "all" });
    expect(all.ok).toBe(false);
    expect(violationsForRule(all, "web/right-panel-no-settings-group")).toHaveLength(1);
    expect(violationsForRule(all, "mobile/no-platform-branching")).toHaveLength(1);
  });

  it("fails on a raw <input> element in Web bots", () => {
    const base = BASE_FIXTURE_FILES[WEB_CREATE_DIALOG_PATH] ?? "";
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_CREATE_DIALOG_PATH]: base.replace("<Empty />", '<input aria-label="Search" />'),
      }),
    });
    expect(result.ok).toBe(false);
    const violations = violationsForRule(result, "web/no-raw-input");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain("raw <input>");
  });

  it("allows raw <button> elements in Web bots", () => {
    const base = BASE_FIXTURE_FILES[WEB_MACHINE_PANEL_PATH] ?? "";
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_MACHINE_PANEL_PATH]: base.replace(
          '<Button size="sm">Done</Button>',
          "<button>Done</button>",
        ),
      }),
      surface: "web",
    });
    expect(result.ok).toBe(true);
    expect(result.checks.some((check) => check.id === "web/no-raw-button")).toBe(false);
  });

  it("fails on border-dashed classes in Web bots", () => {
    const base = BASE_FIXTURE_FILES[WEB_CREATE_DIALOG_PATH] ?? "";
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_CREATE_DIALOG_PATH]: base.replace(
          "<Empty />",
          '<Empty className="border border-dashed" />',
        ),
      }),
    });
    expect(result.ok).toBe(false);
    const violations = violationsForRule(result, "web/no-border-dashed");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain("border-dashed");
  });

  it("fails on legacy primary Save buttons in Web settings", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_MACHINE_PANEL_PATH]: `import { Button } from "../../ui/button";

export function BotMachineAuthorityPanel() {
  return (
    <Button variant="default" data-testid="bot-general-save">
      Save
    </Button>
  );
}
`,
        [WEB_MODEL_EDITOR_PATH]: `import { Button } from "../../ui/button";

export function BotModelDefaultsEditor() {
  return (
    <Button variant="default" data-testid="bot-model-defaults-save">
      Save
    </Button>
  );
}
`,
      }),
    });
    expect(result.ok).toBe(false);
    const violations = violationsForRule(result, "web/no-legacy-save-buttons");
    expect(violations).toHaveLength(2);
    expect(violations.map((violation) => violation.message).join("\n")).toContain(
      "bot-general-save",
    );
    expect(violations.map((violation) => violation.message).join("\n")).toContain(
      "bot-model-defaults-save",
    );
  });

  it("fails when a required Web native primitive is not imported", () => {
    const base = BASE_FIXTURE_FILES[WEB_CREATE_DIALOG_PATH] ?? "";
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_CREATE_DIALOG_PATH]: base.replace(
          'import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";\n',
          "",
        ),
      }),
    });
    expect(result.ok).toBe(false);
    const violations = violationsForRule(result, "web/required-primitives");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain("InputGroup");
  });

  it("fails on a relative botTemplateCopy import in BotCreateDialog", () => {
    const base = BASE_FIXTURE_FILES[WEB_CREATE_DIALOG_PATH] ?? "";
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_CREATE_DIALOG_PATH]: base.replace(
          WEB_CREATE_DIALOG_IMPORT,
          'import { botTemplateCopy } from "../../../../../packages/client-runtime/src/bots/botTemplateCopy";',
        ),
      }),
    });
    expect(result.ok).toBe(false);
    const violations = violationsForRule(result, "web/template-copy-import");
    expect(violations.length).toBeGreaterThanOrEqual(1);
    expect(violations.map((violation) => violation.message).join("\n")).toContain(
      "@t3tools/client-runtime/bots",
    );
    expect(violations.some((violation) => violation.message.includes("relative path"))).toBe(true);
  });

  it("fails on forbidden constructs in narrow Web right panels", () => {
    const base = BASE_FIXTURE_FILES[WEB_MACHINE_PANEL_PATH] ?? "";
    const repoRoot = createFixture({
      [WEB_MACHINE_PANEL_PATH]: base.replace(
        '<Button size="sm">Done</Button>',
        `<div>
        <SettingsGroup />
        <div className="shadow-sm" />
        <Button variant="outline">A</Button>
        <Button variant='outline'>B</Button>
        <Badge variant="outline">New</Badge>
        <div className="rounded-lg border border-border" />
        <div className="border rounded-xl" />
        {String(SETTINGS_PICKER_TRIGGER_CLASSNAME)}
      </div>`,
      ),
    });
    const result = checkGrammar({ repoRoot });
    expect(result.ok).toBe(false);
    expect(violationsForRule(result, "web/right-panel-no-settings-group")).toHaveLength(1);
    expect(violationsForRule(result, "web/right-panel-no-settings-picker-trigger")).toHaveLength(1);
    expect(violationsForRule(result, "web/right-panel-no-shadow")).toHaveLength(1);
    expect(violationsForRule(result, "web/right-panel-no-outline-variant")).toHaveLength(3);
    expect(violationsForRule(result, "web/right-panel-no-outline-badge")).toHaveLength(1);
    expect(violationsForRule(result, "web/right-panel-no-adhoc-card-border")).toHaveLength(2);
  });

  it("allows shadow-none while rejecting arbitrary shadow classes in narrow panels", () => {
    const base = BASE_FIXTURE_FILES[WEB_HOME_PANEL_PATH] ?? "";
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_HOME_PANEL_PATH]: base.replace(
          'className="shadow-none"',
          'className="shadow-none shadow-[0_1px_2px_rgba(0,0,0,0.1)]"',
        ),
      }),
    });
    expect(result.ok).toBe(false);
    const violations = violationsForRule(result, "web/right-panel-no-shadow");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain("shadow-[0_1px_2px_rgba(0,0,0,0.1)]");
  });

  it("exempts only the data-app-modal Popup shell in BotSettingsModal", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_SETTINGS_MODAL_PATH]: `import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

export function BotSettingsModal() {
  return (
    <DialogPrimitive.Popup
      data-app-modal=""
      data-testid="bot-settings-modal"
      className="sm:rounded-2xl sm:border sm:shadow-2xl/40"
    >
      <div />
    </DialogPrimitive.Popup>
  );
}
`,
      }),
      surface: "web",
    });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it("still fails on stray shadow and ad-hoc card borders inside BotSettingsModal", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_SETTINGS_MODAL_PATH]: `import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

export function BotSettingsModal() {
  return (
    <DialogPrimitive.Popup
      data-app-modal=""
      data-testid="bot-settings-modal"
      className="sm:rounded-2xl sm:border sm:shadow-2xl/40"
    >
      <div className="rounded-xl border shadow-sm" />
    </DialogPrimitive.Popup>
  );
}
`,
      }),
      surface: "web",
    });
    expect(result.ok).toBe(false);
    expect(violationsForRule(result, "web/right-panel-no-shadow")).toHaveLength(1);
    expect(violationsForRule(result, "web/right-panel-no-shadow")[0]?.message).toContain(
      "shadow-sm",
    );
    expect(violationsForRule(result, "web/right-panel-no-adhoc-card-border")).toHaveLength(1);
  });

  it("does not exempt other narrow-panel rules inside BotSettingsModal", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_SETTINGS_MODAL_PATH]: `import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";

export function BotSettingsModal() {
  return (
    <DialogPrimitive.Popup
      data-app-modal=""
      className="sm:rounded-2xl sm:border sm:shadow-2xl/40"
    >
      <SettingsGroup />
      <Button variant="outline">Outline</Button>
      <Badge variant="outline">New</Badge>
      {String(SETTINGS_PICKER_TRIGGER_CLASSNAME)}
    </DialogPrimitive.Popup>
  );
}
`,
      }),
      surface: "web",
    });
    expect(result.ok).toBe(false);
    expect(violationsForRule(result, "web/right-panel-no-shadow")).toHaveLength(0);
    expect(violationsForRule(result, "web/right-panel-no-adhoc-card-border")).toHaveLength(0);
    expect(violationsForRule(result, "web/right-panel-no-settings-group")).toHaveLength(1);
    expect(violationsForRule(result, "web/right-panel-no-outline-variant")).toHaveLength(2);
    expect(violationsForRule(result, "web/right-panel-no-outline-badge")).toHaveLength(1);
    expect(violationsForRule(result, "web/right-panel-no-settings-picker-trigger")).toHaveLength(1);
  });

  it("does not exempt a Popup shell without data-app-modal", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_SETTINGS_MODAL_PATH]: `import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

export function BotSettingsModal() {
  return (
    <DialogPrimitive.Popup className="sm:rounded-2xl sm:border sm:shadow-2xl/40">
      <div />
    </DialogPrimitive.Popup>
  );
}
`,
      }),
      surface: "web",
    });
    expect(result.ok).toBe(false);
    expect(violationsForRule(result, "web/right-panel-no-shadow")).toHaveLength(1);
    expect(violationsForRule(result, "web/right-panel-no-adhoc-card-border")).toHaveLength(1);
  });

  it("applies narrow panel rules to BotHomePanel and BotMachineSwitcher too", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_HOME_PANEL_PATH]: `import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";

export function BotHomePanel() {
  return (
    <div>
      <SettingsGroup />
      <ThreadDetailsSection />
    </div>
  );
}
`,
        [WEB_MACHINE_SWITCHER_PATH]: `import { Button } from "../ui/button";

export function BotMachineSwitcher() {
  return <Button variant="outline">Switch</Button>;
}
`,
      }),
    });
    expect(result.ok).toBe(false);
    expect(violationsForRule(result, "web/right-panel-no-settings-group")).toHaveLength(1);
    expect(violationsForRule(result, "web/right-panel-no-outline-variant")).toHaveLength(1);
  });

  it("fails on <ToggleGroup> and outline Badge in Bot dialogs", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_HAND_TO_BOT_PATH]: `export function HandToBotDialog() {
  return (
    <div>
      <ToggleGroup />
      <Badge variant="outline">Beta</Badge>
    </div>
  );
}
`,
      }),
    });
    expect(result.ok).toBe(false);
    expect(violationsForRule(result, "web/dialog-no-toggle-group")).toHaveLength(1);
    expect(violationsForRule(result, "web/dialog-no-outline-badge")).toHaveLength(1);
  });

  it("requires BotCreateDialog to format connector labels with formatBotIntegrationLabel", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_CREATE_DIALOG_PATH]: `import { InputGroup } from "../ui/input-group";
import { Empty } from "../ui/empty";
import { useSaveFeedback } from "../settings/SaveFeedback";
import { useMcpCatalogServerDialog } from "../settings/McpServerDialog";

export function BotCreateDialog({ connectors = ["github"] }: { connectors?: string[] }) {
  void useSaveFeedback;
  void useMcpCatalogServerDialog;
  void InputGroup;
  void Empty;
  return (
    <div>
      {connectors.map((connector) => (
        <span key={connector}>{connector}</span>
      ))}
    </div>
  );
}
`,
      }),
    });
    expect(result.ok).toBe(false);
    const violations = violationsForRule(result, "web/create-dialog-integration-labels");
    expect(violations).toHaveLength(3);
    const messages = violations.map((violation) => violation.message).join("\n");
    expect(messages).toContain("import formatBotIntegrationLabel");
    expect(messages).toContain("call formatBotIntegrationLabel");
    expect(messages).toContain("raw {connector}");
  });

  it("fails on legacy sidebar composition and test ids", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [WEB_SIDEBAR_PATH]: `export function BotSidebarSection() {
  return (
    <div data-testid="bot-sidebar-projects">
      <CollapsibleSectionHeader />
    </div>
  );
}
`,
        [WEB_TOP_BAR_PATH]: `export function BotTopBar() {
  return (
    <div data-testid="bot-sidebar-nav-search">
      <CollapsibleSectionHeader />
    </div>
  );
}
`,
      }),
    });
    expect(result.ok).toBe(false);
    expect(violationsForRule(result, "web/sidebar-no-collapsible-header")).toHaveLength(2);
    expect(violationsForRule(result, "web/sidebar-no-legacy-projects-id")).toHaveLength(1);
    expect(violationsForRule(result, "web/sidebar-no-legacy-search-id")).toHaveLength(1);
  });

  it("fails on a heavy Mobile BotCard wrapper", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [MOBILE_PRIMITIVES_PATH]: `import { View } from "react-native";

export function BotCard(props: { children: unknown }) {
  return (
    <View className="rounded-[18px] border border-border bg-card">{props.children}</View>
  );
}
`,
      }),
    });
    expect(result.ok).toBe(false);
    const violations = violationsForRule(result, "mobile/no-heavy-bot-card");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain("rounded-[18px] border");
  });

  it("fails on legacy primary Save buttons in Mobile profile and model defaults", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [MOBILE_PROFILE_PATH]: `import { Button } from "../../../components/ui/Button";

export function BotProfileSection() {
  return (
    <Button
      label={busy ? "Saving…" : "Save changes"}
      tone="primary"
      onPress={() => {}}
    />
  );
}
`,
        [MOBILE_MODEL_EDITOR_PATH]: `import { Button } from "../../../components/ui/Button";

export function BotModelDefaultsEditor() {
  return (
    <Button
      label="Save model defaults"
      tone="primary"
      onPress={() => {}}
    />
  );
}
`,
      }),
    });
    expect(result.ok).toBe(false);
    const violations = violationsForRule(result, "mobile/no-primary-save-buttons");
    expect(violations).toHaveLength(2);
    expect(violations.map((violation) => violation.message).join("\n")).toContain("Save changes");
    expect(violations.map((violation) => violation.message).join("\n")).toContain(
      "Save model defaults",
    );
  });

  it("fails when BotSectionFrame drops the >=32px bottom safe-area buffer", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [MOBILE_FRAME_PATH]: createMobileFrameSource("Math.max(insets.bottom, 24) + 4"),
      }),
    });
    expect(result.ok).toBe(false);
    const violations = violationsForRule(result, "mobile/bottom-safe-area-buffer");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain("32px");
  });

  it.each([
    { expression: "32 + insets.bottom", ok: true },
    { expression: "40 + insets.bottom", ok: true },
    { expression: "insets.bottom + 40", ok: true },
    { expression: "Math.max(insets.bottom, 24) + 40", ok: true },
    { expression: "Math.max(insets.bottom, 32)", ok: false },
    { expression: "Math.max(insets.bottom, 24) + 8", ok: false },
    { expression: "insets.bottom + 32\n  - 24", ok: false },
    { expression: "insets.bottom + 32 - 24", ok: false },
    { expression: "insets.bottom + 16", ok: false },
    { expression: "Math.max(insets.bottom, 16) + 32 - 24", ok: false },
  ])("evaluates the bottom safe-area buffer for $expression", ({ expression, ok }) => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [MOBILE_FRAME_PATH]: createMobileFrameSource(expression),
      }),
      surface: "mobile",
    });
    const violations = violationsForRule(result, "mobile/bottom-safe-area-buffer");
    expect(violations).toHaveLength(ok ? 0 : 1);
    expect(result.ok).toBe(ok);
  });

  it("fails when a required Mobile primitive is not imported", () => {
    const base = BASE_FIXTURE_FILES[MOBILE_CREATE_PATH] ?? "";
    const result = checkGrammar({
      repoRoot: createFixture({
        [MOBILE_CREATE_PATH]: base.replace(
          'import { SegmentedControl } from "../../components/ui/SegmentedControl";\n',
          "",
        ),
      }),
    });
    expect(result.ok).toBe(false);
    const violations = violationsForRule(result, "mobile/required-primitives");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain("SegmentedControl");
  });

  it("requires ListSection/SettingsSection and ListInputRow and rejects the legacy FormSection fixture", () => {
    const base = BASE_FIXTURE_FILES[MOBILE_CREATE_PATH] ?? "";
    const result = checkGrammar({
      repoRoot: createFixture({
        [MOBILE_CREATE_PATH]: base
          .replace('import { ListSection } from "../../components/ui/ListSection";\n', "")
          .replace('import { ListInputRow } from "../../components/ui/ListInputRow";\n', ""),
      }),
    });
    expect(result.ok).toBe(false);
    const violations = violationsForRule(result, "mobile/required-primitives");
    expect(violations).toHaveLength(2);
    const messages = violations.map((violation) => violation.message).join("\n");
    expect(messages).toContain("ListSection or SettingsSection");
    expect(messages).toContain("ListInputRow");

    const settingsSectionAlternative = checkGrammar({
      repoRoot: createFixture({
        [MOBILE_CREATE_PATH]: base.replace(
          'import { ListSection } from "../../components/ui/ListSection";',
          'import { SettingsSection } from "../../components/ui/SettingsSection";',
        ),
      }),
    });
    expect(settingsSectionAlternative.ok).toBe(true);
  });

  it("fails on raw top-level ScrollView in Mobile Bot screens but allows horizontal chip strips", () => {
    const rawResult = checkGrammar({
      repoRoot: createFixture({
        [MOBILE_HOME_PATH]: `import { ScrollView } from "react-native";

export function BotHomeScreen() {
  return <ScrollView><div /></ScrollView>;
}
`,
      }),
    });
    expect(rawResult.ok).toBe(false);
    const violations = violationsForRule(rawResult, "mobile/no-raw-scroll-view");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.file).toBe(MOBILE_HOME_PATH);
    expect(violations[0]?.message).toContain("NativeScrollView");

    const horizontalResult = checkGrammar({
      repoRoot: createFixture({
        [MOBILE_HOME_PATH]: `import { ScrollView } from "react-native";

export function BotHomeScreen() {
  return <ScrollView horizontal><div /></ScrollView>;
}
`,
      }),
    });
    expect(horizontalResult.ok).toBe(true);
  });

  it("checks the ScrollView horizontal attribute structurally", () => {
    const cases = [
      {
        source: '<ScrollView testID="non-horizontal-list"/>',
        violation: true,
      },
      {
        source: "<ScrollView horizontal={true}><div /></ScrollView>",
        violation: false,
      },
      {
        source: "<ScrollView horizontal={false}><div /></ScrollView>",
        violation: true,
      },
    ];
    for (const testCase of cases) {
      const result = checkGrammar({
        repoRoot: createFixture({
          [MOBILE_HOME_PATH]: `import { ScrollView } from "react-native";

export function BotHomeScreen() {
  return ${testCase.source};
}
`,
        }),
      });
      const violations = violationsForRule(result, "mobile/no-raw-scroll-view");
      expect(violations).toHaveLength(testCase.violation ? 1 : 0);
      if (!testCase.violation) expect(result.ok).toBe(true);
    }
  });

  it("ignores comments following JSX closing tags without starting a regex literal", () => {
    const cases = [
      "return <Text>Hi</Text>; // <ScrollView />",
      "return <Text>Hi</Text>; /* <ScrollView /> */",
    ];
    for (const line of cases) {
      const result = checkGrammar({
        repoRoot: createFixture({
          [MOBILE_HOME_PATH]: `import { Text } from "react-native";

export function BotHomeScreen() {
  ${line}
}
`,
        }),
        surface: "mobile",
      });
      expect(violationsForRule(result, "mobile/no-raw-scroll-view")).toHaveLength(0);
    }
  });

  it("fails on Platform.OS branching inside Mobile Bot features", () => {
    const result = checkGrammar({
      repoRoot: createFixture({
        [MOBILE_SETTINGS_PATH]: `export function BotSettingsScreen() {
  const ios = Platform.OS === "ios";
  return <div>{String(ios)}</div>;
}
`,
      }),
    });
    expect(result.ok).toBe(false);
    const violations = violationsForRule(result, "mobile/no-platform-branching");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain("Platform.OS");
  });

  it("fails on self-start on a SegmentedControl tag or wrapper", () => {
    const base = BASE_FIXTURE_FILES[MOBILE_CREATE_PATH] ?? "";
    const wrapperResult = checkGrammar({
      repoRoot: createFixture({
        [MOBILE_CREATE_PATH]: base.replace(
          "return null;",
          `return (
    <View className="self-start">
      <SegmentedControl />
    </View>
  );`,
        ),
      }),
    });
    expect(wrapperResult.ok).toBe(false);
    expect(violationsForRule(wrapperResult, "mobile/no-self-start-segmented-control")).toHaveLength(
      1,
    );

    const directResult = checkGrammar({
      repoRoot: createFixture({
        [MOBILE_CREATE_PATH]: base.replace(
          "return null;",
          'return <SegmentedControl className="self-start" />;',
        ),
      }),
    });
    expect(directResult.ok).toBe(false);
    expect(violationsForRule(directResult, "mobile/no-self-start-segmented-control")).toHaveLength(
      1,
    );
  });

  it("supports --json output, --surface, and 0/1/2 exit codes", () => {
    const passing = NodeChildProcess.spawnSync(
      process.execPath,
      [SCRIPT_PATH, "--json", "--surface", "web", "--root", createFixture()],
      { encoding: "utf8" },
    );
    expect(passing.status).toBe(0);
    const passingJson = JSON.parse(passing.stdout) as GrammarCheckResult;
    expect(passingJson.ok).toBe(true);
    expect(passingJson.summary.failed).toBe(0);

    const base = BASE_FIXTURE_FILES[WEB_CREATE_DIALOG_PATH] ?? "";
    const failing = NodeChildProcess.spawnSync(
      process.execPath,
      [
        SCRIPT_PATH,
        "--json",
        "--surface=all",
        "--root",
        createFixture({
          [WEB_CREATE_DIALOG_PATH]: base.replace(
            "<Empty />",
            '<Empty className="border-dashed" />',
          ),
        }),
      ],
      { encoding: "utf8" },
    );
    expect(failing.status).toBe(1);
    const failingJson = JSON.parse(failing.stdout) as GrammarCheckResult;
    expect(failingJson.ok).toBe(false);
    expect(failingJson.summary.violations).toBeGreaterThan(0);

    const invalid = NodeChildProcess.spawnSync(
      process.execPath,
      [SCRIPT_PATH, "--surface", "desktop", "--root", createFixture()],
      { encoding: "utf8" },
    );
    expect(invalid.status).toBe(2);
    expect(invalid.stderr).toContain("Invalid --surface");
  });
});
