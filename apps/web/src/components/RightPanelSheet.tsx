import { T } from "gt-react";
import { type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "./ui/sheet";

export function RightPanelSheet(props: {
  animationDurationMs: number;
  children: ReactNode;
  /** Kept for callers from before the narrow stack existed; same as fullWidthOnNarrow. */
  fullWidthOnMobile?: boolean;
  fullWidthOnNarrow?: boolean;
  open: boolean;
  onClose: () => void;
  title?: string | undefined;
}) {
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        // Base UI's dismiss handler fires on held Esc repeats after a nested popup closes.
        if (eventDetails.reason === "escape-key" && eventDetails.event.repeat) {
          return eventDetails.cancel();
        }
        props.onClose();
      }}
    >
      <SheetPopup
        transitionDurationMs={props.animationDurationMs}
        side="right"
        showCloseButton={false}
        keepMounted
        className={cn(
          "w-[min(42vw,28rem)] min-w-80 max-w-[28rem] wco:mt-(--workspace-topbar-height) wco:h-[calc(100%-var(--workspace-topbar-height))] wco:max-h-[calc(100%-var(--workspace-topbar-height))]",
          props.fullWidthOnMobile === true || props.fullWidthOnNarrow === true
            ? "max-[980px]:w-screen max-[980px]:max-w-none max-[980px]:min-w-0 max-sm:w-screen max-sm:max-w-none max-sm:min-w-0"
            : "max-[760px]:w-[min(88vw,24rem)] max-[760px]:min-w-0",
        )}
      >
        <SheetHeader className="sr-only">
          <SheetTitle>{props.title ?? <T>Workspace panel</T>}</SheetTitle>
        </SheetHeader>
        {props.children}
      </SheetPopup>
    </Sheet>
  );
}
