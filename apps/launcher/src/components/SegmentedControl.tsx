import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { cn } from "../lib/cn";

export const segmentedGroupClassName =
  "flex w-fit gap-0.5 rounded-lg border border-input bg-surface p-0.5 *:focus-visible:z-10";

export const segmentedItemClassName =
  "relative inline-flex h-[26px] min-w-0 shrink-0 cursor-pointer select-none items-center justify-center gap-2 whitespace-nowrap rounded-md border border-transparent px-2.5 text-xs font-medium text-muted outline-none transition-colors hover:bg-white/6 hover:text-fg focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-bg disabled:pointer-events-none disabled:opacity-64 data-pressed:bg-white/10 data-pressed:text-fg data-pressed:shadow-xs/10 [&_svg]:pointer-events-none [&_svg]:-mx-0.5 [&_svg]:shrink-0 [&_svg]:opacity-80";

export function SegmentedGroup<Value extends string>({ className, ...props }: ToggleGroup.Props<Value>) {
  return <ToggleGroup {...props} className={cn(segmentedGroupClassName, className)} data-slot="toggle-group" />;
}

export function SegmentedItem({ className, ...props }: Toggle.Props) {
  return <Toggle {...props} className={cn(segmentedItemClassName, className)} data-slot="toggle" />;
}
