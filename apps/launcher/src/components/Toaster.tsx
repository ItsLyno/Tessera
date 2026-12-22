import { Toast } from "@base-ui/react/toast";
import { CircleAlert, RotateCcw, TriangleAlert, X } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { useApp } from "../store";

const NOTICE_MS = 8000;
const INFO_MS = 4000;

export function Toaster({ children }: { children: ReactNode }) {
  return (
    <Toast.Provider limit={4}>
      {children}
      <Feed />
      <Toast.Portal>
        <Toast.Viewport className="fixed right-4 bottom-4 z-[60] flex w-[min(380px,calc(100vw-2rem))] flex-col-reverse gap-2 outline-none">
          <List />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}

function Feed() {
  const { add } = Toast.useToastManager();
  const error = useApp((s) => s.error);
  const notice = useApp((s) => s.notice);
  const info = useApp((s) => s.info);
  useEffect(() => {
    if (!error) return;
    add({ title: error, type: "error", timeout: 0, priority: "high" });
    useApp.getState().clearError();
  }, [error]);
  useEffect(() => {
    if (!notice) return;
    add({ title: notice, type: "warning", timeout: NOTICE_MS });
    useApp.setState({ notice: null });
  }, [notice]);
  useEffect(() => {
    if (!info) return;
    add({ title: info, type: "info", timeout: INFO_MS });
    useApp.setState({ info: null });
  }, [info]);
  return null;
}

function List() {
  const { toasts } = Toast.useToastManager();
  return toasts.map((t) => (
    <Toast.Root
      key={t.id}
      toast={t}
      className="flex items-start gap-2.5 rounded-xl border border-line bg-raised px-3.5 py-3 shadow-lg transition-[opacity,translate] duration-200 data-ending-style:translate-x-4 data-ending-style:opacity-0 data-starting-style:translate-y-2 data-starting-style:opacity-0"
    >
      {t.type === "error" ? (
        <CircleAlert size={16} className="mt-px shrink-0 text-bad" />
      ) : t.type === "info" ? (
        <RotateCcw size={16} className="mt-px shrink-0 text-accent" />
      ) : (
        <TriangleAlert size={16} className="mt-px shrink-0 text-warn" />
      )}
      <Toast.Title className="min-w-0 flex-1 text-[13px] break-words text-fg" />
      <Toast.Close aria-label="Закрыть" className="-mt-0.5 -mr-1 flex size-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-white/4 hover:text-fg">
        <X size={14} />
      </Toast.Close>
    </Toast.Root>
  ));
}
