// @vitest-environment happy-dom
//
// Four Settings surfaces drew a failed load their own way instead of the way
// #945 settled on (SettingsLoadGate.tsx): the server's own text on the page,
// with no Try again, or an empty list as if nothing had ever been saved.
//
//   * Webhooks: the webhook list printed the raw error; a failed delivery
//     log read "Recent deliveries (0)" and "Nothing sent yet" under every
//     webhook.
//   * Refer HoundStack: the raw error, no Try again.
//   * Services → Training skills and Training packages: the raw error, no
//     Try again.
//
// Each is driven with a load that fails once with a developer's message and
// then answers. The page must not show that message, must say what did not
// load in the shared words, and Try again must read again and draw the data.
//
// Against 580dddf9 every block fails at its first assertion.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RAW = 'relation "webhook_endpoints" does not exist (PGRST205)';

const listWebhookEndpoints = vi.fn();
const listWebhookDeliveries = vi.fn();
const getMyReferralProgram = vi.fn();
const listTrainingSkills = vi.fn();
const listServicePackages = vi.fn();

vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/webhooks.functions", () => ({
  listWebhookEndpoints: (...a: unknown[]) => listWebhookEndpoints(...a),
  listWebhookDeliveries: (...a: unknown[]) => listWebhookDeliveries(...a),
  createWebhookEndpoint: vi.fn(),
  deleteWebhookEndpoint: vi.fn(),
  rotateWebhookSecret: vi.fn(),
  sendWebhookTest: vi.fn(),
  updateWebhookEndpoint: vi.fn(),
}));
vi.mock("@/lib/referrals.functions", () => ({
  getMyReferralProgram: (...a: unknown[]) => getMyReferralProgram(...a),
}));
vi.mock("@/lib/training-progress.functions", () => ({
  listTrainingSkills: (...a: unknown[]) => listTrainingSkills(...a),
  saveTrainingSkill: vi.fn(),
}));
vi.mock("@/lib/training-packages.functions", () => ({
  listServicePackages: (...a: unknown[]) => listServicePackages(...a),
  saveServicePackage: vi.fn(),
  setServicePackageActive: vi.fn(),
}));

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  for (const f of [
    listWebhookEndpoints,
    listWebhookDeliveries,
    getMyReferralProgram,
    listTrainingSkills,
    listServicePackages,
  ]) {
    f.mockReset();
  }
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

async function settle() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function render(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client: qc }, node));
  });
  await settle();
}

function text() {
  return host.textContent ?? "";
}

async function pressTryAgain(index = 0) {
  const buttons = [...host.querySelectorAll("button")].filter((b) => b.textContent === "Try again");
  expect(buttons.length).toBeGreaterThan(index);
  await act(async () => {
    buttons[index].click();
  });
  await settle();
}

const fail = () => Promise.reject(new Error(RAW));

describe("Webhooks", () => {
  const ENDPOINT = {
    id: "ep1",
    url: "https://hooks.example.test/in",
    description: "Zapier",
    events: ["visit.completed"],
    enabled: true,
    include_contact: false,
    consecutive_failures: 0,
    disabled_at: null,
    created_at: "2026-12-01T12:00:00Z",
    last_success_at: null,
    last_failure_at: null,
  };
  const DELIVERY = {
    id: "d1",
    endpoint_id: "ep1",
    event_type: "visit.completed",
    status: "delivered",
    attempts: 1,
    response_status: 200,
    last_error: null,
    created_at: "2026-12-02T12:00:00Z",
    delivered_at: "2026-12-02T12:00:01Z",
    next_attempt_at: null,
  };

  async function page() {
    const { Route } = await import("@/routes/_authenticated/settings.webhooks");
    const Page = (Route as unknown as { options: { component: () => ReactNode } }).options
      .component;
    await render(createElement(Page));
  }

  it("a failed webhook list says so, without the server's text, and Try again reads again", async () => {
    listWebhookEndpoints.mockImplementationOnce(fail).mockResolvedValue([ENDPOINT]);
    listWebhookDeliveries.mockResolvedValue([]);
    await page();

    expect(text()).not.toContain(RAW);
    expect(text()).toContain("We could not load your saved webhooks.");
    expect(text()).not.toContain("No webhooks yet.");

    await pressTryAgain();
    expect(text()).toContain("hooks.example.test");
  });

  it("a failed delivery log is not 'Nothing sent yet'", async () => {
    listWebhookEndpoints.mockResolvedValue([ENDPOINT]);
    listWebhookDeliveries.mockImplementationOnce(fail).mockResolvedValue([DELIVERY]);
    await page();

    expect(text()).toContain("hooks.example.test");
    expect(text()).not.toContain("Nothing sent yet");
    expect(text()).not.toContain("Recent deliveries (0)");
    expect(text()).toContain("We could not load your saved webhook deliveries.");

    await pressTryAgain();
    expect(text()).toContain("Recent deliveries (1)");
  });
});

describe("Refer HoundStack", () => {
  it("a failed load says so, without the server's text, and Try again reads again", async () => {
    getMyReferralProgram.mockImplementationOnce(fail).mockResolvedValue({
      code: "MAPLE20",
      link: "https://houndstack.example/r/MAPLE20",
      percent: 20,
      referrals: [],
      totals: { pending_cents: 0, earned_cents: 0, paid_cents: 0 },
    });
    const { Route } = await import("@/routes/_authenticated/settings.referrals");
    const Page = (Route as unknown as { options: { component: () => ReactNode } }).options
      .component;
    await render(createElement(Page));

    expect(text()).not.toContain(RAW);
    expect(text()).toContain("We could not load your saved referrals.");

    await pressTryAgain();
    expect(text()).toContain("MAPLE20");
  });
});

describe("Services → training cards", () => {
  it("Training skills: a failed load says so and Try again reads again", async () => {
    listTrainingSkills
      .mockImplementationOnce(fail)
      .mockResolvedValue({ skills: [{ id: "s1", name: "Loose-leash walking", active: true }] });
    const { TrainingSkillsCard } = await import("@/components/settings/TrainingSkillsCard");
    await render(createElement(TrainingSkillsCard, { canEdit: true }));

    expect(text()).not.toContain(RAW);
    expect(text()).toContain("We could not load your saved training skills.");
    expect(text()).not.toContain("No skills yet.");

    await pressTryAgain();
    expect(text()).toContain("Loose-leash walking");
  });

  it("Training packages: a failed load says so and Try again reads again", async () => {
    listServicePackages.mockImplementationOnce(fail).mockResolvedValue({ packages: [] });
    const { TrainingPackagesCard } = await import("@/components/settings/TrainingPackagesCard");
    await render(createElement(TrainingPackagesCard, { services: [], canEdit: true }));

    expect(text()).not.toContain(RAW);
    expect(text()).toContain("We could not load your saved training packages.");

    await pressTryAgain();
    expect(text()).toContain("No training packages yet.");
  });
});
