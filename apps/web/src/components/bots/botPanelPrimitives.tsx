import {
  useId,
  useRef,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import { cn } from "~/lib/utils";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";

export interface BotPanelSectionProps extends Omit<
  ComponentProps<"section">,
  "className" | "style" | "title" | "aria-labelledby"
> {
  readonly title: string;
  readonly headingId?: string | undefined;
  readonly actions?: ReactNode;
  readonly separated?: boolean | undefined;
  readonly showHeading?: boolean | undefined;
  readonly className?: string | undefined;
  readonly "data-testid"?: string | undefined;
  readonly children: ReactNode;
}

/** A flat narrow-panel section: hairline between siblings, quiet heading, no card shell. */
export function BotPanelSection({
  headingId,
  title,
  actions,
  separated = true,
  showHeading = true,
  className,
  children,
  ...props
}: BotPanelSectionProps) {
  const generatedHeadingId = useId();
  return (
    <ThreadDetailsSection
      {...props}
      headingId={headingId ?? generatedHeadingId}
      title={title}
      actions={actions}
      separated={separated}
      showHeading={showHeading}
    >
      <div className={className}>{children}</div>
    </ThreadDetailsSection>
  );
}

/** Flat hairline-divided list container for narrow panels. */
export function BotPanelList({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex flex-col divide-y divide-border/50", className)} {...props} />;
}

/** Interactive narrow-panel row, built on the thread details control. */
export function BotPanelRow({
  className,
  panel = true,
  part = "row",
  multiline = false,
  tone = "default",
  ...props
}: ComponentProps<typeof ThreadDetailsControl>) {
  // part="row" already owns the flat transparent row surface; className is forwarded to Button.
  return (
    <ThreadDetailsControl
      {...props}
      panel={panel}
      part={part}
      multiline={multiline}
      tone={tone}
      className={className}
    />
  );
}

export interface BotPanelFieldRowProps {
  readonly label: ReactNode;
  readonly status?: ReactNode;
  readonly description?: ReactNode;
  readonly control?: ReactNode;
  readonly htmlFor?: string | undefined;
  readonly labelId?: string | undefined;
  readonly "aria-disabled"?: boolean | undefined;
  readonly "data-testid"?: string | undefined;
  readonly className?: string | undefined;
  readonly controlClassName?: string | undefined;
}

/** A flat key-value field row for narrow panels. */
export function BotPanelFieldRow({
  label,
  status,
  description,
  control,
  htmlFor,
  labelId,
  "aria-disabled": ariaDisabled,
  "data-testid": dataTestId,
  className,
  controlClassName,
}: BotPanelFieldRowProps) {
  return (
    <div
      data-testid={dataTestId}
      aria-disabled={ariaDisabled === true ? true : undefined}
      className={cn("flex min-w-0 items-center justify-between gap-3 py-1.5", className)}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {htmlFor !== undefined ? (
            <label
              htmlFor={htmlFor}
              id={labelId}
              className="min-w-0 truncate font-medium text-foreground/80 text-xs"
            >
              {label}
            </label>
          ) : (
            <span id={labelId} className="min-w-0 truncate font-medium text-foreground/80 text-xs">
              {label}
            </span>
          )}
          {status !== undefined && status !== null ? (
            <span className="inline-flex shrink-0 items-center">{status}</span>
          ) : null}
        </div>
        {description !== undefined && description !== null ? (
          <p className="text-muted-foreground text-2xs leading-snug">{description}</p>
        ) : null}
      </div>
      <div
        className={cn("flex min-w-0 shrink-0 items-center justify-end gap-1.5", controlClassName)}
      >
        {control}
      </div>
    </div>
  );
}

/** Flat narrow-panel trigger styling for model, traits and select controls. */
export const BOT_PANEL_PICKER_TRIGGER_CLASSNAME =
  "min-w-0 max-w-none shrink-0 border-transparent bg-transparent shadow-none font-normal text-foreground/85 hover:bg-black/[0.035] dark:hover:bg-white/[0.08] [&_svg[data-composer-control-chevron]]:stroke-[1.75] [&_svg[data-composer-control-chevron]]:opacity-70";

type BotOptionNavigationKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";

function isBotOptionNavigationKey(key: string): key is BotOptionNavigationKey {
  return (
    key === "ArrowLeft" ||
    key === "ArrowRight" ||
    key === "ArrowUp" ||
    key === "ArrowDown" ||
    key === "Home" ||
    key === "End"
  );
}

function isBotTabNavigationKey(key: string): key is "ArrowLeft" | "ArrowRight" | "Home" | "End" {
  return key === "ArrowLeft" || key === "ArrowRight" || key === "Home" || key === "End";
}

function nextEnabledOptionIndex<T>(
  options: ReadonlyArray<{ readonly value: T; readonly disabled?: boolean | undefined }>,
  currentIndex: number,
  key: BotOptionNavigationKey,
  globallyDisabled: boolean,
): number | null {
  const count = options.length;
  if (count === 0 || globallyDisabled) return null;
  const isEnabled = (index: number): boolean => {
    const option = options[index];
    return option !== undefined && option.disabled !== true;
  };
  if (key === "Home") {
    for (let index = 0; index < count; index += 1) {
      if (isEnabled(index)) return index;
    }
    return null;
  }
  if (key === "End") {
    for (let index = count - 1; index >= 0; index -= 1) {
      if (isEnabled(index)) return index;
    }
    return null;
  }
  const step = key === "ArrowRight" || key === "ArrowDown" ? 1 : -1;
  for (let offset = 1; offset <= count; offset += 1) {
    const index = (((currentIndex + step * offset) % count) + count) % count;
    if (isEnabled(index)) return index;
  }
  return null;
}

export interface BotSegmentedChoiceOption<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly icon?: ReactNode;
  readonly dataTestId?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly ariaLabel?: string | undefined;
}

export interface BotSegmentedChoiceProps<T extends string> {
  readonly options: ReadonlyArray<BotSegmentedChoiceOption<T>>;
  readonly value: T;
  readonly onValueChange: (value: T) => void;
  readonly ariaLabel: string;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  readonly role?: "radiogroup" | "group" | undefined;
}

/** One quiet semantic choice strip, without a trough or pill wrapper. */
export function BotSegmentedChoice<T extends string>({
  options,
  value,
  onValueChange,
  ariaLabel,
  disabled = false,
  className,
  role = "group",
}: BotSegmentedChoiceProps<T>) {
  const isRadioGroup = role === "radiogroup";
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const selectedIndex = options.findIndex(
    (option) => option.value === value && !disabled && option.disabled !== true,
  );
  const rovingIndex =
    isRadioGroup && selectedIndex === -1
      ? options.findIndex((option) => !disabled && option.disabled !== true)
      : selectedIndex;
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!isRadioGroup || !isBotOptionNavigationKey(event.key)) return;
    const nextIndex = nextEnabledOptionIndex(options, index, event.key, disabled);
    if (nextIndex === null) return;
    event.preventDefault();
    const nextOption = options[nextIndex];
    if (nextOption === undefined) return;
    if (nextOption.value !== value) onValueChange(nextOption.value);
    buttonRefs.current[nextIndex]?.focus();
  };
  return (
    <div
      role={role}
      aria-label={ariaLabel}
      className={cn("inline-flex flex-wrap items-center gap-0.5", className)}
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        const optionDisabled = disabled || option.disabled === true;
        return (
          <button
            key={option.value}
            ref={(node) => {
              buttonRefs.current[index] = node;
            }}
            type="button"
            role={isRadioGroup ? "radio" : undefined}
            aria-checked={isRadioGroup ? selected : undefined}
            aria-pressed={isRadioGroup ? undefined : selected}
            aria-label={option.ariaLabel}
            data-testid={option.dataTestId}
            tabIndex={isRadioGroup ? (index === rovingIndex ? 0 : -1) : undefined}
            disabled={optionDisabled}
            onClick={() => onValueChange(option.value)}
            onKeyDown={isRadioGroup ? (event) => handleKeyDown(event, index) : undefined}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center justify-center gap-1 rounded-md px-2.5 font-medium text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 disabled:pointer-events-none disabled:opacity-50",
              selected
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export interface BotMascotChoiceButtonProps extends Omit<
  ComponentProps<"button">,
  "type" | "aria-label" | "data-testid"
> {
  readonly variant: "shape" | "glaze";
  readonly selected: boolean;
  readonly disabled?: boolean | undefined;
  readonly ariaLabel: string;
  readonly dataTestId?: string | undefined;
}

/** Semantic swatch for mascot shape and glaze pickers. */
export function BotMascotChoiceButton({
  variant,
  selected,
  disabled = false,
  ariaLabel,
  dataTestId,
  className,
  children,
  ...props
}: BotMascotChoiceButtonProps) {
  return (
    <button
      {...props}
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      aria-pressed={selected}
      data-testid={dataTestId}
      className={cn(
        "relative inline-flex shrink-0 cursor-pointer items-center justify-center transition-[background-color,box-shadow] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 disabled:pointer-events-none disabled:opacity-50",
        variant === "shape"
          ? cn(
              "size-8 rounded-lg",
              selected ? "bg-accent ring-1 ring-border/70" : "hover:bg-accent/50",
            )
          : cn(
              "size-7 rounded-full",
              selected
                ? "ring-2 ring-foreground/40"
                : "ring-1 ring-black/10 hover:ring-foreground/35 dark:ring-white/15",
            ),
        className,
      )}
    >
      {children}
    </button>
  );
}

/** Flat metadata list for narrow panels. */
export function BotMetaList({ className, ...props }: ComponentProps<"dl">) {
  return (
    <dl
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-2xs",
        className,
      )}
      {...props}
    />
  );
}

