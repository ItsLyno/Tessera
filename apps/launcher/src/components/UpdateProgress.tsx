import { Download } from "lucide-react";
import { api } from "../api";
import { formatBytes } from "../format";
import type { Progress } from "../store";
import { Alert } from "./Alert";
import { Button } from "./Button";

function percent({ step, bytes }: Progress): number {
  if (bytes && bytes.total > 0) return Math.min(100, (bytes.done / bytes.total) * 100);
  return step ? (step.index / step.total) * 100 : 0;
}

export function UpdateStrip({ progress }: { progress: Progress }) {
  const { step, bytes, retry } = progress;
  return (
    <div role="status" className="relative flex h-9 items-center gap-3 border-t border-line bg-surface pr-3 pl-6 text-[13px]">
      <span className="min-w-0 truncate font-medium">{step?.label ?? "Подготовка…"}</span>
      <span className="shrink-0 font-mono text-xs text-muted tabular-nums">
        {[step && `${step.index}/${step.total}`, bytes && `${formatBytes(bytes.done)} / ${formatBytes(bytes.total)}`].filter(Boolean).join(" · ")}
      </span>
      {retry && <span className="truncate text-warn">{`Нет соединения, попытка ${retry.attempt}`}</span>}
      <Button variant="ghost" size="sm" className="ml-auto" onClick={() => void api.cancelUpdate()}>
        Отменить
      </Button>
      <div className="absolute inset-x-0 bottom-0 h-0.5 bg-raised">
        <div className="h-full bg-accent transition-[width] duration-200" style={{ width: `${percent(progress)}%` }} />
      </div>
    </div>
  );
}

export function UpdateProgress({ progress, onCancel = api.cancelUpdate }: { progress: Progress; onCancel?: () => unknown }) {
  const { step, bytes, retry } = progress;

  return (
    <Alert
      icon={Download}
      title={
        <div className="flex items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate">{step?.label ?? "Подготовка…"}</span>
          {step && (
            <span className="font-mono text-xs font-normal text-muted tabular-nums">
              {step.index}/{step.total}
            </span>
          )}
        </div>
      }
      action={
        <Button variant="ghost" size="sm" onClick={() => void onCancel()}>
          Отменить
        </Button>
      }
    >
      <div className="mt-1.5 h-1 rounded-full bg-raised">
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-200"
          style={{ width: `${percent(progress)}%` }}
        />
      </div>
      {(bytes || retry) && (
        <div className="-mt-1 font-mono text-xs tabular-nums">
          {bytes && `${formatBytes(bytes.done)} / ${formatBytes(bytes.total)}`}
          {retry && (
            <span className="font-sans text-warn">
              {bytes && " · "}Нет соединения, переподключение (попытка {retry.attempt})…
            </span>
          )}
        </div>
      )}
    </Alert>
  );
}
