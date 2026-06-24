import type { Locator, Page } from "playwright";

import { BrowserTools } from "./browserTools.js";
import { Logger } from "./logger.js";
import { ScreenshotRecorder } from "./screenshots.js";
import type {
  AutomationTask,
  FieldCandidate,
  FieldOutcome,
  FormFieldInstruction,
  SplitPart
} from "./types.js";

interface LocatedField {
  locator: Locator;
  strategy: string;
}

/**
 * CSS selector for every fillable text field on a page. It is used both on the
 * Node side (to re-locate an element with `.nth(index)`) and, as an identical
 * string literal, inside `scoreFieldsInPage` below — keep the two in sync.
 */
const FORM_FIELD_SELECTOR = "input:not([type='hidden']), textarea";

/**
 * FormAgent is the "brain". It composes the low-level BrowserTools to:
 *   1. open the page and document it with screenshots,
 *   2. intelligently locate each requested field,
 *   3. fill the fields that exist and clearly report the ones that don't,
 *   4. verify that what it typed actually landed in the field.
 *
 * It never throws when a field is simply missing — that is treated as an
 * expected edge case and reported — so the agent works on ANY URL, not just the
 * shadcn example.
 */
export class FormAgent {
  constructor(
    private readonly tools: BrowserTools,
    private readonly logger: Logger,
    private readonly screenshots: ScreenshotRecorder
  ) {}

  async run(task: AutomationTask): Promise<FieldOutcome[]> {
    await this.tools.open_browser();
    await this.tools.navigate_to_url(task.url);
    await this.screenshots.capture("page-opened"); // stage 1: opening the page

    // Demonstrate the scroll tool and document the page after scrolling, then
    // scroll back to the top so detection starts from a known position.
    await this.tools.scroll(600);
    await this.tools.getPage().waitForTimeout(300);
    await this.screenshots.capture("scrolled-down"); // stage 2: scrolling down
    await this.tools.scroll(-600);

    const outcomes: FieldOutcome[] = [];
    for (const field of task.fields) {
      outcomes.push(await this.handleField(field));
    }

    await this.screenshots.capture("form-filled", true); // final stage: filled it (full page)
    this.report(task, outcomes);
    return outcomes;
  }

  /** Locate, fill, and verify a single field — or report it as missing. */
  private async handleField(field: FormFieldInstruction): Promise<FieldOutcome> {
    // Edge case: a page may split this field into parts (e.g. a single "Name"
    // presented as separate "First Name" + "Last Name" inputs). If the page
    // shows those parts, fill them with the split value instead.
    if (field.splitInto && field.splitInto.length > 0) {
      const split = await this.trySplitFill(field);
      if (split) {
        return split;
      }
    }

    this.logger.info("Searching for field", { label: field.label });
    const located = await this.findField(field);

    // Edge case: the field is not on this page. Report it and move on.
    if (!located) {
      this.logger.warn(`"${field.label}" field not available on this page; skipping.`);
      return { label: field.label, status: "not-found" };
    }

    await this.fillLocated(located, field.value);
    await this.screenshots.capture(`filling-${field.label}`); // stage 3: filling it

    const verified = await this.verify(located.locator, field.value);
    this.logger.info("Filled field", {
      label: field.label,
      strategy: located.strategy,
      verified
    });
    return {
      label: field.label,
      status: verified ? "filled" : "verify-failed",
      strategy: located.strategy
    };
  }

  /**
   * Edge case: some forms replace a single field with separate parts (e.g.
   * "Name" -> "First Name" + "Last Name"). If EVERY part exists on the page,
   * split the value across them and fill each. Returns null if the parts are
   * not all present, so the caller falls back to the single-field behaviour.
   */
  private async trySplitFill(field: FormFieldInstruction): Promise<FieldOutcome | null> {
    const parts = field.splitInto ?? [];
    const located: Array<{ part: SplitPart; field: LocatedField }> = [];

    // Only treat this as a split form if we can find ALL of the parts.
    for (const part of parts) {
      const partField: FormFieldInstruction = {
        label: part.label,
        aliases: part.aliases,
        value: "",
        type: field.type
      };
      const loc = await this.findField(partField);
      if (!loc) {
        return null;
      }
      located.push({ part, field: loc });
    }

    this.logger.decision(`Page splits "${field.label}" into separate inputs`, {
      parts: parts.map((p) => p.label)
    });

    let allVerified = true;
    for (const entry of located) {
      const value = deriveSplitValue(field.value, entry.part.part);
      await this.fillLocated(entry.field, value);
      await this.screenshots.capture(`filling-${entry.part.label}`);
      const verified = await this.verify(entry.field.locator, value);
      allVerified = allVerified && verified;
      this.logger.info("Filled split field", {
        label: entry.part.label,
        value,
        strategy: entry.field.strategy,
        verified
      });
    }

    const partLabels = parts.map((p) => p.label).join(" + ");
    return {
      label: `${field.label} (split into ${partLabels})`,
      status: allVerified ? "filled" : "verify-failed",
      strategy: "split-name"
    };
  }

