import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BackupList, BackupSettings, BackupSummary } from "../api";
import { BackupsView, availableScopes } from "./Backups";

const sampleBackup: BackupSummary = {
  id: 1_700_000_000_000,
  name: "Автобекап перед обновлением до 2.4.0",
  game: "cyberpunk2077",
  instanceName: "LYNO//HARDWIRED",
  instanceDir: "C:/Tessera/instance",
  buildVersion: "2.3.0",
  scope: "full",
  trigger: "autoUpdate",
  createdAt: 1_700_000_000_000,
  totalFiles: 1200,
  totalBytes: 20 * 1024 ** 3,
  storedBytes: 12 * 1024 ** 3,
  modsCount: 150,
};

const otherInstanceBackup: BackupSummary = {
  ...sampleBackup,
  id: 1_700_000_100_000,
  name: "Мой набор",
  instanceName: "Свой MO2",
  instanceDir: "D:/MO2",
  buildVersion: null,
  scope: "userAndConfig",
  trigger: "manual",
  totalBytes: 2 * 1024 ** 3,
  storedBytes: 1 * 1024 ** 3,
  modsCount: 14,
};

const sampleList: BackupList = {
  backups: [otherInstanceBackup, sampleBackup],
  storeBytes: 13 * 1024 ** 3,
  storeDir: "C:/Tessera/backups/cyberpunk2077",
};

const defaultCfg: BackupSettings = {
  autoBeforeUpdate: true,
  autoScope: "full",
  autoKeep: 3,
};

const noop = () => {};

describe("BackupsView", () => {
  it("offers userAndConfig scope only when a build is installed", () => {
    expect(availableScopes(true).map(([id]) => id)).toEqual(["full", "userAndConfig", "configOnly"]);
    expect(availableScopes(false).map(([id]) => id)).toEqual(["full", "configOnly"]);
  });

  it("renders per-game backups, deduplicated disk usage, badges, and instance mismatch note", () => {
    const html = renderToStaticMarkup(
      <BackupsView
        gameName="Cyberpunk 2077"
        hasBuild={true}
        mo2Installed={true}
        activeInstanceDir="C:/Tessera/instance"
        coopActive={false}
        locked={false}
        lockReason=""
        list={sampleList}
        progress={null}
        settings={defaultCfg}
        name=""
        scope="full"
        onNameChange={noop}
        onScopeChange={noop}
        onCreate={noop}
        onRestore={noop}
        onDelete={noop}
        onCancel={noop}
        onOpenFolder={noop}
        onChangeSettings={noop}
      />,
    );

    expect(html).toContain("Cyberpunk 2077");
    expect(html).toContain("Автобекап перед обновлением до 2.4.0");
    expect(html).toContain("Авто");
    expect(html).toContain("Полный");
    expect(html).toContain("Свои моды");
    expect(html).toContain("Сборка 2.3.0");
    expect(html).toContain("Другая установка: Свой MO2");
    expect(html).toContain("13 ГБ");
  });

  it("disables create and restore buttons when locked and shows progress while running", () => {
    const html = renderToStaticMarkup(
      <BackupsView
        gameName="Cyberpunk 2077"
        hasBuild={true}
        mo2Installed={true}
        activeInstanceDir="C:/Tessera/instance"
        coopActive={false}
        locked={true}
        lockReason="Закройте игру и Mod Organizer 2"
        list={sampleList}
        progress={{ step: { index: 2, total: 3, label: "Сохранение файлов" }, bytes: { done: 512, total: 1024 }, retry: null }}
        settings={defaultCfg}
        name=""
        scope="full"
        onNameChange={noop}
        onScopeChange={noop}
        onCreate={noop}
        onRestore={noop}
        onDelete={noop}
        onCancel={noop}
        onOpenFolder={noop}
        onChangeSettings={noop}
      />,
    );

    expect(html).toContain("Сохранение файлов");
    expect(html).toContain("Отменить");
    const createBtn = html.match(/<button[^>]*>(?:(?!<\/button>).)*Создать бекап/)?.[0] ?? "";
    expect(createBtn).toContain('disabled=""');
  });
});
