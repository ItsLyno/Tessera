import { Checkbox } from "./Checkbox";

export function WindowGlassOption(props: { wanted: boolean; active: boolean | null; onChange: (wanted: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
      <Checkbox checked={props.wanted} onChange={props.onChange} className="mt-0.5" />
      <span>
        <span className="block text-fg">Прозрачная боковая панель</span>
        {props.wanted && props.active === false && (
          <span className="block text-[12px] text-warn">Недоступно: нужна Windows 11 версии 22H2 или новее. Панель остаётся непрозрачной.</span>
        )}
      </span>
    </label>
  );
}
