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
  const input = p.getByLabel("Experiment file");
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
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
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
  await expect(p.locator(".forkbox")).toContainText("1 refund obligation");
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

test("retain the execution cursor, inspection and comparison across workspaces", async ({
  page: p,
}) => {
  const btn = (name: string) => button(p, name);
  const event = p.getByLabel("Select event", { exact: true });
  await event.selectOption("8");
  await btn("Focus").click();
  await btn("Events").click();
  await btn("Wide inspector").click();
  const time = await p.getByLabel("Execution time").inputValue();
  await btn("Compare").click();
  await p.getByLabel("Inspect B event").selectOption("5");
  const comparison = await p.getByTestId("cursor").first().textContent();
  await btn("Execution").click();
  await expect(event).toHaveValue("8");
  await expect(p.getByLabel("Execution time")).toHaveValue(time);
  await expect(btn("Events")).toHaveAttribute("aria-pressed", "true");
  await expect(btn("Wide inspector")).toHaveAttribute("aria-pressed", "true");
  await expect(btn("Pan left")).toBeEnabled();
  await btn("Compare").click();
  await expect(p.getByTestId("cursor").first()).toHaveText(comparison!);
  await btn("Failures").click();
  await btn("Retry exhaustion").click();
  await p.keyboard.press("Home");
  await btn("Execution").click();
  await btn("Failures").click();
  await expect(btn("Retry exhaustion")).toHaveAttribute("aria-pressed", "true");
  await expect(p.getByLabel("Execution time")).toHaveValue("0");
});
test("shared controls respect focus, shortcut settings and keyboard-only navigation", async ({
  page: p,
}) => {
  await p.keyboard.press("Tab");
  await expect(
    p.getByRole("link", { name: "Skip to workspace" }),
  ).toBeFocused();
  await p.keyboard.press("Enter");
  await expect(p.locator("#workspace")).toBeFocused();
  await p.keyboard.press("?");
  const dialog = p.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog).toBeVisible();
  await p.keyboard.press("Tab");
  await expect(dialog.getByRole("checkbox")).toBeFocused();
  await p.keyboard.press("Space");
  await p.keyboard.press("Escape");
  await p.keyboard.press("5");
  await expect(button(p, "Execution")).toHaveAttribute("aria-current", "page");
  await p.keyboard.press("Tab");
  await expect(p.getByLabel("Allocation")).toBeFocused();
  await p.getByRole("button", { name: "New experiment" }).focus();
  await p.keyboard.press("Enter");
  const name = p.getByLabel("Experiment name");
  await expect(name).toBeFocused();
  await p.keyboard.type("Keys 12345");
  await expect(name).toHaveValue("Keys 12345");
  const count = p.getByLabel("Payments", { exact: true });
  await count.fill("49");
  await expect(count).toHaveAttribute("aria-invalid", "true");
  await expect(count).toHaveAccessibleDescription(/whole number/);
  await count.press("Enter");
  await expect(count).toBeFocused();
  await count.fill("18");
  await button(p, "Run experiment").press("Enter");
  await expect(button(p, "Execution")).toHaveAttribute("aria-current", "page");
  await expect(p.locator(".studio .workspace")).toBeVisible();
  await p.getByLabel("Select event", { exact: true }).selectOption("3");
  await p.getByRole("button", { name: /Checkpoint ·/ }).press("Enter");
  await expect(p.getByLabel("Branch name")).toBeFocused();
  await button(p, "Run continuation").press("Enter");
  await expect(button(p, "Compare")).toHaveAttribute("aria-current", "page");
  await expect(p.locator(".studio .outcomes")).toBeVisible();
  await button(p, "Execution").press("Enter");
  await expect(p.getByLabel("Execution time")).toHaveValue("17");
  await p.getByLabel("Experiment", { exact: true }).selectOption({ index: 0 });
  await expect(p.getByLabel("Execution source")).toBeVisible();
});
test("reflow across the supported widths without covering the transport", async ({
  page: p,
}) => {
  test.setTimeout(90000);
  async function fits() {
    const size = await p.evaluate(() => [
      document.documentElement.scrollWidth,
      innerWidth,
    ]);
    expect(size[0]).toBeLessThanOrEqual(size[1]);
  }
  for (const width of [320, 390, 768, 1024, 1440, 1920]) {
    await p.setViewportSize({ width, height: 900 });
    for (const title of [
      "Execution",
      "Compare",
      "Failures",
      "Validation",
      "Design",
    ]) {
      await button(p, title).click();
      if (title === "Failures") await expect(p.locator(".cases")).toBeVisible();
      await fits();
      if (title === "Execution") {
        const tools = await p.locator(".playtools").boundingBox();
        const bar = await p.locator(".transport").boundingBox();
        expect(bar!.y + bar!.height).toBeLessThanOrEqual(tools!.y);
        if (width < 720) {
          await p.getByRole("button", { name: /Run settings/ }).click();
          await fits();
          await expect(p.getByLabel("Allocation")).toBeVisible();
          await p.getByRole("button", { name: /Run settings/ }).click();
        }
      }
    }
  }
  await button(p, "Run experiment").click();
  await p.getByLabel("Select event", { exact: true }).selectOption("3");
  await p.getByRole("button", { name: /Checkpoint ·/ }).click();
  await expect(p.locator(".forkbox")).toBeVisible();
  for (const width of [320, 390, 768, 1024, 1440, 1920]) {
    await p.setViewportSize({ width, height: 900 });
    await fits();
  }
  await button(p, "Run continuation").click();
  await expect(p.locator(".pair")).toBeVisible();
  for (const width of [320, 390, 768, 1024, 1440, 1920]) {
    await p.setViewportSize({ width, height: 900 });
    await fits();
  }
});
test("check accessible synthetic execution, checkpoints and continuations in both themes", async ({
  page: p,
}) => {
  test.setTimeout(90000);
  const check = async () => {
    for (const theme of ["dark", "light"]) {
      const result = await new AxeBuilder({ page: p })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect
        .soft(
          result.violations.map((v) => [
            v.id,
            v.nodes[0].target,
            v.nodes[0].failureSummary,
          ]),
          theme,
        )
        .toEqual([]);
      await button(p, "Change theme").click();
    }
  };
  await button(p, "New experiment").click();
  await p.locator(".advanced summary").click();
  await check();
  await button(p, "Run experiment").click();
  await p.getByLabel("Select event", { exact: true }).selectOption("3");
  await check();
  await p.getByRole("button", { name: /Checkpoint ·/ }).click();
  await expect(p.locator(".forkbox")).toBeVisible();
  await check();
  await button(p, "Run continuation").click();
  await expect(p.locator(".outcomes")).toBeVisible();
  await check();
});

