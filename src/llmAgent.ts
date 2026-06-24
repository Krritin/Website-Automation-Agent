import { BrowserTools } from "./browserTools.js";
import { config, llmConfig } from "./config.js";
import { LlmClient } from "./llmClient.js";
import { Logger } from "./logger.js";
import { observePage } from "./pageObserver.js";
import { ScreenshotRecorder } from "./screenshots.js";
import type { LlmAction, ObservedElement, PageObservation } from "./types.js";

/**
 * LLM mode: a general, prompt-driven browser agent. Given a free-form task
 * (e.g. "search youtube for lofi music and open the first video") it
 * runs an observe -> decide -> act loop:
 *
 *   1. observe the current page (visible elements, with link hrefs),
 *   2. ask the model for ONE next action,
 *   3. execute it with BrowserTools,
 *   4. repeat until the model finishes or the step limit is hit.
 *
 * Nothing is hardcoded to a site or task — the model decides every step. To
 * make "open the Nth result" reliable, the agent pre-computes a numbered list
 * of the page's result links so the model only has to pick an ordinal.
 */
export class LlmAgent {
  constructor(
    private readonly tools: BrowserTools,
    private readonly logger: Logger,
    private readonly screenshots: ScreenshotRecorder,
    private readonly llm: LlmClient
  ) {}

  async run(goal: string): Promise<void> {
    await this.tools.open_browser();
    await this.screenshots.capture("start");

    const history: LlmAction[] = [];
    for (let step = 1; step <= llmConfig.maxSteps; step += 1) {
      const observation = await observePage(this.tools.getPage());
      this.logger.info("LLM observing page", {
        step,
        url: observation.url,
        title: observation.title,
        elements: observation.elements.length
      });

      const action = await this.decide(goal, observation, history, step);
      this.logger.decision("LLM decided action", action);

      if (action.action === "finish") {
        this.logger.info("LLM finished", { summary: action.summary });
        await this.screenshots.capture("final", true);
        return;
      }

      await this.execute(action, observation);
      history.push(action);
      await this.screenshots.capture(`step-${step}-${action.action}`);
    }

    this.logger.warn("Reached the LLM step limit before the model finished");
    await this.screenshots.capture("final", true);
  }

  private async decide(
    goal: string,
    observation: PageObservation,
    history: LlmAction[],
    step: number
  ): Promise<LlmAction> {
    const system = [
      "You are an autonomous web-browsing agent controlling a real Chromium browser.",
      "Accomplish the user's goal step by step. Each turn, choose exactly ONE action.",
      "Inputs you get: currentUrl, pageTitle, `elements` (visible controls), and `resultLinks` (the page's content/result links, already numbered in order).",
      "Each element has: i (its index — use this as the index in your action), tag, text, optional type, link:true for links, video:true for video links.",
      "Each resultLink has: n (its position, 1-based), i (index to use), and title.",
      "Reply with ONLY one JSON object — no prose, no markdown fences.",
      "Actions (index = an element's / resultLink's i value):",
      '{"action":"navigate_to_url","url":"https://...","reason":"..."}',
      '{"action":"type_into_element","index":<i>,"text":"...","submit":true,"reason":"..."}  // submit=true presses Enter (use for search boxes)',
      '{"action":"click_element","index":<i>,"reason":"..."}  // opens a link/button by its i',
      '{"action":"press_key","key":"Enter","reason":"..."}',
      '{"action":"scroll","direction":"down","amount":900,"reason":"..."}',
      '{"action":"wait","ms":1500,"reason":"..."}',
      '{"action":"finish","summary":"<what you accomplished>","reason":"..."}',
      "Guidance:",
      "- If currentUrl is about:blank or the wrong site, navigate_to_url first (you know common sites, e.g. https://www.youtube.com).",
      "- To search: type the query into the search box (an input) with submit=true.",
      "- To open the Nth result/video: pick the resultLink whose n equals N and click_element with its i. Do NOT guess indices from `elements`.",
      "- currentUrl tells you where you are. The MOMENT currentUrl contains '/watch', a video is open — if the goal was to open/play a video, respond with finish immediately. Never re-search or open another video after that.",
      "- If your last action did not change currentUrl and was meant to open/navigate, it FAILED — do not repeat it; choose a different element. Only scroll if the resultLink you need is not listed yet.",
      "- Finish when the goal is achieved or clearly impossible."
    ].join("\n");

    const deduped = this.dedupeByHref(observation.elements);
    const onVideoPage = observation.url.includes("/watch");
    // On a video page, the "results" would just be recommendations — don't
    // offer them, or the model will keep opening more videos.
    const resultLinks = onVideoPage ? [] : this.resultLinks(observation.elements);

    const payload: Record<string, unknown> = {
      goal,
      step,
      currentUrl: observation.url,
      pageTitle: observation.title,
      recentActions: history.slice(-4),
      elements: this.compactElements(deduped)
    };
    if (resultLinks.length > 0) {
      payload.resultLinks = resultLinks;
    }
    if (onVideoPage) {
      payload.note =
        "You are on a video page (URL contains /watch). If the goal was to open/play a video, it is COMPLETE — respond with finish now. Do NOT open more videos or re-search.";
    }

    const raw = await this.llm.completeJson([
      { role: "system", content: system },
      { role: "user", content: JSON.stringify(payload) }
    ]);
    return parseLlmAction(raw);
  }