export interface BotMetaItemProps extends Omit<ComponentProps<"div">, "children"> {
  readonly label?: ReactNode;
  readonly children?: ReactNode;
}

/** A single flat metadata item, optionally keyed by a muted label. */
export function BotMetaItem({ label, children, className, ...props }: BotMetaItemProps) {
  return (
    <div className={cn("inline-flex min-w-0 items-center gap-1.5", className)} {...props}>
      {label !== undefined && label !== null ? <dt className="shrink-0">{label}</dt> : null}
      {children !== undefined && children !== null ? (
        <dd className="min-w-0 truncate text-foreground/80">{children}</dd>
      ) : null}
    </div>
  );
}

const BOT_INTEGRATION_LABEL_BY_ID: Readonly<Record<string, string>> = {
  github: "GitHub",
  telegram: "Telegram",
  lark: "Lark",
  slack: "Slack",
  discord: "Discord",
  linear: "Linear",
  notion: "Notion",
  gmail: "Gmail",
  calendar: "Calendar",
  "google-calendar": "Google Calendar",
  jira: "Jira",
  gitlab: "GitLab",
  mcp: "MCP",
};

/** Formats connector and integration ids for quiet metadata copy. */
export function formatBotIntegrationLabel(rawId: string): string {
  const normalized = rawId.trim().toLowerCase();
  const known = BOT_INTEGRATION_LABEL_BY_ID[normalized];
  if (known !== undefined) return known;
  if (normalized.length === 0) return rawId;
  return normalized
    .split(/[-_]+/)
    .filter((word) => word.length > 0)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export interface BotUnderlineTabOption<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly dataTestId?: string | undefined;
  readonly disabled?: boolean | undefined;
}