async function frozen(p: Page) {
  await button(p, "Design").click();
  await button(p, "Run experiment").click();
  await p.getByLabel("Select event", { exact: true }).selectOption("3");
  await p.getByRole("button", { name: /Checkpoint ·/ }).click();
  await expect(p.locator(".forkbox")).toContainText("17.0 ms");
}
test("replay nested capacity changes and switch synchronized timelines", async ({
  page: p,
}) => {
  await frozen(p);
  await p.getByLabel("Worker target").fill("6");
  await p.getByLabel("Branch name").fill("Add capacity");
  await button(p, "Run continuation").click();
  await button(p, "Add capacity").click();
  await expect(p.locator(".strip")).toContainText("6 effective");
  expect(
    await p.locator(".node.worker").evaluateAll((nodes) =>
      nodes.every((n) => {
        const [a, b] = Array.from(n.querySelectorAll("text"), (t) =>
          t.getBoundingClientRect(),
        );
        return b.left > a.right;
      }),
    ),
  ).toBe(true);
  await expect(button(p, "Checkpoint")).toBeDisabled();
  await p.getByLabel("Select event", { exact: true }).selectOption("4");
  await p.getByRole("button", { name: /Checkpoint ·/ }).click();
  await expect(p.getByLabel("Worker target")).toHaveValue("6");
  await p.getByLabel("Worker target").fill("2");
  await p.getByLabel("Branch name").fill("Drain");
  await button(p, "Run continuation").click();
  await expect(p.locator(".pair .duo").first()).toContainText(
    "A · Add capacity",
  );
  await p.setViewportSize({ width: 390, height: 844 });
  await p.getByLabel("Visible timelines").selectOption("0");
  await expect(p.locator(".plots .timeline")).toHaveCount(1);
  await p.getByLabel("Inspect A event").selectOption("7");
  const first = (await p.getByTestId("cursor").innerText()).split(" ·")[0];
  await p.getByLabel("Visible timelines").selectOption("1");
  await expect(p.getByTestId("cursor")).toContainText(first);
  await button(p, "Compare to original").click();
  await expect(p.locator(".pair .duo").first()).toContainText("A · Original");
  await button(p, "Drain").click();
  await expect(p.locator(".strip")).toContainText("draining");
  await button(p, "Lineage · 2").focus();
  await p.keyboard.press("Enter");
  await expect(p.locator(".lineage ul ul")).toContainText("from Add capacity");
  await p.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  expect(
    await p.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await p.evaluate(() => {
    document.documentElement.style.fontSize = "";
  });
  await p.locator(".lineage summary").first().press("Enter");
  await expect(button(p, "Inspect Drain")).toBeHidden();
  await p.reload();
  await button(p, "Design").click();
  await button(p, "Reproduce").click();
  await p.getByLabel("Reopen branch").selectOption("0");
  await expect(p.locator(".pair .duo").first()).toContainText(
    "A · Add capacity",
  );
  await p.getByLabel("Return to checkpoint").selectOption("0");
  await expect(p.getByLabel("Worker target")).toHaveValue("6");
});
test("cancel a grid without starting another candidate", async ({
  page: p,
}) => {
  await frozen(p);
  await button(p, "Explore strategies").click();
  let started = 0;
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  await p.route("**/api/simulate", async (route) => {
    started++;
    if (started === 2) await hold;
    await route.continue();
  });
  await button(p, "Start search").click();
  await expect.poll(() => started).toBe(2);
  await button(p, "Cancel search").click();
  release();
  await expect(p.locator(".progressLine")).toContainText("Cancelled · 1 of 18");
  await expect(button(p, "Start search")).toBeEnabled();
  await expect(p.locator(".strategyBoard")).toContainText("Worker stopped");
  await expect(p.locator(".strategyBoard")).toContainText("Partial frontier");
  expect(started).toBe(2);
  await button(p, "Start search").click();
  await expect(p.locator(".progressLine")).toContainText(
    "Complete · 18 of 18",
    { timeout: 15000 },
  );
});
test("explore eligible and rejected alternatives across workspaces and themes", async ({
  page: p,
}) => {
  test.setTimeout(90000);
  await p.emulateMedia({ reducedMotion: "reduce" });
  await button(p, "Design").click();
  await p.locator("aside .gridSettings summary").click();
  await p.getByLabel("Delays (ms)").fill("10,20");
  await expect(p.locator(".optionGrid")).toContainText("36 candidates");
  await button(p, "Run experiment").click();
  await p.getByLabel("Select event", { exact: true }).selectOption("3");
  await p.getByRole("button", { name: /Checkpoint ·/ }).click();
  await button(p, "Explore strategies").click();
  await expect(button(p, "Start search")).toBeDisabled();
  await p.getByLabel("Delays (ms)").fill("20");
  await button(p, "Start search").press("Enter");
  await expect(p.locator(".progressLine")).toContainText(
    "Complete · 18 of 18",
    { timeout: 30000 },
  );
  await expect(p.locator(".scoreTable tbody tr")).toHaveCount(18);
  await p.getByLabel("Filter candidates").selectOption("Frontier");
  await expect(p.locator(".scoreTable tbody tr")).toHaveCount(6);
  await button(p, "Validation").click();
  await button(p, "Compare").click();
  await expect(p.getByLabel("Filter candidates")).toHaveValue("Frontier");
  for (const width of [1920, 1440, 1024, 768, 390, 320]) {
    await p.setViewportSize({ width, height: 900 });
    expect(
      await p.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
  for (let i = 0; i < 2; i++) {
    const result = await new AxeBuilder({ page: p })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect
      .soft(
        result.violations.map((v) => [
          v.id,
          v.nodes[0].target,
          v.nodes[0].failureSummary,
        ]),
      )
      .toEqual([]);
    await button(p, "Change theme").click();
  }
  await p.getByLabel("Filter candidates").selectOption("Rejected");
  await expect(p.locator(".detailScore")).toContainText("unresolved");
  await button(p, "Open candidate").click();
  await expect(p.locator(".runhint")).toContainText("Incomplete");
  await expect(p.locator(".toolbar")).toContainText("Simulation only");
  await button(p, "Explore strategies").click();
  await expect(p.locator(".progressLine")).toContainText("18 of 18");
});

test("reproduce a pre-versioned continuation before upgrading its recipe", async ({
  page: p,
}) => {
  await frozen(p);
  await p.evaluate(async () => {
    const key = "counterturn:scenarios:1";
    const [v] = JSON.parse(localStorage.getItem(key)!);
    const point = v.points[0];
    delete point.parent;
    const change = { policy: "backoff", delay: 20, budget: 4 };
    const response = await fetch("/api/simulate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        config: v.config,
        at: point.at,
        checkpoint: point.id,
        change,
      }),
    });
    const alt = await response.json();
    v.branches = [{ id: alt.id, point, change, name: "Saved alternative" }];
    localStorage.setItem(key, JSON.stringify([v]));
  });
  await p.reload();
  await button(p, "Design").click();
  await button(p, "Reproduce").click();
  await p.getByLabel("Reopen branch").selectOption("0");
  await expect(p.locator(".impact")).toContainText("3 changed slot winners");
  await button(p, "Saved alternative").click();
  await expect(p.locator(".runhint")).toContainText("18/18 reconciled");
});

