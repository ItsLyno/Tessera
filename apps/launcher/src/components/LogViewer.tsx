import { Check, Copy, RefreshCw, Search } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, type LogFile } from "../api";
import { formatBytes } from "../format";
import { Chip } from "./Chip";
import { Dialog, DialogClose } from "./Dialog";
import { segmentedGroupClassName } from "./SegmentedControl";
import { Skeleton } from "./Skeleton";

type Level = "error" | "warn";

export interface ParsedLogLine {
  n: number;
  s: string;
  level: Level | null;
}

const ERROR = /\b(error|fatal|critical|exception|crash(ed)?|failed)\b/i;
const WARN = /\bwarn(ing)?\b/i;
const LINE_HEIGHT = 20;
const OVERSCAN = 15;
const DEFAULT_VIEWPORT_HEIGHT = 600;
const QUERY_DEBOUNCE_MS = 150;

const logDateFormat = new Intl.DateTimeFormat("ru-RU", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

const levelOf = (line: string): Level | null => (ERROR.test(line) ? "error" : WARN.test(line) ? "warn" : null);

export function parseLogLines(text: string | null): ParsedLogLine[] {
  if (text === null) return [];
  return text.split(/\r?\n/).map((s, i) => ({ n: i + 1, s, level: levelOf(s) }));
}

export const LogLines = memo(function LogLines(props: {
  lines: readonly ParsedLogLine[];
  scrollTop: number;
  viewportHeight: number;
}) {
  const { lines, scrollTop, viewportHeight } = props;
  const totalHeight = lines.length * LINE_HEIGHT;
  const start = Math.max(0, Math.floor(scrollTop / LINE_HEIGHT) - OVERSCAN);
  const end = Math.min(lines.length, Math.ceil((scrollTop + viewportHeight) / LINE_HEIGHT) + OVERSCAN);
  const slice = lines.slice(start, end);

  return (
    <div className="relative min-w-max" style={{ height: totalHeight }}>
      {slice.map((l, idx) => (
        <div
          key={l.n}
          data-log-line={l.n}
          style={{ top: (start + idx) * LINE_HEIGHT, height: LINE_HEIGHT }}
          className={`absolute right-0 left-0 flex gap-3 px-4 whitespace-pre ${l.level === "error" ? "bg-bad/10 text-bad" : l.level === "warn" ? "text-warn" : "text-fg/85"}`}
        >
          <span className="w-12 shrink-0 text-right text-faint select-none tabular-nums">{l.n}</span>
          <span>{l.s}</span>
        </div>
      ))}
    </div>
  );
});

export function LogViewer({ onClose, initialPath }: { onClose: () => void; initialPath?: string }) {
  const [logs, setLogs] = useState<LogFile[] | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<Level | null>(null);
  const [copied, setCopied] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(DEFAULT_VIEWPORT_HEIGHT);
  const scroller = useRef<HTMLDivElement>(null);
  const scrollRaf = useRef(0);
  const wanted = useRef<string | null>(initialPath ?? null);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(queryInput), QUERY_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [queryInput]);

  useEffect(() => () => cancelAnimationFrame(scrollRaf.current), []);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    setViewportHeight(el.clientHeight || DEFAULT_VIEWPORT_HEIGHT);
    const resize = new ResizeObserver(() => {
      if (scroller.current) setViewportHeight(scroller.current.clientHeight || DEFAULT_VIEWPORT_HEIGHT);
    });
    resize.observe(el);
    return () => resize.disconnect();
  }, [logs]);

  const handleScroll = useCallback(() => {
    if (scrollRaf.current) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0;
      const next = scroller.current?.scrollTop ?? 0;
      setScrollTop((prev) => (prev === next ? prev : next));
    });
  }, []);

  const open = async (p: string | null) => {
    wanted.current = p;
    setPath(p);
    try {
      const t = p ? await api.readOverwriteLog(p) : null;
      if (wanted.current !== p) return;
      setText(t);
      setError(null);
    } catch (e) {
      if (wanted.current !== p) return;
      setText(null);
      setError(String(e));
    }
  };
  const refresh = async () => {
    try {
      const list = await api.overwriteLogs();
      setLogs(list);
      await open(list.find((l) => l.path === wanted.current)?.path ?? list[0]?.path ?? null);
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const lines = useMemo(() => parseLogLines(text), [text]);
  const { errors, warnings } = useMemo(() => {
    let e = 0;
    let w = 0;
    for (const l of lines) {
      if (l.level === "error") e += 1;
      else if (l.level === "warn") w += 1;
    }
    return { errors: e, warnings: w };
  }, [lines]);

  const q = query.trim().toLowerCase();
  const shown = useMemo(
    () => lines.filter((l) => (!level || l.level === level) && (!q || l.s.toLowerCase().includes(q))),
    [lines, level, q],
  );

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const bottom = Math.max(0, shown.length * LINE_HEIGHT - (el.clientHeight || DEFAULT_VIEWPORT_HEIGHT));
    el.scrollTop = bottom;
    setScrollTop(bottom);
  }, [text, level, q, shown.length]);

  const copy = async () => {
    await navigator.clipboard.writeText(shown.map((l) => l.s).join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Dialog onClose={onClose} className="h-full max-h-[960px] max-w-[1500px]">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-5">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">Логи игры</div>
          <div className="truncate text-xs text-muted">Overwrite: логи и файлы, которые записали игра и моды</div>
        </div>
        <button onClick={() => void refresh()} title="Обновить" className="inline-flex size-8 items-center justify-center rounded-control text-muted hover:bg-raised hover:text-fg">
          <RefreshCw size={15} />
        </button>
        <DialogClose onClick={onClose} />
      </div>

      {logs?.length === 0 ? (
        <p className="px-5 py-8 text-center text-[13px] text-muted">Логов пока нет: запустите игру, и моды запишут их сюда.</p>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="w-80 shrink-0 overflow-y-auto border-r border-line py-1.5">
            {logs === null && (
              <div role="status" aria-label="Загрузка логов…">
                {["w-2/5", "w-3/5", "w-1/3", "w-1/2"].map((w) => (
                  <div key={w} className="space-y-1.5 px-4 py-2">
                    <Skeleton shape="pill" className={`h-3 ${w}`} />
                    <Skeleton shape="pill" className="h-2.5 w-4/5" />
                    <Skeleton shape="pill" className="h-2.5 w-24" />
                  </div>
                ))}
              </div>
            )}
            {logs?.map((l) => {
              const cut = l.path.lastIndexOf("/");
              return (
                <button
                  key={l.path}
                  onClick={() => void open(l.path)}
                  title={l.path}
                  className={`block w-full px-4 py-2 text-left transition-colors ${l.path === path ? "bg-raised" : "hover:bg-raised/50"}`}
                >
                  <div className={`truncate text-[13px] ${l.path === path ? "text-fg" : "text-muted"}`}>{l.path.slice(cut + 1)}</div>
                  <div className="truncate text-[11px] text-faint">{l.path.slice(0, Math.max(cut, 0))}</div>
                  <div className="font-mono text-[11px] text-faint tabular-nums">
                    {logDateFormat.format(new Date(l.modified))} · {formatBytes(l.size)}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex shrink-0 items-center gap-1.5 border-b border-line px-4 py-2">
              <div role="group" aria-label="Уровень журнала" className={segmentedGroupClassName}>
                <Chip active={!level} onClick={() => setLevel(null)}>
                  Все
                </Chip>
                <Chip active={level === "error"} onClick={() => setLevel("error")} count={errors}>
                  Ошибки
                </Chip>
                <Chip active={level === "warn"} onClick={() => setLevel("warn")} count={warnings}>
                  Предупреждения
                </Chip>
              </div>
              <label className="relative ml-auto w-72">
                <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
                <input
                  value={queryInput}
                  onChange={(e) => setQueryInput(e.target.value)}
                  placeholder="Поиск в логе"
                  spellCheck={false}
                  className="h-8 w-full rounded-control border border-input bg-input/32 pr-3 pl-9 text-[13px] outline-none placeholder:text-faint focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
                />
              </label>
              <button
                onClick={() => void copy()}
                disabled={shown.length === 0}
                title="Скопировать показанные строки"
                className="inline-flex size-8 items-center justify-center rounded-control text-muted hover:bg-raised hover:text-fg disabled:text-faint"
              >
                {copied ? <Check size={15} className="text-ok" /> : <Copy size={15} />}
              </button>
            </div>
            <div ref={scroller} onScroll={handleScroll} className="min-h-0 flex-1 overflow-auto py-2 font-mono text-[12px] leading-5 select-text">
              {error && <p className="px-4 text-bad">{error}</p>}
              {text !== null && shown.length === 0 && <p className="px-4 text-muted">{q || level ? "Ничего не найдено" : "Лог пуст"}</p>}
              {shown.length > 0 && <LogLines lines={shown} scrollTop={scrollTop} viewportHeight={viewportHeight} />}
            </div>
          </div>
        </div>
      )}
    </Dialog>
  );
}
