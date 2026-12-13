import { Dialog as Base } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../lib/cn";
import { Button } from "./Button";

type Dismiss = "all" | "escape" | "none";

export function Dialog(props: { onClose: () => void; dismiss?: Dismiss; label?: string; className?: string; children: ReactNode }) {
  const dismiss = props.dismiss ?? "all";
  return (
    <Base.Root
      open
      disablePointerDismissal={dismiss !== "all"}
      onOpenChange={(open, details) => {
        if (!open && (dismiss === "all" || (dismiss === "escape" && details.reason === "escape-key"))) props.onClose();
      }}
    >
      <Base.Portal>
        <Base.Backdrop className="fixed inset-0 z-50 bg-black/75 transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Base.Viewport className="fixed inset-0 z-50 flex items-center justify-center p-8">
          <Base.Popup
            aria-label={props.label}
            className={cn(
              "flex w-full flex-col overflow-hidden rounded-2xl border border-line bg-bg shadow-2xl outline-none transition-[scale,opacity] duration-200 data-ending-style:scale-98 data-ending-style:opacity-0 data-starting-style:scale-98 data-starting-style:opacity-0",
              props.className,
            )}
          >
            {props.children}
          </Base.Popup>
        </Base.Viewport>
      </Base.Portal>
    </Base.Root>
  );
}

export function DialogClose(props: { onClick: () => void; label?: string; title?: string; disabled?: boolean }) {
  return (
    <Button variant="ghost" size="icon" onClick={props.onClick} disabled={props.disabled} aria-label={props.label ?? "Закрыть"} title={props.title}>
      <X size={16} />
    </Button>
  );
}