test("separate expired reservations from financial safety and archived evidence", async ({
  page: p,
}) => {
  await frozen(p);
  await button(p, "Explore strategies").click();
  await p.getByText("Reservation requirements · optional").click();
  await p.getByLabel("Minimum confirmations").fill("10");
  await p.getByLabel("Retry budgets", { exact: true }).fill("4");
  await p.getByLabel("Worker counts").fill("4");
  await button(p, "Start search").click();
  await expect(p.locator(".progressLine")).toContainText(
    "3 of 3 executed · 0 feasible",
  );
  await expect(p.locator(".detailScore")).toContainText(
    "Confirmation minimum missed",
  );
  await expect(p.locator(".detailScore")).toContainText("18 reconciled");
  await button(p, "Validation").click();
  await expect(
    p.getByRole("note").filter({ hasText: "Archived booking study" }),
  ).toContainText("simulation only");
});

async function inspectInventoryLayout(p: Page) {
  for (let i = 0; i < 2; i++) {
    for (const width of [1920, 1440, 1024, 768, 390, 320]) {
      await p.setViewportSize({ width, height: 900 });
      const measured = await p.evaluate(
        () => document.documentElement.scrollWidth,
      );
      expect
        .soft(measured, "page width at " + width)
        .toBeLessThanOrEqual(width);
    }
    await p.setViewportSize({ width: i ? 390 : 1440, height: 900 });
    const scan = await new AxeBuilder({ page: p })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect
      .soft(
        scan.violations.map((v) => [
          v.id,
          v.nodes[0].target,
          v.nodes[0].failureSummary,
        ]),
      )
      .toEqual([]);
    await button(p, "Change theme").click();
  }
  await p.setViewportSize({ width: 1440, height: 900 });
}
test("reserve and release multi-item orders, compare policies and replay a nested fork", async ({
  page: p,
}) => {
  test.setTimeout(120000);
  await button(p, "Design").click();
  await p.getByLabel("Experiment domain").selectOption("inventory");
  await expect(p.getByLabel("Retry policy")).toHaveCount(0);
  await inspectInventoryLayout(p);
  await button(p, "Run experiment").press("Enter");
  await expect(p.locator(".runhint")).toContainText("14 expired");
  await p.setViewportSize({ width: 390, height: 844 });
  await expect(p.locator(".stockTimeline .bar span").first()).toBeHidden();
  const picker = p.locator(".stockPlot .playtools label");
  expect(
    await picker.evaluate((label) => {
      const box = label.querySelector("select")!.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(label.firstChild!);
      return (
        text.getClientRects().length === 1 &&
        box.top >= text.getBoundingClientRect().bottom
      );
    }),
  ).toBe(true);
  const events = p.getByLabel("Select event", { exact: true });
  await events.selectOption("3");
  await expect(p.locator(".stockDetail")).toContainText("Order 2 · cancelled");
  await events.selectOption("4");
  await p.getByRole("button", { name: /Checkpoint ·/ }).press("Enter");
  await expect(p.getByLabel("New lifetime")).toHaveValue("40");
  await expect(p.getByLabel("Future allocation", { exact: true })).toHaveValue(
    "complete",
  );
  await inspectInventoryLayout(p);
  await button(p, "Explore strategies").click();
  await p.getByLabel("Lifetimes (ms)").fill("6,6");
  await expect(button(p, "Start search")).toBeDisabled();
  await p.getByLabel("Lifetimes (ms)").fill("6,40");
  await button(p, "Start search").click();
  await expect(p.locator(".progressLine")).toContainText(
    "Complete · 12 of 12",
    { timeout: 30000 },
  );
  await expect(button(p, "Start search")).toBeHidden();
  await p.getByLabel("Horizontal axis").selectOption("4");
  await p.getByLabel("Filter candidates").selectOption("Frontier");
  await expect(p.locator(".scoreTable tbody tr")).toHaveCount(8);
  await p.locator(".scatter button").first().press("Enter");
  expect(
    await p
      .locator(".scatter small")
      .evaluateAll((ticks) =>
        ticks.every(
          (t) =>
            t.getClientRects().length === 1 &&
            t.getBoundingClientRect().height < 25,
        ),
      ),
  ).toBe(true);
  await button(p, "4 workers · partial · 40 ms").press("Enter");
  await expect(p.locator(".detailScore")).toContainText("26/33 units");
  await inspectInventoryLayout(p);
  await button(p, "Open candidate").click();
  await expect(p.locator(".runhint")).toContainText("11 full");
  await events.selectOption("6");
  await p.getByRole("button", { name: /Checkpoint ·/ }).click();
  await p.getByLabel("Worker target").fill("1");
  await p.getByLabel("Branch name").fill("Retire");
  await button(p, "Run continuation").click();
  await expect(p.locator(".pair .duo").first()).toContainText("A · Candidate");
  await expect(p.locator(".pair .strip").last()).toContainText("Draining");
  await button(p, "Next event").click();
  const [a, b] = await p.getByTestId("cursor").allTextContents();
  expect(a.split(" · ")[0]).toEqual(b.split(" · ")[0]);
  await button(p, "Lineage · 2").press("Enter");
  await expect(p.locator(".lineage ul ul")).toContainText("Retire");
  await inspectInventoryLayout(p);
  await p.reload();
  await button(p, "Design").click();
  await button(p, "Reproduce").click();
  await p.getByLabel("Reopen branch").selectOption("0");
  await button(p, "Compare to original").click();
  await expect(p.locator(".outcomes")).toContainText("14 expired");
});

