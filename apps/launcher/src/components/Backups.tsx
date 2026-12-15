import { Archive, FolderOpen, HardDrive, Loader2, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import {
  api,
  backupSettings,
  setBackupSettings,
  type BackupList,
  type BackupScope,
  type BackupSettings,
  type BackupTrigger,
} from "../api";
import { formatBytes, plural } from "../format";
import { activeInstance, useApp, type Progress } from "../store";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Checkbox } from "./Checkbox";
import { SegmentedItem, segmentedGroupClassName } from "./SegmentedControl";
import { Skeleton } from "./Skeleton";
import { UpdateProgress } from "./UpdateProgress";

const AUTO_KEEP_CHOICES = [1, 3, 5, 10] as const;

export function availableScopes(hasBuild: boolean): [BackupScope, string][] {
  if (hasBuild) {
    return [
      ["full", "Полный"],
      ["userAndConfig", "Свои моды и настройки"],
      ["configOnly", "Только настройки"],
    ];
  }
  return [
    ["full", "Полный (моды и настройки)"],
    ["configOnly", "Только настройки"],
  ];
}

function scopeHint(scope: BackupScope, hasBuild: boolean): string {
  switch (scope) {
    case "full":
      return hasBuild
        ? "Все моды сборки и ваши моды, профили, overwrite, конфиги MO2 и состояние сборки. Повторные снимки хранят только изменённые файлы."
        : "Все установленные моды, профили, overwrite и конфиги MO2. Повторные снимки хранят только изменённые файлы.";
    case "userAndConfig":
      return "Ваши моды, профили, overwrite, конфиги MO2 и изменённые настройки модов сборки. Файлы самой сборки не дублируются.";
    case "configOnly":
      return "Профили, порядок модов, overwrite, ModOrganizer.ini и файлы настроек модов без копирования архивов модов.";
  }
}

function scopeBadge(scope: BackupScope): string {
  switch (scope) {
    case "full":
      return "Полный";
    case "userAndConfig":
      return "Свои моды";
    case "configOnly":
      return "Настройки";
  }
}

function triggerBadge(trigger: BackupTrigger): string | null {
  switch (trigger) {
    case "autoUpdate":
    case "autoSwitch":
      return "Авто";
    case "autoBeforeRestore":
      return "Перед откатом";
    case "manual":
      return null;
  }
}

