import { createFileRoute, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { customerTitle } from "@/lib/page-title";

// What a failed request says, instead of the browser's own words ("Failed to
// fetch", "Unexpected token '<'"): see #1199.
const COULD_NOT_REACH =
  "We couldn't reach HoundStack. Check your connection and reload this page to try again.";

// A token the router read as a number or a list is no token: the page then says
// the link is invalid, not the generic route error.
const searchSchema = z.object({ token: z.string().optional().catch(undefined) });

export const Route = createFileRoute("/unsubscribe")({
  validateSearch: (s) => searchSchema.parse(s),
  head: () => ({ meta: [{ title: customerTitle("Unsubscribe") }] }),
  component: UnsubscribePage,
});

type State =
  | { kind: "loading" }
  | { kind: "invalid" }
  | { kind: "already" }
  // error: the confirm request failed. The button stays so the person can
  // press it again instead of reloading (#1286).
  | { kind: "ready"; error?: string }
  | { kind: "success" }
  | { kind: "error"; message: string };

function UnsubscribePage() {
  const { token } = useSearch({ from: "/unsubscribe" });
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    if (!token) return setState({ kind: "invalid" });
    (async () => {
      try {
        const r = await fetch(`/email/unsubscribe?token=${encodeURIComponent(token)}`);
        // Only a 400/404 says the link is bad. A 500 says nothing about the
        // link, so it must not read "invalid or has expired" (#1286).
        if (r.status === 400 || r.status === 404) return setState({ kind: "invalid" });
        if (!r.ok) return setState({ kind: "error", message: COULD_NOT_REACH });
        const body = await r.json();
        if (body.valid === false && body.reason === "already_unsubscribed") {
          return setState({ kind: "already" });
        }
        if (body.valid === true) return setState({ kind: "ready" });
        setState({ kind: "invalid" });
      } catch (e) {
        setState({ kind: "error", message: COULD_NOT_REACH });
      }
    })();
  }, [token]);

  const confirm = async () => {
    if (!token) return;
    setState({ kind: "loading" });
    try {
      const r = await fetch("/email/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (r.status === 400 || r.status === 404) return setState({ kind: "invalid" });
      const body = r.ok ? await r.json() : null;
      if (body?.success) setState({ kind: "success" });
      else if (body?.reason === "already_unsubscribed") setState({ kind: "already" });
      // Never the server's own words ("Failed to process unsubscribe") (#1286).
      else setState({ kind: "ready", error: COULD_NOT_REACH });
    } catch {
      setState({ kind: "ready", error: COULD_NOT_REACH });
    }
  };

  return (
    <main className="min-h-screen flex items-center justify-center bg-background px-4">
      <div className="max-w-md w-full text-center border rounded-xl p-8 bg-card">
        <h1 className="text-2xl font-semibold">Email preferences</h1>
        {state.kind === "loading" && <p className="mt-4 text-muted-foreground">Loading…</p>}
        {state.kind === "invalid" && (
          <p className="mt-4 text-muted-foreground">
            This unsubscribe link is invalid or has expired.
          </p>
        )}
        {state.kind === "already" && (
          <p className="mt-4 text-muted-foreground">
            You're already unsubscribed. Nothing else to do.
          </p>
        )}
        {state.kind === "ready" && (
          <>
            <p className="mt-4 text-muted-foreground">
              Confirm you want to stop receiving emails at this address.
            </p>
            {state.error && (
              <p role="alert" className="mt-4 text-destructive">
                {state.error}
              </p>
            )}
            <button
              onClick={confirm}
              className="mt-6 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              Unsubscribe
            </button>
          </>
        )}
        {state.kind === "success" && (
          <p className="mt-4 text-muted-foreground">
            You've been unsubscribed. Sorry to see you go.
          </p>
        )}
        {state.kind === "error" && <p className="mt-4 text-destructive">{state.message}</p>}
      </div>
    </main>
  );
}