test("inspect unfinished attempts and navigate a grouped retry history", async ({
  page: p,
}) => {
  const btn = (name: string) => button(p, name);
  await btn("Design").click();
  await btn("Retry pressure").click();
  await p.getByLabel("Stop at (ms)").fill("1");
  await btn("Preview window").press("Enter");
  await expect(p.locator(".examples [role=status]")).toContainText(
    "Horizon reached",
  );
  await expect(p.locator(".examples [role=status]")).toContainText("8 active");
  await p.getByLabel("Stop at (ms)").fill("4000");
  await expect(p.locator(".examples [role=status]")).not.toContainText(
    "Horizon reached",
  );
  await btn("Preview window").click();
  await expect(p.locator(".examples [role=status]")).toContainText(
    "Drained with unresolved payments",
  );
  await btn("Run experiment").click();
  await expect(p.locator(".clusterHint")).toBeVisible();
  expect(await p.locator(".bar").count()).toBeLessThan(200);
  const select = p.getByLabel("Select event", { exact: true });
  await select.selectOption("255");
  await expect(select).toHaveValue("255");
  await expect(p.locator(".bar.cluster.selected")).toHaveCount(1);
  const group = p.getByLabel("Event in selected group");
  await expect(group).toHaveValue("255");
  await group.selectOption({ index: 0 });
  await expect(select).toHaveValue(await group.inputValue());
  await select.selectOption("255");
  for (let j = 0; j < 2; j++) {
    const scan = await new AxeBuilder({ page: p })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(scan.violations).toEqual([]);
    await btn("Change theme").click();
  }
  await btn("Zoom in").press("Enter");
  await expect(p.locator(".bar")).toHaveCount(576);
  await btn("Events").click();
  await p.keyboard.press("End");
  await expect(p.locator(".row[aria-pressed=true]")).toContainText("#575");
});

