import { FileWarning, ScrollText } from "lucide-react";
import { useState } from "react";
import { api, type RunReport } from "../api";
import { plural } from "../format";
import { useApp } from "../store";
import { Button } from "./Button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "./Collapsible";
import { LogViewer } from "./LogViewer";
import { Dialog, DialogClose } from "./Dialog";

/** What the frameworks' logs say went wrong in the last run, grouped by the mod each error points at. */
export function RunProblems({ report, onClose }: { report: RunReport; onClose: () => void }) {
  const { run, dismissRunReport } = useApp();
  const [log, setLog] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  if (log) return <LogViewer initialPath={log} onClose={() => setLog(null)} />;
  return (
    <Dialog onClose={onClose} className="max-h-full max-w-3xl">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-5">
        <FileWarning size={16} className="text-bad" />
        <div className="min-w-0 flex-1 truncate text-sm font-semibold">Ошибки последнего запуска</div>
        <DialogClose onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4 text-[13px]">
        {report.scriptsFailed ? (
          <p className="text-muted">
            redscript не собрал скрипты: в этом запуске не работал ни один мод на redscript. Обычно виноват мод, на
            который указывает первая ошибка, — выключите его или поставьте другую версию. Если ошибки во многих модах
            сразу, скорее всего игра обновилась, а моды-фреймворки ещё нет.
          </p>
        ) : (
          <p className="text-muted">
            Моды записали в логи ошибки. Не каждая ломает игру; если что-то не работает, начните с мода, на который
            указывает ошибка.
          </p>
        )}
        {report.problems.map((p) => (
          <div key={`${p.log}|${p.modFolder ?? ""}`} className="rounded-lg border border-line/60 bg-raised/30">
            <div className="flex items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-fg">{p.modFolder ?? "Мод не определён"}</div>
                <div className="truncate text-[12px] text-muted">
                  {p.source} · {p.count}{" "}
                  {p.severity === "warning" ? plural(p.count, "предупреждение", "предупреждения", "предупреждений") : plural(p.count, "ошибка", "ошибки", "ошибок")}
                </div>
              </div>
              <Button variant="ghost" onClick={() => setLog(p.log)} title={p.log}>
                <ScrollText size={14} />
                Лог
              </Button>
            </div>
            <div className="space-y-1.5 border-t border-line/60 px-4 py-2.5">
              {p.hint && <p className="text-fg">{p.hint}</p>}
              <pre className="overflow-x-auto font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-fg/70">{p.title}</pre>
              {p.samples.length > 1 && (
                <Collapsible>
                  <CollapsibleTrigger className="text-[12px] text-muted hover:text-fg">
                    Ещё записи из лога ({p.samples.length - 1})
                  </CollapsibleTrigger>
                  <CollapsiblePanel>
                    <pre className="mt-1 overflow-x-auto font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-fg/70">{p.samples.slice(1).join("\n\n")}</pre>
                  </CollapsiblePanel>
                </Collapsible>
              )}
            </div>
          </div>
        ))}
        {saved && <p className="text-muted">Отчёт сохранён: {saved}</p>}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-3">
        <Button
          variant="ghost"
          onClick={() => {
            dismissRunReport(true);
            onClose();
          }}
          title="Эти же ошибки после следующих запусков не покажутся. Новые — покажутся"
        >
          Больше не показывать эти
        </Button>
        <div className="flex gap-2">
          <Button
            onClick={() =>
              run(async () => {
                setSaved(await api.exportReport());
              })
            }
          >
            Отчёт для автора
          </Button>
          <Button variant="primary" autoFocus onClick={onClose}>
            Закрыть
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
