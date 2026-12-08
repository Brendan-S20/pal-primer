// @vitest-environment happy-dom
//
// #1259: /setup step 1, reopened right after Save on a slow server, drew the
// values from before the save with Save enabled, so a second press wrote them
// back. Driven here with a real QueryClient, the real stepSave, cache patch,
// busy hook and Save button, and a server whose re-read is held open.

import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MutationObserver,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { BusinessSaveButton } from "@/components/SetupBusinessSave";
import { stepSave } from "@/lib/setup-step-save";
import {
  rememberSavedBusiness,
  SETUP_BUSINESS_SAVE_KEY,
  useSetupBusinessBusy,
  type SetupBusinessWritten,
} from "@/lib/setup-business-saved";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OLD = { name: "Old Name", contact_phone: null, contact_address: "1 Old St" };
const WRITTEN: SetupBusinessWritten = {
  branding: { name: "New Name", contactPhone: "313-555-0142", contactAddress: "2 New St" },
  dispatch: { timezone: "America/Detroit", workday_start: "07:00", workday_end: "15:00" },
  lines: ["dog_walking"],
  portalSlug: "new-name",
};

const held = () => {
  let release!: () => void;
  const wait = new Promise<void>((r) => (release = r));
  return { wait, release };
};

let server = OLD;
let read = Promise.resolve();

function StepOne() {
  const q = useQuery({
    queryKey: ["org-branding"],
    queryFn: async () => {
      await read;
      return server;
    },
    staleTime: 30_000,
  });
  const busy = useSetupBusinessBusy();
  return (
    <form id="setup-business">
      <output>{q.data?.name}</output>
      <BusinessSaveButton
        saving={busy.saving}
        refreshing={busy.refreshing}
        dispatch={{ isSuccess: true, isError: false }}
      />
    </form>
  );
}

let root: Root | null = null;
let host: HTMLElement;
const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));

async function open(qc: QueryClient) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <QueryClientProvider client={qc}>
        <StepOne />
      </QueryClientProvider>,
    ),
  );
  await tick();
}

async function leave() {
  await act(async () => root!.unmount());
  host.remove();
  root = null;
}

const shown = () => host.querySelector("output")!.textContent;
const button = () => document.querySelector("button")!;

const save = (qc: QueryClient, write: Promise<void>) =>
  new MutationObserver(
    qc,
    stepSave<SetupBusinessWritten>({
      qc,
      mutationKey: SETUP_BUSINESS_SAVE_KEY,
      save: async () => {
        await write;
        return WRITTEN;
      },
      refresh: [["org-branding"]],
      saved: (w) => rememberSavedBusiness(qc, w),
      onSaved: () => {},
      notify: { success: () => {}, error: () => {} },
    }),
  ).mutate();

afterEach(async () => {
  if (root) await leave();
  server = OLD;
  read = Promise.resolve();
});

describe("step 1 reopened right after Save", () => {
  it("holds Save while the write is still going, then shows the saved values", async () => {
    const qc = new QueryClient();
    await open(qc);
    await leave();

    const write = held();
    const done = save(qc, write.wait);
    await open(qc);
    expect(button().disabled).toBe(true);
    expect(button().textContent).toBe("Saving…");

    const reread = held();
    read = reread.wait;
    server = { ...OLD, name: "New Name" };
    await act(async () => {
      write.release();
      await done;
    });
    await tick();
    // The re-read has not answered, and the old name is already gone.
    expect(shown()).toBe("New Name");
    expect(button().disabled).toBe(true);
    expect(button().textContent).toBe("Loading your details…");

    reread.release();
    await tick();
    expect(button().disabled).toBe(false);
    expect(button().textContent).toBe("Save and continue");
  });

  it("keeps the saved values when the re-read fails", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await open(qc);
    read = Promise.reject(new Error("offline"));
    read.catch(() => {});
    await act(async () => void (await save(qc, Promise.resolve())));
    await tick();
    expect(shown()).toBe("New Name");
  });
});

describe("what a save puts in the cache", () => {
  it("patches every read step 1 draws from, and leaves unwritten fields", () => {
    const qc = new QueryClient();
    qc.setQueryData(["org-branding"], { ...OLD, contact_email: "office@example.com" });
    qc.setQueryData(["dispatch-settings"], { settings: { timezone: "UTC", work_days: [1] } });
    qc.setQueryData(["my-org"], { organization: { id: "o", portal_slug: "old-name" } });
    qc.setQueryData(["my-org-features"], { serviceLines: ["pet_waste"], other: true });
    rememberSavedBusiness(qc, WRITTEN);
    expect(qc.getQueryData(["org-branding"])).toMatchObject({
      name: "New Name",
      contact_address: "2 New St",
      contact_email: "office@example.com",
    });
    expect(qc.getQueryData(["dispatch-settings"])).toEqual({
      settings: { ...WRITTEN.dispatch, work_days: [1] },
    });
    expect(qc.getQueryData(["my-org"])).toMatchObject({
      organization: { id: "o", portal_slug: "new-name" },
    });
    expect(qc.getQueryData(["my-org-features"])).toEqual({
      serviceLines: ["dog_walking"],
      other: true,
    });
  });

  it("makes up no entry for a read nobody made", () => {
    const qc = new QueryClient();
    rememberSavedBusiness(qc, WRITTEN);
    expect(qc.getQueryCache().getAll()).toEqual([]);
  });

  it("is what BusinessPanel does with its save", () => {
    const src = readFileSync(
      join(import.meta.dirname, "..", "src/routes/_authenticated/setup.tsx"),
      "utf8",
    );
    const panel = src.slice(src.indexOf("function BusinessPanel("), src.indexOf("const MILES ="));
    expect(panel).toMatch(/mutationKey: SETUP_BUSINESS_SAVE_KEY,/);
    expect(panel).toMatch(/rememberSavedBusiness\(qc, written\);/);
    expect(panel).toMatch(/refreshing=\{busy\.refreshing\}/);
  });
});
