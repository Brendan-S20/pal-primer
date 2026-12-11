import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getPlatformJobs } from "@/lib/platform-jobs.functions";
import { JOB_PAGE_SIZE, JOB_SOURCES, type JobSource } from "@/lib/platform-jobs";
import { pageTitle } from "@/lib/page-title";
import { PAGE_LOAD_FAILED } from "@/lib/admin-load-error";

export const Route = createFileRoute("/platform/jobs")({
  head: () => ({ meta: [{ title: pageTitle("Sends & jobs", "Platform admin") }, { name: "robots", content: "noindex" }] }),
  component: JobsPage,
});

function fmtDate(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function JobsPage() {
  const fn = useServerFn(getPlatformJobs);
  const [source, setSource] = useState<JobSource>("email");
  const [failuresOnly, setFailuresOnly] = useState(true);
  const [page, setPage] = useState(0);
  const q = useQuery({
    queryKey: ["platform", "jobs", source, failuresOnly, page],
    queryFn: () => fn({ data: { source, failuresOnly, page } }),
    placeholderData: keepPreviousData,
  });
  const rows = q.data?.rows ?? [];
  const total = q.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / JOB_PAGE_SIZE));

  const chip = (label: string, on: boolean, pick: () => void) => (
    <Button
      key={label}
      type="button"
      size="sm"
      variant={on ? "default" : "outline"}
      aria-pressed={on}
      onClick={() => { pick(); setPage(0); }}
    >
      {label}
    </Button>
  );

  return (
    <Card>
      <CardHeader className="gap-3">
        <CardTitle>Sends &amp; jobs</CardTitle>
        <div className="flex flex-wrap gap-2" role="group" aria-label="What to list">
          {JOB_SOURCES.map((s) => chip(s.label, source === s.id, () => setSource(s.id)))}
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Which results">
          {chip("Failures", failuresOnly, () => setFailuresOnly(true))}
          {chip("Everything", !failuresOnly, () => setFailuresOnly(false))}
        </div>
        {source === "email" && !failuresOnly && (
          <p className="text-sm text-muted-foreground">
            This is the send log: an email has a pending entry when queued, then one for what happened.
          </p>
        )}
      </CardHeader>
      <CardContent>
        {q.isLoading ? (
          <div className="text-sm text-muted-foreground">Loading…</div>
        ) : q.isError ? (
          <div className="text-sm text-destructive">{PAGE_LOAD_FAILED}</div>
        ) : rows.length === 0 ? (
          <div className="text-sm text-muted-foreground">
            {failuresOnly ? "No failures recorded." : "Nothing recorded yet."}
          </div>
        ) : (
          <ul className="divide-y">
            {rows.map((r) => (
              <li key={r.id} className="py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Badge variant="outline">{r.status}</Badge>
                    <span className="min-w-0 break-all font-medium">{r.what}</span>
                    {r.to && <span className="min-w-0 break-all">{r.to}</span>}
                    {r.org && <span className="min-w-0 break-words text-xs text-muted-foreground">{r.org}</span>}
                  </div>
                  <span className="text-xs text-muted-foreground">{fmtDate(r.at)}</span>
                </div>
                {r.why && <div className="mt-1 break-words text-muted-foreground">{r.why}</div>}
              </li>
            ))}
          </ul>
        )}
        {total > JOB_PAGE_SIZE && (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" disabled={page === 0 || q.isFetching} onClick={() => setPage(page - 1)}>
              Newer
            </Button>
            <span className="text-sm text-muted-foreground">Page {page + 1} of {pages}</span>
            <Button type="button" variant="outline" disabled={page + 1 >= pages || q.isFetching} onClick={() => setPage(page + 1)}>
              Older
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
