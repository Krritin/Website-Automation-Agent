import type { Page } from "playwright";

import type { PageObservation } from "./types.js";

/**
 * Turn the current page into an LLM-readable list of its rendered interactive
 * elements (inputs, textareas, buttons, links). In LLM mode the model picks
 * actions by element index, so this is its "view" of the page.
 *
 * Links include their `href` so the agent can open a result directly (e.g. the
 * Nth video) without relying on exact click coordinates. Deduping/compacting is
 * done later, in the agent, before the list is sent to the model.
 *
 * The in-browser function uses only anonymous callbacks (no named inner
 * functions) so it serialises cleanly into page.evaluate.
 */
export async function observePage(page: Page): Promise<PageObservation> {
  const title = await page.title().catch(() => "");
  const url = page.url();

  const elements = await page.evaluate(() => {
    const selector =
      "input:not([type='hidden']), textarea, select, button, a[href], [role='button'], [role='link']";

    return Array.from(document.querySelectorAll<HTMLElement>(selector))
      .filter((el) => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return (
          style.visibility !== "hidden" &&
          style.display !== "none" &&
          rect.width > 0 &&
          rect.height > 0
        );
      })
      .slice(0, 250)
      .map((el, index) => {
        const rect = el.getBoundingClientRect();
        let label = "";
        if (
          (el instanceof HTMLInputElement ||
            el instanceof HTMLTextAreaElement ||
            el instanceof HTMLSelectElement) &&
          el.labels &&
          el.labels.length > 0
        ) {
          label = Array.from(el.labels)
            .map((l) => l.innerText)
            .join(" ");
        }
        return {
          index,
          tag: el.tagName.toLowerCase(),
          id: el.id || null,
          type: el.getAttribute("type"),
          label: label.replace(/\s+/g, " ").trim().slice(0, 120),
          placeholder: el.getAttribute("placeholder"),
          name: el.getAttribute("name"),
          ariaLabel: el.getAttribute("aria-label"),
          text: (el.innerText || el.getAttribute("title") || el.getAttribute("aria-label") || "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 100),
          href: el instanceof HTMLAnchorElement ? el.href : null,
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2)
        };
      });
  });

  return { url, title, elements };
}
