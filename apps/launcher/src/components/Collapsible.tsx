import { Collapsible as Base } from "@base-ui/react/collapsible";
import { ChevronRight } from "lucide-react";
import { cn } from "../lib/cn";

export function Collapsible(props: Base.Root.Props) {
  return <Base.Root data-slot="collapsible" {...props} />;
}

export function CollapsibleTrigger({ className, children, ...props }: Base.Trigger.Props) {
  return (
    <Base.Trigger
      data-slot="collapsible-trigger"
      className={cn(
        "group/collapsible flex min-h-6 w-full cursor-pointer items-center gap-1.5 rounded-control text-left select-none",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        className,
      )}
      {...props}
    >
      <ChevronRight
        aria-hidden="true"
        size={14}
        className="shrink-0 transition-transform group-data-panel-open/collapsible:rotate-90 motion-reduce:transition-none"
      />
      {children}
    </Base.Trigger>
  );
}

export function CollapsiblePanel({ className, ...props }: Base.Panel.Props) {
  return (
    <Base.Panel
      data-slot="collapsible-panel"
      keepMounted
      className={cn(
        "h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-200 motion-reduce:transition-none",
        "data-starting-style:h-0 data-ending-style:h-0 data-open:data-ending-style:[height:var(--collapsible-panel-height)]",
        className,
      )}
      {...props}
    />
  );
}
