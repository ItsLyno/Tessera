import { Switch as BaseSwitch } from "@base-ui/react/switch";

export function Switch(props: { checked: boolean; disabled?: boolean; title: string; onChange: (v: boolean) => void }) {
  return (
    <BaseSwitch.Root
      checked={props.checked}
      disabled={props.disabled}
      title={props.title}
      onCheckedChange={props.onChange}
      className="mr-1 inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full p-[2px] transition-[background-color] duration-200 outline-none focus-visible:ring-2 focus-visible:ring-accent/60 data-checked:bg-emerald-500 data-unchecked:bg-input data-disabled:cursor-not-allowed data-disabled:opacity-64"
    >
      <BaseSwitch.Thumb className="block size-3.5 rounded-full bg-muted shadow-sm transition-[translate,background-color] duration-150 data-checked:translate-x-3.5 data-checked:bg-white" />
    </BaseSwitch.Root>
  );
}