test("read offline studies by case and retain the previous study on invalid input", async ({
  page: p,
}) => {
  const sample = {
    id: "case-a",
    split: "Evaluation",
    session: "Cold",
    model: "Offline clock",
    conditions: "Repeated outage",
    required: true,
    comparable: true,
    safe: true,
    complete: true,
    verdict: "Different allocation",
    differences: "Slot 1",
    timing: [30, 40],
    primary: [3, 4],
    secondary: [6000, 4000],
    outstanding: [0, 0],
    detail: "Timing miss",
  };
  const file = {
    format: "counterturn.studies/1",
    studies: [
      {
        id: "timed",
        title: "Timed comparison",
        domain: "booking",
        source: "a".repeat(40),
        scope: "Illustrative synthetic test",
        reason: "Recovery differs",
        rows: [sample, { ...sample, id: "case-b", timing: [55, 45] }],
      },
    ],
  };
  await p.route("**/api/studies", (route) => route.fulfill({ json: file }));
  await p.keyboard.press("4");
  await p.getByLabel("Validation study").selectOption("timed");
  await expect(p.locator(".evidenceBody table")).toContainText("-10");
  await button(p, "Next case").press("Enter");
  await expect(p.getByLabel("Individual case")).toHaveValue("case-b");
  await expect(p.locator(".evidenceBody table")).toContainText("+10");
  const input = p.getByLabel("Study file");
  for (const data of [
    Buffer.from("{}"),
    Buffer.alloc(4194305),
    Buffer.from(JSON.stringify(file).replace("[30,40]", "[30,-40]")),
  ]) {
    await input.setInputFiles({
      name: "sample.json",
      mimeType: "application/json",
      buffer: data,
    });
    await expect(p.getByRole("alert")).toContainText(
      "Previous evidence retained",
    );
    await expect(p.getByLabel("Individual case")).toHaveValue("case-b");
  }
  await input.setInputFiles({
    name: "valid.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(file)),
  });
  await expect(p.locator(".studySelector")).toContainText(
    "provenance unverified",
  );
  for (const width of [1440, 390]) {
    await p.setViewportSize({ width, height: 900 });
    const scan = await new AxeBuilder({ page: p })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(
      scan.violations.map((v) => [
        v.id,
        v.nodes[0].target,
        v.nodes[0].failureSummary,
      ]),
    ).toEqual([]);
    await button(p, "Change theme").click();
  }
  await p.setViewportSize({ width: 320, height: 850 });
  expect(
    await p.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
  await p.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await expect(p.locator(".evidenceBody caption")).toHaveCSS(
    "white-space",
    "normal",
  );
  expect(
    await p.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
  await p.evaluate(() => {
    document.documentElement.style.fontSize = "";
  });
  await p.getByLabel("Validation study").selectOption("");
  await expect(p.getByLabel("Sensitivity")).toBeVisible();
});
