import { Badge } from "./Badge";

export function BetaBadge({ title }: { title?: string }) {
  return <Badge variant="info" size="sm" title={title}>beta</Badge>;
}
