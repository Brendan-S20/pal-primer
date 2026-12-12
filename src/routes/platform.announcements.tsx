import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  listAnnouncements, createAnnouncement, deleteAnnouncement, sendAnnouncementEmails,
} from "@/lib/platform-directory.functions";
import { useConfirmDialog } from "@/components/ConfirmDialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Trash2, Megaphone, Send } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime } from "@/lib/format";
import { titleHead } from "@/lib/page-title";
import i18n from "@/lib/i18n";
import { readableError } from "@/lib/readable-error";
import { ACCESS_NOT_CHECKED, ANNOUNCEMENT_NOT_SENT } from "@/lib/admin-load-error";

export const Route = createFileRoute("/platform/announcements")({
  head: () => titleHead("Announcements", "Platform admin"),
  component: AnnouncementsPage,
});

const SEV_TONE: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  info: "outline", success: "default", warning: "secondary", critical: "destructive",
};

function AnnouncementsPage() {
  const qc = useQueryClient();
  const listFn = useServerFn(listAnnouncements);
  const createFn = useServerFn(createAnnouncement);
  const delFn = useServerFn(deleteAnnouncement);

  const q = useQuery({ queryKey: ["platform", "announcements"], queryFn: () => listFn() });

  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    title: "", body: "", severity: "info" as const,
    audience: "all" as const, starts_at: "", ends_at: "", send_email: false,
  });

  const create = useMutation({
    mutationFn: (v: any) => createFn({ data: v }),
    onSuccess: () => {
      toast.success("Announcement published");
      setOpen(false);
      setForm({ title: "", body: "", severity: "info", audience: "all", starts_at: "", ends_at: "", send_email: false });
      qc.invalidateQueries({ queryKey: ["platform", "announcements"] });
    },
    onError: (e: any) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  const { confirm, dialog } = useConfirmDialog();

  const del = useMutation({
    mutationFn: (id: string) => delFn({ data: { id } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["platform", "announcements"] }),
    onError: (e: any) => toast.error(readableError(e, i18n.t("common.notSaved"))),
  });

  // Sending is a human decision, not a schedule — see
  // lib/announcement-emails.server for why there is no cron.
  const sendFn = useServerFn(sendAnnouncementEmails);
  const send = useMutation({
    mutationFn: (id: string) => sendFn({ data: { id } }),
    onSuccess: (r: any) => {
      if (r.skipped === "expired") {
        toast.info("That announcement has already ended, so nothing was sent.");
      } else if (r.found === 0) {
        // Not a failure: it was already emailed, or email was never switched on.
        toast.info("Nothing to send — this announcement has already been emailed.");
      } else if (r.enqueued === 0) {
        // Distinct from the above on purpose. "Nobody matched" is a targeting
        // problem the admin can fix; silence would have looked like success.
        toast.warning(
          "No recipients matched that audience, so no email was sent. Check the audience and that tenants have a contact email on file.",
        );
      } else {
        toast.success(`Queued ${r.enqueued} email${r.enqueued === 1 ? "" : "s"}.`);
      }
      qc.invalidateQueries({ queryKey: ["platform", "announcements"] });
    },
    onError: (e: any) => {
      // Whatever went wrong is for the log; the screen says one sentence (#1481).
      console.error("announcement send failed", e);
      toast.error(e instanceof Error && e.message === ACCESS_NOT_CHECKED ? ACCESS_NOT_CHECKED : ANNOUNCEMENT_NOT_SENT);
    },
  });

  function submit() {
    create.mutate({
      title: form.title,
      body: form.body,
      severity: form.severity,
      audience: form.audience,
      starts_at: form.starts_at ? new Date(form.starts_at).toISOString() : null,
      ends_at: form.ends_at ? new Date(form.ends_at).toISOString() : null,
      send_email: form.send_email,
    });
  }

  return (
    <div className="space-y-6">
      {dialog}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">Announcements</h1>
          <p className="text-sm text-muted-foreground">Broadcast in-app banners to tenants. Optionally email them too.</p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button>New announcement</Button></DialogTrigger>
          <DialogContent className="max-w-lg">
            <DialogHeader><DialogTitle>Publish announcement</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Title</Label><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></div>
              <div><Label>Body</Label><Textarea value={form.body} rows={5} onChange={(e) => setForm({ ...form, body: e.target.value })} placeholder="Markdown-lite. Keep it short. Banners get truncated." /></div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Severity</Label>
                  <Select value={form.severity} onValueChange={(v: any) => setForm({ ...form, severity: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="info">Info</SelectItem>
                      <SelectItem value="success">Success</SelectItem>
                      <SelectItem value="warning">Warning</SelectItem>
                      <SelectItem value="critical">Critical</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Audience</Label>
                  <Select value={form.audience} onValueChange={(v: any) => setForm({ ...form, audience: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All tenants</SelectItem>
                      <SelectItem value="active">Active plans</SelectItem>
                      <SelectItem value="trialing">Trialing</SelectItem>
                      <SelectItem value="past_due">Past-due</SelectItem>
                      <SelectItem value="admins">Owners & admins only</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Starts</Label><Input type="datetime-local" value={form.starts_at} onChange={(e) => setForm({ ...form, starts_at: e.target.value })} /></div>
                <div><Label>Ends</Label><Input type="datetime-local" value={form.ends_at} onChange={(e) => setForm({ ...form, ends_at: e.target.value })} /></div>
              </div>
              <div className="flex items-center justify-between rounded-md border p-3">
                <div>
                  <div className="text-sm font-medium">Also send email</div>
                  {/* Was "Sends when the announcement first goes live", which
                      described a scheduler that does not exist — so an admin
                      ticked this, published, and nothing was ever emailed. */}
                  <div className="text-xs text-muted-foreground">Marks it for email. Nothing goes out until you press Send emails on the announcement.</div>
                </div>
                <Switch checked={form.send_email} onCheckedChange={(v) => setForm({ ...form, send_email: v })} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button onClick={submit} disabled={create.isPending || !form.title || !form.body}>Publish</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      <div className="space-y-3">
        {(q.data?.rows ?? []).map((a) => {
          const now = Date.now();
          const live =
            (!a.starts_at || new Date(a.starts_at).getTime() <= now) &&
            (!a.ends_at || new Date(a.ends_at).getTime() >= now);
          return (
            <Card key={a.id}>
              <CardHeader className="flex flex-row items-start justify-between gap-3 pb-2">
                <div>
                  <CardTitle className="text-base">
                    <span className="mr-2">{a.title}</span>
                    <Badge variant={SEV_TONE[a.severity] ?? "outline"}>{a.severity}</Badge>
                    <Badge variant="outline" className="ml-1">{a.audience}</Badge>
                    {live ? <Badge className="ml-1">Live</Badge> : <Badge variant="secondary" className="ml-1">Scheduled/ended</Badge>}
                    {a.send_email && a.email_sent_at ? <Badge variant="outline" className="ml-1">Emailed</Badge> : null}
                  </CardTitle>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {a.starts_at ? `Starts ${formatDateTime(a.starts_at)}` : "No start"} · {a.ends_at ? `Ends ${formatDateTime(a.ends_at)}` : "No end"}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {a.send_email && !a.email_sent_at && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={send.isPending}
                      onClick={async () => {
                        const ok = await confirm({
                          title: `Email "${a.title}" to every ${a.audience} tenant?`,
                          description: (
                            <>
                              <p>
                                This queues one email per matching organization, to the contact
                                address on file. It cannot be recalled once queued.
                              </p>
                              <p>
                                Each recipient is only ever mailed once for this announcement, so
                                pressing it twice is safe.
                              </p>
                            </>
                          ),
                          confirmLabel: "Send emails",
                        });
                        if (ok) send.mutate(a.id);
                      }}
                    >
                      <Send className="mr-1 h-3 w-3 shrink-0" />
                      {send.isPending ? "Sending…" : "Send emails"}
                    </Button>
                  )}
                  <Button variant="ghost" size="icon" onClick={() => del.mutate(a.id)} aria-label="Delete">
                    <Trash2 className="h-4 w-4 shrink-0" />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="whitespace-pre-wrap text-sm">{a.body}</CardContent>
            </Card>
          );
        })}
        {q.isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : (q.data?.rows ?? []).length === 0 ? (
          <EmptyState
            icon={<Megaphone className="h-5 w-5 shrink-0" />}
            title="No announcements yet"
            description="Publish a banner to notify tenants about maintenance, new features, or important updates."
          />
        ) : null}
      </div>
    </div>
  );
}