  private async execute(action: LlmAction, observation: PageObservation): Promise<void> {
    const page = this.tools.getPage();

    switch (action.action) {
      case "navigate_to_url":
        await this.tools.navigate_to_url(action.url);
        return;

      case "type_into_element": {
        const element = this.requireElement(observation, action.index);
        await this.tools.click_on_screen(element.x, element.y);
        await this.tools.send_keys(action.text);
        if (action.submit) {
          await this.tools.press_key("Enter");
          await page
            .waitForLoadState("domcontentloaded", { timeout: config.actionTimeoutMs })
            .catch(() => undefined);
          await page.waitForTimeout(1500);
        }
        return;
      }

      case "click_element": {
        const element = this.requireElement(observation, action.index);
        this.logger.info("Opening element", {
          index: element.index,
          tag: element.tag,
          hasHref: Boolean(element.href),
          text: element.text.slice(0, 50)
        });
        // Opening a link by its href is more reliable than a coordinate click.
        if (element.href) {
          await this.tools.navigate_to_url(element.href);
          return;
        }
        await this.tools.click_on_screen(element.x, element.y);
        await page.waitForTimeout(1000);
        return;
      }

      case "press_key":
        await this.tools.press_key(action.key);
        await page.waitForTimeout(500);
        return;

      case "scroll": {
        const amount = action.amount ?? 900;
        await this.tools.scroll(action.direction === "up" ? -amount : amount);
        await page.waitForTimeout(700);
        return;
      }

      case "wait":
        await page.waitForTimeout(action.ms ?? 1000);
        return;

      case "finish":
        return;
    }
  }

  private requireElement(observation: PageObservation, index: number): ObservedElement {
    const element = observation.elements.find((candidate) => candidate.index === index);
    if (!element) {
      throw new Error(`LLM referenced element index ${index}, which is not on the page.`);
    }
    return element;
  }

  /** Dedupe links by href, keeping the richest text (so a video keeps its title). */
  private dedupeByHref(elements: ObservedElement[]): ObservedElement[] {
    const bestByHref = new Map<string, ObservedElement>();
    const ordered: ObservedElement[] = [];
    for (const element of elements) {
      if (element.href) {
        const existing = bestByHref.get(element.href);
        if (existing) {
          if (element.text.length > existing.text.length) {
            existing.text = element.text;
          }
          continue;
        }
        const copy = { ...element };
        bestByHref.set(element.href, copy);
        ordered.push(copy);
      } else {
        ordered.push(element);
      }
    }
    return ordered;
  }

