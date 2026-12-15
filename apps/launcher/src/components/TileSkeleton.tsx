import { Skeleton } from "./Skeleton";

export function TileSkeleton() {
  return (
    <div className="panel overflow-hidden">
      <Skeleton className="aspect-video w-full rounded-none" />
      <div className="space-y-2 px-4 py-3.5">
        <Skeleton shape="pill" className="h-3 w-3/4" />
        <Skeleton shape="pill" className="h-2.5 w-1/3" />
        <Skeleton shape="pill" className="h-2.5 w-full" />
      </div>
    </div>
  );
}
