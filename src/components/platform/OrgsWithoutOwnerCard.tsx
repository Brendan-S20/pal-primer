// Platform > Health: orgs with no active owner. Read only.
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getOrgsWithoutOwner } from "@/lib/platform-owners.functions";
import { OWNERLESS_LOAD_FAILED } from "@/lib/admin-load-error";

export function OrgsWithoutOwnerCard() {
  const read = useServerFn(getOrgsWithoutOwner);
  const q = useQuery({ queryKey: ["platform-orgs-without-owner"], queryFn: () => read() });
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle>Orgs with no active owner{q.data ? ` (${q.data.count})` : ""}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {q.isLoading && <p className="text-muted-foreground">Checking…</p>}
        {q.error && (
          <p className="text-destructive">
            {OWNERLESS_LOAD_FAILED}
          </p>
        )}
        {q.data && q.data.count === 0 && (
          <p className="text-muted-foreground">Every live org has an active owner.</p>
        )}
        {q.data && q.data.count > 0 && (
          <ul className="divide-y">
            {q.data.orgs.map((o) => (
              <li key={o.id} className="flex justify-between gap-3 py-1.5">
                <span className="font-medium">{o.name}</span>
                <span className="text-muted-foreground">
                  {o.id.slice(0, 8)} · {o.created_at.slice(0, 10)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