  /**
   * The page's content/result links in order, each with a 1-based position. On
   * YouTube these are the video links; elsewhere they are the in-page links
   * with visible text. This is what makes "open the Nth result" reliable.
   */
  private resultLinks(elements: ObservedElement[]): Array<{ n: number; i: number; title: string }> {
    // Prefer the page's REAL result titles. YouTube marks each search-result
    // title link with id="video-title...", so these are the actual results in
    // order — not ads, Shorts, or "recommended" videos that also link to /watch.
    const titled = elements.filter(
      (e) => e.href !== null && (e.id ?? "").includes("video-title") && e.text.length > 0
    );
    let source = titled;
    if (source.length === 0) {
      // Fallback for other sites: deduped /watch links, else any text links.
      const deduped = this.dedupeByHref(elements);
      const videos = deduped.filter((e) => e.href && e.href.includes("/watch") && e.text);
      source =
        videos.length > 0
          ? videos
          : deduped.filter((e) => e.tag === "a" && Boolean(e.href) && e.text.length > 2);
    }
    return source.slice(0, 40).map((e, idx) => ({
      n: idx + 1,
      i: e.index,
      title: e.text.slice(0, 60)
    }));
  }

  /** Compact list of controls for the model (no coordinates/hrefs; links flagged). */
  private compactElements(deduped: ObservedElement[]): Array<Record<string, unknown>> {
    return deduped
      .filter(
        (e) =>
          Boolean(e.text || e.placeholder || e.label || e.ariaLabel) ||
          e.tag === "input" ||
          e.tag === "textarea" ||
          e.tag === "select" ||
          (e.tag === "a" && Boolean(e.href))
      )
      .slice(0, 70)
      .map((e) => {
        const item: Record<string, unknown> = { i: e.index, tag: e.tag };
        const text = (e.text || e.label || e.ariaLabel || e.placeholder || e.name || "").slice(0, 45);
        if (text) {
          item.text = text;
        }
        if (e.type) {
          item.type = e.type;
        }
        if (e.href) {
          item.link = true;
          if (e.href.includes("/watch")) {
            item.video = true;
          }
        }
        return item;
      });
  }
}

/** Parse and validate the model's JSON reply into a typed action. */
function parseLlmAction(raw: string): LlmAction {
  const text = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) {
      throw new Error(`LLM returned invalid JSON: ${raw}`);
    }
    parsed = JSON.parse(match[0]);
  }

  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(`LLM returned a non-object: ${raw}`);
  }

  const value = parsed as Record<string, unknown>;
  const reason = typeof value.reason === "string" ? value.reason : "no reason given";

  switch (value.action) {
    case "navigate_to_url":
      if (typeof value.url !== "string") {
        throw new Error(`navigate_to_url needs a url: ${raw}`);
      }
      return { action: "navigate_to_url", url: value.url, reason };
    case "type_into_element":
      if (typeof value.index !== "number" || typeof value.text !== "string") {
        throw new Error(`type_into_element needs index and text: ${raw}`);
      }
      return {
        action: "type_into_element",
        index: value.index,
        text: value.text,
        submit: value.submit === true,
        reason
      };
    case "click_element":
      if (typeof value.index !== "number") {
        throw new Error(`click_element needs index: ${raw}`);
      }
      return { action: "click_element", index: value.index, reason };
    case "press_key":
      if (typeof value.key !== "string") {
        throw new Error(`press_key needs key: ${raw}`);
      }
      return { action: "press_key", key: value.key, reason };
    case "scroll":
      return {
        action: "scroll",
        direction: value.direction === "up" ? "up" : "down",
        amount: typeof value.amount === "number" ? value.amount : undefined,
        reason
      };
    case "wait":
      return {
        action: "wait",
        ms: typeof value.ms === "number" ? value.ms : undefined,
        reason
      };
    case "finish":
      return {
        action: "finish",
        summary: typeof value.summary === "string" ? value.summary : "finished",
        reason
      };
    default:
      throw new Error(`Unknown LLM action: ${raw}`);
  }
}