  /** Focus a located field via click_on_screen, clear it, then type with send_keys. */
  private async fillLocated(located: LocatedField, value: string): Promise<void> {
    await located.locator.scrollIntoViewIfNeeded();

    // Use the required click_on_screen(x, y) tool to focus the field, falling
    // back to a locator click if the bounding box cannot be measured.
    const box = await located.locator.boundingBox();
    if (box) {
      await this.tools.click_on_screen(box.x + box.width / 2, box.y + box.height / 2);
    } else {
      await located.locator.click();
    }

    await located.locator.fill(""); // clear any existing text
    await this.tools.send_keys(value); // type using the required tool
  }

  /** Read the value back to confirm the field really holds what we typed. */
  private async verify(locator: Locator, expected: string): Promise<boolean> {
    try {
      return (await locator.inputValue()) === expected;
    } catch {
      return false;
    }
  }

  /**
   * Find a field using layered strategies, from most reliable (accessible
   * label / role / placeholder) down to a DOM-scoring fallback, scrolling and
   * retrying if nothing is found at first. Returns null when the field does not
   * exist on the page.
   */
  private async findField(field: FormFieldInstruction): Promise<LocatedField | null> {
    const page = this.tools.getPage();
    const names = [field.label, ...(field.aliases ?? [])];

    const direct = await this.findByAccessibleName(page, names, field);
    if (direct) {
      return direct;
    }

    const scored = await this.findByDomScore(page, names, field);
    if (scored) {
      return scored;
    }

    // Fields may be below the fold — scroll a few times and retry.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await this.tools.scroll(550);
      await page.waitForTimeout(250);
      const retry =
        (await this.findByAccessibleName(page, names, field)) ??
        (await this.findByDomScore(page, names, field));
      if (retry) {
        return retry;
      }
    }

    // Fallback for free-text fields: a textarea IS a description-style input, so
    // if we wanted one and the page has exactly one, treat it as the match. This
    // is what lets an "Enter your query" box count as the Description.
    if (field.type === "textarea") {
      const soleTextarea = await this.findSoleTextarea(page);
      if (soleTextarea) {
        this.logger.decision("Using the page's only textarea for this field", {
          label: field.label
        });
        return { locator: soleTextarea, strategy: "sole-textarea" };
      }
    }

    return null;
  }

  /** Strategies 1-3: semantic lookups that work well on accessible pages. */
  private async findByAccessibleName(
    page: Page,
    names: string[],
    field: FormFieldInstruction
  ): Promise<LocatedField | null> {
    for (const name of names) {
      const byLabel = page.getByLabel(name, { exact: false }).first();
      if (await this.isUsable(byLabel, field)) {
        this.logger.decision("Found field by accessible label", { name });
        return { locator: byLabel, strategy: "accessible-label" };
      }

      const byRole = page.getByRole("textbox", { name, exact: false }).first();
      if (await this.isUsable(byRole, field)) {
        this.logger.decision("Found field by textbox role", { name });
        return { locator: byRole, strategy: "textbox-role" };
      }

      const byPlaceholder = page.getByPlaceholder(name, { exact: false }).first();
      if (await this.isUsable(byPlaceholder, field)) {
        this.logger.decision("Found field by placeholder", { name });
        return { locator: byPlaceholder, strategy: "placeholder" };
      }
    }
    return null;
  }

  /** Strategy 4: score every visible input/textarea and pick the best match. */
  private async findByDomScore(
    page: Page,
    names: string[],
    field: FormFieldInstruction
  ): Promise<LocatedField | null> {
    const candidate = await page.evaluate(scoreFieldsInPage, {
      names,
      requestedType: field.type ?? null
    });
    if (!candidate) {
      return null;
    }

    this.logger.decision("Selected best DOM candidate", candidate);
    // Re-locate the chosen element by its index within the same field set.
    return {
      locator: page.locator(FORM_FIELD_SELECTOR).nth(candidate.index),
      strategy: "dom-score"
    };
  }

  /** A locator is usable if it resolves to a single, visible input/textarea. */
  private async isUsable(locator: Locator, field: FormFieldInstruction): Promise<boolean> {
    try {
      if ((await locator.count()) === 0 || !(await locator.isVisible())) {
        return false;
      }
      const tag = await locator.evaluate((el) => el.tagName.toLowerCase());
      // A textarea-type field (e.g. Description) must match an actual <textarea>,
      // never a single-line input such as a search box.
      if (field.type === "textarea") {
        return tag === "textarea";
      }
      return tag === "input" || tag === "textarea";
    } catch {
      return false;
    }
  }

  /** If the page has exactly one visible textarea, return it (else null). */
  private async findSoleTextarea(page: Page): Promise<Locator | null> {
    const textareas = page.locator("textarea:visible");
    return (await textareas.count()) === 1 ? textareas.first() : null;
  }

  /** Print the human-friendly summary that handles every presence combination. */
  private report(task: AutomationTask, outcomes: FieldOutcome[]): void {
    const filled = outcomes.filter((o) => o.status === "filled").map((o) => o.label);
    const missing = outcomes.filter((o) => o.status === "not-found").map((o) => o.label);
    const failed = outcomes.filter((o) => o.status === "verify-failed").map((o) => o.label);

    // Edge case: nothing relevant was on the page at all.
    if (filled.length === 0 && failed.length === 0) {
      this.logger.warn(`No Name or Description field was found at ${task.url}. Nothing to fill.`);
      return;
    }

    if (filled.length > 0) {
      this.logger.info(`Filled: ${filled.join(", ")}.`);
    }
    for (const label of missing) {
      this.logger.warn(`"${label}" was not available on this page.`);
    }
    for (const label of failed) {
      this.logger.warn(`"${label}" was filled but the value did not verify.`);
    }
  }
}