export interface BotUnderlineTabsProps<T extends string> {
  readonly options: ReadonlyArray<BotUnderlineTabOption<T>>;
  readonly value: T;
  readonly onValueChange: (value: T) => void;
  readonly ariaLabel: string;
  readonly panelId?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
}

export function botUnderlineTabId(panelId: string, value: string): string {
  return `${panelId}-tab-${value}`;
}

/** A single-grammar underline tab strip with no pill backgrounds. */
export function BotUnderlineTabs<T extends string>({
  options,
  value,
  onValueChange,
  ariaLabel,
  panelId,
  disabled = false,
  className,
}: BotUnderlineTabsProps<T>) {
  const generatedId = useId();
  const resolvedPanelId = panelId ?? `${generatedId}-panel`;
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!isBotTabNavigationKey(event.key)) return;
    const nextIndex = nextEnabledOptionIndex(options, index, event.key, disabled);
    if (nextIndex === null) return;
    event.preventDefault();
    const nextOption = options[nextIndex];
    if (nextOption === undefined) return;
    if (nextOption.value !== value) onValueChange(nextOption.value);
    buttonRefs.current[nextIndex]?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn("flex items-center gap-4 border-b border-border/60", className)}
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => {
              buttonRefs.current[index] = node;
            }}
            id={botUnderlineTabId(resolvedPanelId, option.value)}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={resolvedPanelId}
            tabIndex={selected ? 0 : -1}
            data-testid={option.dataTestId}
            disabled={disabled || option.disabled === true}
            onClick={() => onValueChange(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={cn(
              "-mb-px inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-1 pb-2 font-medium text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 disabled:pointer-events-none disabled:opacity-50",
              selected
                ? "border-foreground text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export type BotStatusTone = "success" | "warning" | "muted" | "destructive";

const BOT_STATUS_TEXT_TONE_CLASS: Readonly<Record<BotStatusTone, string>> = {
  success: "text-success-foreground",
  warning: "text-warning-foreground",
  muted: "text-muted-foreground",
  destructive: "text-destructive",
};

const BOT_STATUS_DOT_TONE_CLASS: Readonly<Record<BotStatusTone, string>> = {
  success: "bg-success",
  warning: "bg-warning",
  muted: "bg-muted-foreground/50",
  destructive: "bg-destructive",
};

export interface BotStatusDotTextProps extends ComponentProps<"span"> {
  readonly tone?: BotStatusTone | undefined;
  readonly dot?: boolean | undefined;
}

/** Quiet borderless status text with an optional small dot. */
export function BotStatusDotText({
  tone = "muted",
  dot = false,
  className,
  children,
  ...props
}: BotStatusDotTextProps) {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 font-medium text-2xs",
        BOT_STATUS_TEXT_TONE_CLASS[tone],
        className,
      )}
      {...props}
    >
      {dot ? (
        <span
          aria-hidden
          className={cn("size-1.5 shrink-0 rounded-full", BOT_STATUS_DOT_TONE_CLASS[tone])}
        />
      ) : null}
      {children}
    </span>
  );
}
