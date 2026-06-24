import { mkdir } from "node:fs/promises";
import path from "node:path";

import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

import { Logger } from "./logger.js";
import type { AutomationConfig } from "./types.js";

/**
 * BrowserTools wraps Playwright and exposes ONLY the low-level browser
 * capabilities the assignment asks for. Keeping these primitive and separate
 * from the agent's decision-making is what makes the design modular: the agent
 * composes these tools and never talks to Playwright directly (except to read
 * the page when detecting fields).
 *
 * Required tools implemented here:
 *   open_browser, navigate_to_url, take_screenshot,
 *   click_on_screen(x, y), send_keys, scroll, double_click
 */
export class BrowserTools {
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;

  constructor(
    private readonly config: AutomationConfig,
    private readonly logger: Logger
  ) {}

  /** Initialise and launch a Chromium browser, then open a single page. */
  async open_browser(): Promise<Page> {
    this.logger.info("open_browser", { headless: this.config.headless });
    this.browser = await chromium.launch({
      headless: this.config.headless,
      slowMo: this.config.slowMoMs
    });
    this.context = await this.browser.newContext({
      viewport: { width: 1440, height: 1000 }
    });
    this.page = await this.context.newPage();
    this.page.setDefaultTimeout(this.config.actionTimeoutMs);
    return this.page;
  }

  /** Direct the browser to a URL and wait for it to settle. */
  async navigate_to_url(url: string): Promise<void> {
    const page = this.requirePage();
    this.logger.info("navigate_to_url", { url });
    await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: this.config.actionTimeoutMs * 3
    });
    // "networkidle" can hang on busy pages, so a timeout here is non-fatal.
    await page
      .waitForLoadState("networkidle", { timeout: this.config.actionTimeoutMs })
      .catch(() => this.logger.warn("networkidle timed out; continuing with the loaded DOM"));
  }

  /**
   * Capture the current state of the browser window to an image file.
   * Defaults to a viewport shot (what the window actually shows) so a series of
   * screenshots clearly documents scrolling and filling progress.
   */
  async take_screenshot(filePath: string, fullPage = false): Promise<string> {
    const page = this.requirePage();
    await mkdir(path.dirname(filePath), { recursive: true });
    await page.screenshot({ path: filePath, fullPage });
    this.logger.info("take_screenshot", { filePath, fullPage });
    return filePath;
  }

  /** Perform a mouse click at the given screen coordinates. */
  async click_on_screen(x: number, y: number): Promise<void> {
    this.logger.info("click_on_screen", { x: Math.round(x), y: Math.round(y) });
    await this.requirePage().mouse.click(x, y);
  }

  /** Perform a double-click at the given screen coordinates. */
  async double_click(x: number, y: number): Promise<void> {
    this.logger.info("double_click", { x: Math.round(x), y: Math.round(y) });
    await this.requirePage().mouse.dblclick(x, y);
  }

  /** Type text into whatever element currently has focus. */
  async send_keys(text: string): Promise<void> {
    this.logger.info("send_keys", { length: text.length });
    await this.requirePage().keyboard.type(text);
  }

  /** Press a single key (e.g. "Enter") on the focused element. */
  async press_key(key: string): Promise<void> {
    this.logger.info("press_key", { key });
    await this.requirePage().keyboard.press(key);
  }

  /** Scroll the page vertically (positive = down, negative = up). */
  async scroll(deltaY: number): Promise<void> {
    this.logger.info("scroll", { deltaY });
    await this.requirePage().mouse.wheel(0, deltaY);
  }

  /** Expose the active page so the agent can run its detection queries. */
  getPage(): Page {
    return this.requirePage();
  }

  /** Close the browser and free resources. Safe to call even if never opened. */
  async close(): Promise<void> {
    if (this.browser) {
      this.logger.info("close browser");
      await this.browser.close();
    }
  }

  private requirePage(): Page {
    if (!this.page) {
      throw new Error("Browser is not open. Call open_browser() first.");
    }
    return this.page;
  }
}