/** Split a full value for a sub-field: "first" -> first word, "last" -> the rest. */
function deriveSplitValue(fullValue: string, part: "first" | "last"): string {
  const tokens = fullValue.trim().split(/\s+/).filter(Boolean);
  if (part === "first") {
    return tokens[0] ?? fullValue;
  }
  return tokens.length > 1 ? tokens.slice(1).join(" ") : "";
}

/**
 * Runs inside the browser (via page.evaluate). Scores every visible text input
 * / textarea by how well its label, aria-label, placeholder, name, id, and
 * nearby text match the names we are looking for, and returns the
 * highest-scoring element's position in the field set.
 *
 * IMPORTANT: this function is serialised and executed in the browser, so it
 *   (a) must be fully self-contained (no references to Node-side variables), and
 *   (b) must contain NO *named* inner functions — some TS runners (esbuild/tsx)
 *       wrap named functions with a "__name" helper that is undefined in the
 *       browser, which would crash page.evaluate. Everything below therefore
 *       uses only anonymous callbacks and inline expressions.
 */
function scoreFieldsInPage(input: {
  names: string[];
  requestedType: string | null;
}): FieldCandidate | null {
  const targets = input.names.map((n) => n.toLowerCase().replace(/\s+/g, " ").trim());

  // Keep this selector identical to FORM_FIELD_SELECTOR on the Node side so the
  // returned index lines up with locator.nth(index).
  const allFields = Array.from(
    document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "input:not([type='hidden']), textarea"
    )
  );

  const scored = allFields
    .map((el, index) => {
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const visible =
        style.visibility !== "hidden" &&
        style.display !== "none" &&
        rect.width > 0 &&
        rect.height > 0;

      const tag = el.tagName.toLowerCase();

      // Accessible label text (from <label> elements or a matching label[for]).
      let labelText = "";
      const labels = Array.from(el.labels ?? []);
      if (labels.length > 0) {
        labelText = labels.map((l) => l.innerText).join(" ");
      } else if (el.id) {
        const forLabel = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (forLabel instanceof HTMLLabelElement) {
          labelText = forLabel.innerText;
        }
      }

      const ariaLabel = el.getAttribute("aria-label");
      const placeholder = el.getAttribute("placeholder");
      const nearby = `${el.parentElement?.innerText ?? ""} ${
        el.parentElement?.parentElement?.innerText ?? ""
      }`.slice(0, 400);

      // Score each text signal by how well it matches the names we want.
      const haystacks = [
        { value: labelText, weight: 100 },
        { value: ariaLabel, weight: 90 },
        { value: placeholder, weight: 80 },
        { value: el.getAttribute("name"), weight: 70 },
        { value: el.id, weight: 60 },
        { value: nearby, weight: 40 }
      ];

      let semanticScore = 0;
      for (const target of targets) {
        for (const hay of haystacks) {
          const value = (hay.value ?? "").toLowerCase().replace(/\s+/g, " ").trim();
          if (!value) {
            continue;
          }
          if (value === target) {
            semanticScore += hay.weight;
          } else if (value.includes(target)) {
            semanticScore += Math.round(hay.weight * 0.7);
          }
        }
      }

      // The field-type bonus is only a tie-breaker AMONG fields that already
      // matched by text. A field with no textual match never qualifies on type
      // alone, so unrelated inputs are not filled (e.g. on the Selenium form).
      // A textarea-type field (e.g. Description) must match an actual <textarea>,
      // never a single-line input such as a search box, so a type mismatch scores 0.
      const typeMismatch = input.requestedType === "textarea" && tag !== "textarea";
      let score = typeMismatch ? 0 : semanticScore;
      if (score > 0) {
        if (input.requestedType === "textarea" && tag === "textarea") {
          score += 25;
        }
        if (input.requestedType === "text" && tag === "input") {
          score += 15;
        }
      }

      // Invisible fields score 0 so they are filtered out below.
      return { index, labelText, tagName: tag, placeholder, ariaLabel, score: visible ? score : 0 };
    })
    .filter((candidate) => candidate.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored[0] ?? null;
}
