import { api, type ModUpdateRow, type UpdatesView } from "./api";
import { updateDownloads } from "./catalog";

export const UPDATE_ALL_HINT = "Открыть страницы скачивания по очереди: каждое обновление встанет на место старой версии";

export function availableUpdates(updates: UpdatesView | null): ModUpdateRow[] {
  return (updates?.mods ?? []).filter((m) => m.status.kind === "update" && m.canUpdate);
}

export async function startModUpdates(rows: ModUpdateRow[], premium: boolean) {
  const { direct, popup } = updateDownloads(rows, premium);
  for (const d of direct) await api.nexusDownload(d.game, d.modId, d.fileId, true);
  await api.nexusOpenDownload(popup);
}
