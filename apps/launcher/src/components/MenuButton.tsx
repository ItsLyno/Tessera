import { MoreHorizontal } from "lucide-react";
import { memo } from "react";

export const MenuButton = memo(function MenuButton({ onOpen }: { onOpen: (x: number, y: number) => void }) {
  return (
    <button
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        onOpen(r.right, r.bottom + 4);
      }}
      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted opacity-0 transition-[opacity,background-color] group-hover/row:opacity-100 group-hover/sep:opacity-100 hover:bg-raised hover:text-fg focus-visible:opacity-100 aria-expanded:opacity-100"
      title="Действия с модом"
      aria-haspopup="menu"
    >
      <MoreHorizontal size={16} />
    </button>
  );
});
