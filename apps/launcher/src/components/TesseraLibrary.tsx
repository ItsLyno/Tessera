import { ExternalLink, Link2, ShieldAlert, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, type LibraryBuild, type TesseraBuild, type TesseraView } from "../api";
import { formatBytes } from "../format";
import { filterBuilds, gameVersionLabel } from "../library";
import { useApp } from "../store";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Dialog, DialogClose } from "./Dialog";
import { Feed } from "./LibraryFeed";

export function TesseraLibrary({ text }: { text: string }) {
  const link = useApp((s) => s.libraryLink);
  const [view, setView] = useState<TesseraView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [open, setOpen] = useState<TesseraBuild | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setView(await api.libraryTessera());
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  const preview = async (value: string) => {
    setAdding(true);
    setAddError(null);
    try {
      setOpen(await api.libraryPreview(value));
      setInput("");
    } catch (e) {
      setAddError(String(e));
    } finally {
      setAdding(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (!link) return;
    useApp.setState({ libraryLink: null });
    void preview(link);
  }, [link]);

  const shown = useMemo(() => (view ? filterBuilds(view.builds, text, false) : null), [view, text]);
  const byId = useMemo(() => new Map((view?.builds ?? []).map((b) => [b.id, b])), [view]);

  return (
    <>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (input.trim()) void preview(input.trim());
        }}
      >
        <label className="relative w-[28rem] max-w-full">
          <Link2 size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ссылка на manifest.json, репозиторий GitHub или tessera://"
            spellCheck={false}
            className="h-8 w-full rounded-control border border-input bg-surface pr-3 pl-9 text-[13px] outline-none placeholder:text-faint focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
          />
        </label>
        <Button type="submit" size="sm" disabled={adding || !input.trim()}>
          Добавить по ссылке
        </Button>
        {addError && <span className="text-[13px] text-bad">{addError}</span>}
      </form>

      {view?.registryUnavailable && (
        <div className="flex items-center gap-2 text-[13px] text-warn">
          <TriangleAlert size={15} />
          Список проверенных сборок сейчас недоступен: показаны только добавленные вами.
        </div>
      )}

      {view && view.failed.length > 0 && (
        <div className="panel space-y-1.5 px-4 py-3 text-[13px]">
          <div className="flex items-center gap-2 text-warn">
            <TriangleAlert size={15} />
            Не загрузились сборки из вашего списка
          </div>
          {view.failed.map((f) => (
            <div key={f.manifest} className="flex items-center gap-2 text-muted">
              <span className="min-w-0 flex-1 truncate font-mono text-xs" title={`${f.manifest}\n${f.error}`}>{f.manifest}</span>
              <Button size="sm" variant="ghost" onClick={() => void api.libraryRemove(f.manifest).then(load)}>
                <X size={13} />
                Убрать
              </Button>
            </div>
          ))}
        </div>
      )}

      <Feed
        builds={shown}
        total={shown?.length ?? null}
        loading={loading}
        error={error}
        onRetry={() => void load()}
        more={null}
        onOpen={(b: LibraryBuild) => setOpen(byId.get(b.id) ?? null)}
        badges={(b) => {
          const build = byId.get(b.id);
          if (!build) return null;
          return (
            <>
              {build.installed && <Badge variant="success">Установлена</Badge>}
              {!build.verified && <Badge variant="warning">Не проверена</Badge>}
            </>
          );
        }}
      />

      {open && <BuildDialog build={open} onClose={() => setOpen(null)} onChanged={() => void load()} />}
    </>
  );
}

function BuildDialog({ build, onClose, onChanged }: { build: TesseraBuild; onClose: () => void; onChanged: () => void }) {
  const { switchInstance, startUpdate, setPage } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listed = build.verified || build.own;
  const gameVersion = gameVersionLabel(build.gameVersion);

  const act = async (op: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await op();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const install = () =>
    act(async () => {
      const ok = await switchInstance(() => api.libraryInstall(build.manifest));
      if (!ok) {
        const message = useApp.getState().error;
        useApp.getState().clearError();
        throw new Error(message ?? "Не удалось выбрать сборку");
      }
      if (!listed) await api.libraryAdd(build.manifest);
      onClose();
      setPage("mods");
      void startUpdate();
    });

  return (
    <Dialog onClose={onClose} label={build.name} className="max-w-xl">
      {build.image && <img src={build.image} alt="" className="aspect-video w-full bg-raised object-cover" />}
      <div className="space-y-4 p-5">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[16px] font-medium">{build.name}</div>
            <div className="text-[13px] text-muted">{build.author}</div>
          </div>
          <DialogClose onClick={onClose} />
        </div>
        {build.summary && <p className="text-[13px] leading-relaxed text-muted">{build.summary}</p>}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[13px]">
          {build.version && <Fact label="Версия">{build.version}</Fact>}
          {gameVersion && <Fact label="Версия игры">{gameVersion}</Fact>}
          {build.mods !== null && <Fact label="Модов">{build.mods}</Fact>}
          {build.size !== null && <Fact label="Загрузка">{formatBytes(build.size)}</Fact>}
        </dl>
        {build.verified ? (
          <div className="flex items-center gap-2 text-[13px] text-ok">
            <ShieldCheck size={15} />
            Проверенная сборка из списка Tessera
          </div>
        ) : (
          <div className="flex gap-2 rounded-lg bg-warn/10 px-3 py-2.5 text-[13px] text-warn">
            <ShieldAlert size={16} className="mt-0.5 shrink-0" />
            <span>
              Эту сборку не проверяли. Она ставит Mod Organizer 2 и моды от своего автора, среди них бывают программы (DLL, скрипты).
              Ставьте только сборки тех, кому доверяете.
            </span>
          </div>
        )}
        <div className="truncate font-mono text-[11px] text-faint" title={build.manifest}>{build.manifest}</div>
        {error && <div className="text-[13px] text-bad">{error}</div>}
        <div className="flex flex-wrap items-center gap-2">
          {build.installed ? (
            <Button variant="primary" onClick={() => {
              onClose();
              setPage("mods");
            }}>
              Открыть
            </Button>
          ) : (
            <Button variant="primary" disabled={busy} onClick={() => void install()}>
              Установить
            </Button>
          )}
          {!listed && (
            <Button disabled={busy} onClick={() => void act(async () => {
              await api.libraryAdd(build.manifest);
              onChanged();
              onClose();
            })}>
              Добавить в список
            </Button>
          )}
          {build.own && !build.verified && (
            <Button variant="ghost" disabled={busy} onClick={() => void act(async () => {
              await api.libraryRemove(build.manifest);
              onChanged();
              onClose();
            })}>
              Убрать из списка
            </Button>
          )}
          <Button variant="ghost" className="ml-auto" onClick={() => void api.openUrl(build.url)}>
            <ExternalLink size={14} />
            Страница сборки
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-faint">{label}</dt>
      <dd className="font-mono tabular-nums">{children}</dd>
    </>
  );
}
