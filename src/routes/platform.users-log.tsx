import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getPlatformUserLog } from "@/lib/platform-user-log.functions";
import type { UserLogFilter, UserLogKind } from "@/lib/platform-user-log";
import { pageTitle } from "@/lib/page-title";
import { PAGE_LOAD_FAILED } from "@/lib/admin-load-error";

export const Route = createFileRoute("/platform/users-log")({
  head: () => ({ meta: [{ title: pageTitle("User log", "Platform admin") }, { name: "robots", content: "noindex" }] }),
  component: UserLogPage,
});

const CHIPS: Array<{ id: UserLogFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "signup", label: "Sign-ups" },
  { id: "signin", label: "Sign-ins" },
  { id: "invite", label: "Invites" },
  { id: "role", label: "Role changes" },
  { id: "billing", label: "Billing" },
  { id: "admin", label: "Admin actions" },
];

const KIND_LABEL: Record<UserLogKind, string> = {
  signup: "Sign-up", signin: "Sign-in", invite: "Invite", role: "Role change",
  billing: "Billing", admin: "Admin action", account: "Account",
};

function fmtDate(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function UserLogPage() {
  const fn = useServerFn(getPlatformUserLog);
  const [filter, setFilter] = useState<UserLogFilter>("all");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setSearch(typed.trim()), 350);
    return () => clearTimeout(t);
  }, [typed]);

  const q = useInfiniteQuery({
    queryKey: ["platform", "user-log", filter, search],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => fn({ data: { filter, search: search || undefined, before: pageParam ?? undefined, limit: 50 } }),
    getNextPageParam: (last) => last.nextBefore,
  });
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  const missing = new Set(q.data?.pages.flatMap((p) => p.missing) ?? []);
  const waitsForDatabase =
    (missing.has("auth") && ["all", "signup", "signin"].includes(filter)) ||
    (missing.has("roles") && ["all", "role"].includes(filter));

  return (
    <Card>
      <CardHeader className="gap-3">
        <CardTitle>User log</CardTitle>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter the log">
          {CHIPS.map((c) => (
            <Button
              key={c.id}
              type="button"
              size="sm"
              variant={filter === c.id ? "default" : "outline"}
              aria-pressed={filter === c.id}
              onClick={() => setFilter(c.id)}
            >
              {c.label}
            </Button>
          ))}
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search by email"
            placeholder="Search by email"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="pl-8"
          />
        </div>
        {waitsForDatabase && (
          <p className="text-sm text-muted-foreground">
            Sign-ins and role changes appear once the database step is done.
          </p>
        )}
      </CardHeader>
      <CardContent>
        {q.isLoading ? (
          <div className="text-sm text-muted-foreground">Loading the log…</div>
        ) : q.isError ? (
          <div className="text-sm text-destructive">{PAGE_LOAD_FAILED}</div>
        ) : rows.length === 0 ? (
          <div className="text-sm text-muted-foreground">
            {search ? "No matches for that email." : "Nothing recorded for this filter yet."}
          </div>
        ) : (
          <ul className="divide-y">
            {rows.map((r) => (
              <li key={r.id} className="py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Badge variant="outline">{KIND_LABEL[r.kind]}</Badge>
                    <span className="min-w-0 break-all font-medium">{r.who}</span>
                    {r.org && <span className="min-w-0 break-words text-xs text-muted-foreground">{r.org}</span>}
                  </div>
                  <span className="text-xs text-muted-foreground">{fmtDate(r.at)}</span>
                </div>
                <div className="mt-1 break-words text-muted-foreground">{r.description}</div>
              </li>
            ))}
          </ul>
        )}
        {q.hasNextPage && (
          <div className="mt-4">
            <Button type="button" variant="outline" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
              {q.isFetchingNextPage ? "Loading…" : "Load more"}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