function isSameDir(a: string, b: string): boolean {
  const norm = (p: string) => p.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

export interface BackupsViewProps {
  gameName: string;
  hasBuild: boolean;
  mo2Installed: boolean;
  activeInstanceDir: string;
  coopActive: boolean;
  locked: boolean;
  lockReason: string;
  list: BackupList | null;
  progress: Progress | null;
  settings: BackupSettings;
  name: string;
  scope: BackupScope;
  onNameChange: (v: string) => void;
  onScopeChange: (s: BackupScope) => void;
  onCreate: () => void;
  onRestore: (id: number, backupBefore: boolean) => void;
  onDelete: (id: number) => void;
  onCancel: () => void;
  onOpenFolder: () => void;
  onChangeSettings: (next: BackupSettings) => void;
}

export function BackupsView(props: BackupsViewProps) {
  const [confirmRestore, setConfirmRestore] = useState<number | null>(null);
  const [backupBefore, setBackupBefore] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);

  const scopes = availableScopes(props.hasBuild);
  const effectiveScope: BackupScope = scopes.some(([id]) => id === props.scope) ? props.scope : "full";
  const effectiveAutoScope: BackupScope = scopes.some(([id]) => id === props.settings.autoScope)
    ? props.settings.autoScope
    : "full";
  const busy = !!props.progress;
  const createDisabled = busy || props.locked || !props.mo2Installed;
  const createTitle = !props.mo2Installed
    ? "Сначала установите или подключите Mod Organizer 2 для этой игры"
    : props.locked
      ? props.lockReason
      : undefined;
  const restoreBlockedReason = !props.mo2Installed
    ? "Сначала установите или подключите Mod Organizer 2 для этой игры"
    : props.coopActive
      ? "Выключите режим Coop, чтобы восстановить бекап"
      : props.locked
        ? props.lockReason
        : undefined;
  const logicalTotal = props.list?.backups.reduce((sum, b) => sum + b.totalBytes, 0) ?? 0;

  return (
    <div className="space-y-6">
      {props.progress && <UpdateProgress progress={props.progress} onCancel={props.onCancel} />}

      <div className="panel divide-y divide-line/60">
        <div className="px-5 py-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">Бекапы для {props.gameName}</div>
              <div className="mt-0.5 text-[13px] text-muted">
                У каждой игры своё дедуплицированное хранилище: одинаковые файлы модов сохраняются на диск один раз.
              </div>
            </div>
            <Button onClick={props.onOpenFolder}>
              <FolderOpen size={15} />
              Открыть папку
            </Button>
          </div>
          {props.list && (
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted">
              <span className="inline-flex items-center gap-1.5">
                <Archive size={13} />
                {props.list.backups.length}{" "}
                {plural(props.list.backups.length, "бекап", "бекапа", "бекапов")}
              </span>
              <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                <HardDrive size={13} />
                На диске: {formatBytes(props.list.storeBytes)}
                {logicalTotal > props.list.storeBytes && (
                  <span className="font-sans text-faint"> (без дедупликации {formatBytes(logicalTotal)})</span>
                )}
              </span>
            </div>
          )}
        </div>

        <div className="px-5 py-5">
          <div className="text-sm font-medium">Создать бекап</div>
          <div className="mt-0.5 text-[13px] text-muted">{scopeHint(effectiveScope, props.hasBuild)}</div>
          <div className="mt-3 space-y-3">
            <div role="group" aria-label="Объём бекапа" className={`flex-wrap ${segmentedGroupClassName}`}>
              {scopes.map(([id, label]) => (
                <SegmentedItem key={id} pressed={effectiveScope === id} onClick={() => props.onScopeChange(id)}>
                  {label}
                </SegmentedItem>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                value={props.name}
                onChange={(e) => props.onNameChange(e.target.value)}
                placeholder="Название бекапа (необязательно)"
                disabled={busy}
                className="h-9 min-w-[220px] flex-1 rounded-control border border-input bg-input/32 px-3 text-[13px] outline-none focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
              />
              <Button variant="primary" disabled={createDisabled} title={createTitle} onClick={props.onCreate}>
                {busy ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
                Создать бекап
              </Button>
            </div>
          </div>
        </div>
      </div>

      <div className="panel px-5 py-5">
        <div className="text-sm font-medium">Сохранённые бекапы</div>
        {props.list === null ? (
          <ul role="status" aria-label="Загрузка бекапов…" className="mt-3 divide-y divide-line/60">
            {["w-3/5", "w-2/5"].map((w) => (
              <li key={w} className="flex items-center gap-3 py-3">
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton shape="pill" className={`h-3 ${w}`} />
                  <Skeleton shape="pill" className="h-2.5 w-56" />
                </div>
                <Skeleton className="h-8 w-28 rounded-control" />
              </li>
            ))}
          </ul>
        ) : props.list.backups.length === 0 ? (
          <p className="mt-2 text-[13px] text-muted">
            Для {props.gameName} пока нет бекапов. Создайте первый снимок выше или включите автобекап перед обновлением сборки.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-line/60">
            {props.list.backups.map((b) => {
              const trigger = triggerBadge(b.trigger);
              const otherInstance = props.activeInstanceDir && !isSameDir(b.instanceDir, props.activeInstanceDir);
              const restoringThis = confirmRestore === b.id;
              const deletingThis = confirmDelete === b.id;
              return (
                <li key={b.id} className="py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium text-fg">{b.name}</span>
                        <Badge size="sm" variant="secondary">
                          {scopeBadge(b.scope)}
                        </Badge>
                        {trigger && (
                          <Badge size="sm" variant="info">
                            {trigger}
                          </Badge>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted">
                        <span>
                          {new Date(b.createdAt).toLocaleString("ru-RU", {
                            day: "numeric",
                            month: "long",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                        {b.buildVersion && <span>· Сборка {b.buildVersion}</span>}
                        {b.modsCount > 0 && (
                          <span>
                            · {b.modsCount} {plural(b.modsCount, "мод", "мода", "модов")}
                          </span>
                        )}
                        <span className="font-mono tabular-nums">· {formatBytes(b.totalBytes)}</span>
                        {otherInstance && <span className="text-warn">· Другая установка: {b.instanceName}</span>}
                      </div>
                    </div>

                    {!restoringThis && !deletingThis && (
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          className="h-8 text-[13px]"
                          disabled={busy || !!restoreBlockedReason}
                          title={restoreBlockedReason}
                          onClick={() => {
                            setConfirmDelete(null);
                            setBackupBefore(false);
                            setConfirmRestore(b.id);
                          }}
                        >
                          <RotateCcw size={14} />
                          Восстановить
                        </Button>
                        <Button
                          variant="ghost"
                          className="h-8 px-2 text-muted hover:text-bad"
                          disabled={busy || deleting === b.id}
                          title="Удалить бекап"
                          aria-label={`Удалить бекап ${b.name}`}
                          onClick={() => {
                            setConfirmRestore(null);
                            setConfirmDelete(b.id);
                          }}
                        >
                          {deleting === b.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                        </Button>
                      </div>
                    )}
                  </div>

                  {restoringThis && (
                    <div className="mt-3 rounded-control border border-line bg-raised/50 p-3 text-[13px]">
                      <div className="text-fg">
                        Восстановить «{b.name}» ({scopeBadge(b.scope).toLowerCase()}) в текущую установку MO2?
                        {otherInstance && ` Бекап снят с установки «${b.instanceName}».`}
                      </div>
                      <label className="mt-2.5 flex cursor-pointer items-center gap-2 text-[12px] text-muted">
                        <Checkbox checked={backupBefore} onChange={setBackupBefore} />
                        <span>Сначала сохранить текущее состояние на случай отката</span>
                      </label>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <Button
                          variant="primary"
                          className="h-8 text-[13px]"
                          disabled={busy}
                          onClick={() => {
                            setConfirmRestore(null);
                            props.onRestore(b.id, backupBefore);
                          }}
                        >
                          <RotateCcw size={14} />
                          Да, восстановить
                        </Button>
                        <Button variant="ghost" className="h-8 text-[13px]" onClick={() => setConfirmRestore(null)}>
                          Отмена
                        </Button>
                      </div>
                    </div>
                  )}

                  {deletingThis && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-control border border-line bg-raised/50 p-3 text-[13px]">
                      <span className="text-muted">Удалить бекап «{b.name}» и освободить неиспользуемые файлы?</span>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="danger"
                          className="h-8 text-[13px]"
                          disabled={busy || deleting !== null}
                          onClick={() => {
                            setConfirmDelete(null);
                            setDeleting(b.id);
                            void Promise.resolve(props.onDelete(b.id)).finally(() => setDeleting(null));
                          }}
                        >
                          <Trash2 size={14} />
                          Удалить
                        </Button>
                        <Button variant="ghost" className="h-8 text-[13px]" onClick={() => setConfirmDelete(null)}>
                          Отмена
                        </Button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {props.hasBuild && (
        <div className="panel px-5 py-5">
          <div className="text-sm font-medium">Автобекап перед обновлением сборки</div>
          <div className="mt-0.5 text-[13px] text-muted">
            Настройка действует для {props.gameName}. Старые автобекапы удаляются автоматически, ручные бекапы не затрагиваются.
          </div>
          <div className="mt-3 space-y-4">
            <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
              <Checkbox
                checked={props.settings.autoBeforeUpdate}
                onChange={(on) => props.onChangeSettings({ ...props.settings, autoBeforeUpdate: on })}
                className="mt-0.5"
              />
              <span>
                <span className="block text-fg">Создавать бекап перед обновлением или сменой версии сборки</span>
                <span className="block text-[12px] text-muted">
                  Срабатывает перед изменением версии уже установленной сборки.
                </span>
              </span>
            </label>
            {props.settings.autoBeforeUpdate && (
              <div className="ml-6 space-y-3">
                <div>
                  <div className="mb-1.5 text-[12px] text-muted">Что сохранять в автобекап</div>
                  <div role="group" aria-label="Объём автобекапа" className={`flex-wrap ${segmentedGroupClassName}`}>
                    {scopes.map(([id, label]) => (
                      <SegmentedItem
                        key={id}
                        pressed={effectiveAutoScope === id}
                        onClick={() => props.onChangeSettings({ ...props.settings, autoScope: id })}
                      >
                        {label}
                      </SegmentedItem>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="mb-1.5 text-[12px] text-muted">Сколько автобекапов хранить</div>
                  <div role="group" aria-label="Лимит автобекапов" className={`flex-wrap ${segmentedGroupClassName}`}>
                    {AUTO_KEEP_CHOICES.map((count) => (
                      <SegmentedItem
                        key={count}
                        pressed={props.settings.autoKeep === count}
                        onClick={() => props.onChangeSettings({ ...props.settings, autoKeep: count })}
                      >
                        {count}
                      </SegmentedItem>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function Backups() {
  const {
    settings,
    games,
    status,
    progress,
    backups,
    backupProgress,
    refreshBackups,
    startBackupCreate,
    startBackupRestore,
    deleteBackup,
    saveSettings,
    run,
  } = useApp();
  const [name, setName] = useState("");
  const [scope, setScope] = useState<BackupScope>("full");

  const activeGame = settings?.activeGame;
  useEffect(() => {
    if (activeGame) void refreshBackups();
  }, [activeGame, refreshBackups]);

  if (!settings) return null;
  const game = games?.games.find((g) => g.id === settings.activeGame);
  const inst = activeInstance(settings);
  const hasBuild = !!inst?.modpack && !!status?.installedVersion;
  const cfg = backupSettings(settings);
  const locked = !!progress || !!status?.updating || !!status?.gameRunning || !!status?.mo2Running;
  const lockReason = progress || status?.updating
    ? "Дождитесь окончания обновления сборки"
    : "Закройте игру и Mod Organizer 2";

  const changeSettings = (next: BackupSettings) =>
    run(async () => {
      await saveSettings({ ...settings, ...setBackupSettings(settings, next) });
    });

  return (
    <BackupsView
      gameName={game?.name ?? settings.activeGame}
      hasBuild={hasBuild}
      mo2Installed={!!status?.mo2Installed}
      activeInstanceDir={settings.instanceDir}
      coopActive={!!status?.coopActive}
      locked={locked}
      lockReason={lockReason}
      list={backups}
      progress={backupProgress}
      settings={cfg}
      name={name}
      scope={scope}
      onNameChange={setName}
      onScopeChange={setScope}
      onCreate={() => {
        const trimmed = name.trim() || null;
        setName("");
        void startBackupCreate(trimmed, scope);
      }}
      onRestore={(id, before) => void startBackupRestore(id, before)}
      onDelete={(id) => void deleteBackup(id)}
      onCancel={() => void api.backupCancel()}
      onOpenFolder={() => void run(() => api.openFolder("backups"))}
      onChangeSettings={changeSettings}
    />
  );
}
