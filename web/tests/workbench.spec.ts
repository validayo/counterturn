import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { LIMIT, parseExperiment, tag } from "../src/data";
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const evidence = async (p: Page) =>
  parseExperiment(
    await (
      await p.request.get(
        "/api/run/" + (process.env.COUNTERTURN_TEST_RUN ?? "durable-01"),
      )
    ).text(),
  );
test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/Counterturn/);
  await expect(page.locator(".brand")).toHaveText("Counterturn");
  await expect(page.locator(".workspace")).toBeVisible();
});
test("navigate by event, follow the recorded parent and inspect dispositions", async ({
  page: p,
}) => {
  const x = await evidence(p),
    r = x.branches.find((b) => b.id === "race/305/jitter-4")!.executions
      .observed;
  const child = r.events.find((e) => e.parent != null)!;
  await button(p, "Reset").click();
  const range = p.getByLabel("Execution time");
  await expect(range).toHaveValue("0");
  await button(p, "Next event").click();
  await expect(p.locator("aside .eyebrow").first()).toContainText("#0");
  await p.keyboard.press("ArrowRight");
  await expect(p.locator("aside .eyebrow").first()).toContainText("#1");
  await button(p, "Events").click();
  await p.locator(".row").nth(child.id).click();
  await p.locator("button.jump").click();
  await expect(p.locator("aside .eyebrow").first()).toContainText(
    "#" + child.parent,
  );
  await button(p, "Payments").click();
  await expect(p.locator(".row")).toHaveCount(r.state.accepted.length);
  await p.keyboard.press("End");
  await expect(p.locator(".strip")).toContainText(
    "Settled " + r.state.paid.length,
  );
  await range.press("Home");
  await range.press("ArrowRight");
  expect(Number(await range.inputValue())).toBeGreaterThan(0);
  await p.getByLabel("Playback speed").selectOption("2");
  await button(p, "Play").click();
  await button(p, "Pause").click();
  await p.getByLabel("Execution source").selectOption("model");
  await expect(p.getByText(/Simulated replay/)).toBeVisible();
  await p.getByLabel("Workers").selectOption("2");
  await expect(p.locator(".node.worker")).toHaveCount(2);
  await p.getByLabel("Policy").selectOption("aware");
  await expect(p.getByText(/controlled experiment/i)).toBeVisible();
});
test("branch comparison stays paired and synchronized", async ({ page: p }) => {
  await p.keyboard.press("2");
  await p.getByLabel("Baseline").selectOption("race/305/durable-2");
  await p.getByLabel("Alternative").selectOption("race/305/aware-4");
  await expect(p.locator(".plots .timeline")).toHaveCount(2);
  await button(p, "Next event").click();
  const positions = await p.getByTestId("cursor").allTextContents();
  expect(positions[0].split(" ·")[0]).toEqual(positions[1].split(" ·")[0]);
  await p.locator(".difference").click();
  await expect(p.locator("table")).toContainText("Amplification");
  await p.getByLabel("Allocation").selectOption("priority");
  await expect(p.getByLabel("Alternative")).toHaveValue(/^priority\/305\//);
});
test("separate stale writes from stalled progress and follow same-time reads", async ({
  page: p,
}) => {
  await p.keyboard.press("3");
  await expect(p.getByText(/Slot conflict/)).toBeVisible();
  await expect(p.getByText("Write · refund")).toBeVisible();
  await p.getByLabel("Cause 1", { exact: true }).last().click();
  await expect(
    p.locator(".duo section").last().locator(".current"),
  ).toContainText("Read");
  await button(p, "Retry exhaustion").click();
  await expect(p.getByText(/Progress failure/)).toBeVisible();
  await expect(p.getByText(/Budget exhausted/)).toHaveCount(1);
  await button(p, "Full retry workload").click();
  await expect(p.getByText(/Budget exhausted/)).toHaveCount(2);
});
test("validation follows the export and sensitivity rankings", async ({
  page: p,
}) => {
  const x = await evidence(p);
  await p.keyboard.press("4");
  for (const rule of ["priority", "race"] as const) {
    await p.getByLabel("Allocation").selectOption(rule);
    const d = x.summary[rule].decision;
    await expect(p.locator(".validation .panelhead")).toContainText(
      d.recommendation ?? "Recommendation withheld",
    );
    await p.getByLabel("Sensitivity").selectOption("late_release");
    if (d.rankings.late_release.length)
      await expect(p.locator(".ranking tbody button").first()).toHaveText(
        d.rankings.late_release[0],
      );
  }
});
test("reject invalid and oversized imports, retain evidence and render explicit decision states", async ({
  page: p,
}) => {
  const input = p.locator("input[type=file]");
  const upload = (buffer: Buffer) =>
    input.setInputFiles({
      name: "sample.json",
      mimeType: "application/json",
      buffer,
    });
  await upload(Buffer.from("{}"));
  await expect(p.getByRole("alert")).toContainText("Unsupported");
  await upload(Buffer.alloc(LIMIT + 1));
  await expect(p.getByRole("alert")).toContainText("16 MiB");
  await expect(p.locator(".workspace")).toBeVisible();
  const x = await evidence(p),
    b = x.branches.find((b) => b.id === "race/305/jitter-4")!,
    d = x.summary.race.decision;
  const selected = tag(b);
  for (const name of Object.keys(d.statuses)) d.statuses[name] = "insufficient";
  d.recommendation = selected;
  d.statuses[selected] = "supported_in_sample";
  d.reasons[selected] = [];
  await upload(Buffer.from(JSON.stringify(x)));
  await expect(p.getByText(/provenance unverified/)).toBeVisible();
  await p.keyboard.press("4");
  await expect(p.locator(".panelhead")).toContainText("Supported in sample");
  d.recommendation = null;
  d.statuses[selected] = "rejected_safety";
  b.executions.observed.metrics.violations = ["slot_conflict"];
  await upload(Buffer.from(JSON.stringify(x)));
  await expect(p.locator("aside")).toContainText("slot_conflict");
  await p.keyboard.press("4");
  await button(p, selected).click();
  await expect(p.locator("aside")).toContainText("Rejected");
});
test("keyboard shortcuts, light theme and narrow viewports", async ({
  page: p,
}) => {
  await p.keyboard.press("?");
  await expect(p.getByRole("dialog")).toBeVisible();
  await p.keyboard.press("Escape");
  await p.keyboard.press("i");
  await expect(p.locator("aside")).toHaveCount(0);
  await p.keyboard.press("i");
  await button(p, "Change theme").click();
  for (const width of [1280, 768, 390]) {
    await p.setViewportSize({ width, height: 844 });
    for (const key of ["1", "2", "3", "4", "5"]) {
      await p.keyboard.press(key);
      if (key === "3") await expect(p.locator(".cases")).toBeVisible();
      expect(
        await p.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
    }
  }
});
test("accessible controls and contrast across workspaces", async ({
  page: p,
}) => {
  test.setTimeout(90000);
  for (const theme of ["dark", "light"]) {
    if (theme === "light") await button(p, "Change theme").click();
    await p.emulateMedia({ reducedMotion: "reduce" });
    for (const key of ["1", "2", "3", "4", "5"]) {
      await p.keyboard.press(key);
      if (key === "3") await expect(p.locator(".cases")).toBeVisible();
      const { violations } = await new AxeBuilder({ page: p })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();
      expect
        .soft(
          violations.map((v) => [
            v.id,
            v.nodes[0].target,
            v.nodes[0].failureSummary,
          ]),
          theme + key,
        )
        .toEqual([]);
    }
  }
});

test("preserve focus, precise selection and visibility across timeline and inspector", async ({
  page: p,
}) => {
  const btn = (n: string) => button(p, n);
  await expect(p.getByLabel("Execution time")).toHaveValue("0");
  await expect(p.locator(".strip")).toContainText("Confirmed 0");
  await expect(p.locator("aside details summary")).toContainText("Final audit");
  await btn("Reset").click();
  await p.keyboard.press("Space");
  await expect(btn("Pause")).toBeVisible();
  await p.keyboard.press("k");
  await expect(btn("Play")).toBeVisible();
  await btn("Events").click();
  await p.keyboard.press("End");
  await expect(p.locator(".row[aria-pressed=true]")).toBeInViewport({
    ratio: 0.9,
  });
  const id = await p.getByLabel("Select event", { exact: true }).inputValue();
  const span = p.locator(".bar.selected");
  await expect(span).toHaveAccessibleName(new RegExp("^Event " + id + " "));
  await btn("Bookmark event").click();
  await btn("Focus").click();
  await expect(btn("Pan left")).toBeEnabled();
  await expect(span).toBeInViewport();
  await btn("Pan left").click();
  await expect(btn("Pan right")).toBeEnabled();
  await btn("Fit execution").click();
  await btn("Expand Worker 01").click();
  await expect(p.locator(".lane.expanded")).toHaveCount(1);
  await p.reload();
  await p.getByLabel("Bookmarks", { exact: true }).selectOption(id);
  await expect(p.locator("aside .eyebrow").first()).toContainText("#" + id);
  await p.getByLabel("Filter payment").selectOption("0");
  for (const name of await p
    .locator(".bar")
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("aria-label"))))
    expect(name).toContain("P00");
  await p.locator(".node.provider").press("Enter");
  await expect(p.locator("aside h3").first()).toContainText("Provider");
  await p.locator(".node.queue").press("Space");
  await expect(p.locator("aside h3").first()).toContainText("Queue");
  await p.keyboard.press("End");
  await p.locator(".node.ledger").click();
  await p.locator("aside .row").first().click();
  await expect(p.locator(".node.worker.chosen")).toHaveCount(1);
  await expect(p.locator(".bar.selected")).toHaveCount(1);
});
test("save a synthetic run, fork active work and reproduce both paths", async ({
  page: p,
}) => {
  const btn = (n: string) => button(p, n);
  await btn("Design").click();
  const count = p.getByLabel("Payments", { exact: true });
  await count.fill("49");
  await btn("Run experiment").click();
  await expect(p.locator(".designGrid input:invalid")).toHaveCount(1);
  await btn("Reset defaults").click();
  await p.getByLabel("Experiment name").fill("Morning");
  await btn("Save configuration").click();
  await btn("Reset defaults").click();
  await btn("Open").click();
  await expect(p.getByLabel("Experiment name")).toHaveValue("Morning");
  await btn("Run experiment").click();
  await expect(p.locator(".studio .toolbar")).toContainText(
    "No independent validation",
  );
  const input = await p.locator(".studio .toolbar code").innerText();
  await p.getByLabel("Select event", { exact: true }).selectOption("3");
  await p.getByRole("button", { name: /Checkpoint ·/ }).click();
  await expect(p.locator(".forkbox")).toContainText(
    "17.0 ms · 4 active · 3 waiting",
  );
  await p.getByLabel("Branch name").fill("Stop retrying");
  await p.getByLabel("Retry budget").fill("0");
  await btn("Run continuation").click();
  await expect(p.locator(".outcomes")).toContainText("12 unresolved");
  await expect(p.locator(".outcomes")).toContainText("Incomplete recovery");
  await p.locator(".behavior").click();
  const cursors = await p.getByTestId("cursor").allInnerTexts();
  expect(cursors[0].split(" ·")[0]).toBe(cursors[1].split(" ·")[0]);
  const change = await p.locator(".behavior").innerText();
  await btn("Stop retrying").click();
  await expect(p.locator(".runhint")).toContainText("Incomplete");
  await btn("Original").click();
  await expect(p.locator(".runhint")).toContainText("18/18 reconciled");
  // Hold back the initial study until the user has already opened Design.
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await p.route("**/api/run/*", async (route) => {
    await pending;
    await route.continue();
  });
  await p.reload();
  await btn("Design").click();
  await expect(btn("Reproduce")).toBeVisible();
  release();
  await expect(btn("Import experiment")).toBeEnabled();
  await btn("Reproduce").click();
  await expect(p.locator(".studio .toolbar code")).toHaveText(input);
  await p.getByLabel("Return to checkpoint").selectOption("0");
  await expect(p.getByLabel("Execution time")).toHaveValue("17");
  await p.getByLabel("Reopen branch").selectOption("0");
  await expect(p.locator(".behavior")).toHaveText(change, {
    useInnerText: true,
  });
  await p.setViewportSize({ width: 390, height: 844 });
  expect(
    await p.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});
test("show no divergence when the original retry policy is retained", async ({
  page: p,
}) => {
  await button(p, "Design").click();
  await button(p, "Run experiment").click();
  await p.getByLabel("Select event", { exact: true }).selectOption("3");
  await p.getByRole("button", { name: /Checkpoint ·/ }).click();
  await p.getByLabel("Retry policy").selectOption("fixed");
  await p.getByLabel("Retry budget").fill("3");
  await p.getByLabel("Base delay").fill("6");
  await button(p, "Run continuation").click();
  await expect(p.locator(".behavior")).toBeDisabled();
  await expect(p.locator(".difference")).toBeDisabled();
  await button(p, "Stack lanes").click();
  await expect(p.locator(".stacked .timeline")).toHaveCount(2);
});
test("failure lanes follow the cursor through the conflict and retry deadline", async ({
  page: p,
}) => {
  await button(p, "Failures").click();
  await expect(p.locator(".seqLane")).toHaveCount(4);
  await expect(p.locator(".sequence").first()).toContainText(
    "Exclusivity failed",
  );
  await p.keyboard.press("Home");
  await expect(p.locator(".sequence").first()).toContainText(
    "Exclusive so far",
  );
  await p.keyboard.press("End");
  await expect(p.locator(".ledgerNow").last()).toContainText("refund");
  await button(p, "Retry exhaustion").click();
  await expect(p.locator(".sequence").first()).toContainText(
    "Retries used 2 / 2",
  );
  await expect(p.locator(".ledgerNow").first()).toContainText(
    "Missing disposition",
  );
  await p.keyboard.press("End");
  await expect(p.locator(".ledgerNow").last()).toContainText("confirm");
  await button(p, "Validation").click();
  await expect(p.locator(".credibility")).toContainText("virtual");
  await expect(p.locator(".credibility")).toContainText("wall clock");
});
