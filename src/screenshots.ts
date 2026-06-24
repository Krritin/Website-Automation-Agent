import { readdir } from "node:fs/promises";
import path from "node:path";

import { BrowserTools } from "./browserTools.js";

/**
 * Captures the full automation process as separate image files, one per stage
 * (page opened, scrolled down, filling, filled).
 *
 * Each run is written to its own folder named `run-<site>-<index>`
 * (e.g. "run-shadcn-1"), where <index> is the next unused number for that site.
 * That keeps a run's screenshots together, makes them easy to identify, and
 * stops repeated runs from overwriting each other.
 *
 * This is deliberately its own module: `BrowserTools.take_screenshot` is the
 * low-level tool, while this recorder owns the folder/naming policy.
 */
export class ScreenshotRecorder {
  private stepCount = 0;
  private runDir?: string;

  constructor(
    private readonly tools: BrowserTools,
    private readonly baseDir: string,
    private readonly siteName: string
  ) {}

  /** Take one ordered, named screenshot for the current stage. */
  async capture(stage: string, fullPage = false): Promise<string> {
    const dir = await this.resolveRunDir();
    this.stepCount += 1;
    const prefix = String(this.stepCount).padStart(2, "0");
    return this.tools.take_screenshot(path.join(dir, `${prefix}-${slugify(stage)}.png`), fullPage);
  }

  /** Folder where this run's screenshots are written. */
  get directory(): string {
    return this.runDir ?? path.join(this.baseDir, `run-${this.siteName}`);
  }

  /** Choose this run's folder once: run-<site>-<next index for this site>. */
  private async resolveRunDir(): Promise<string> {
    if (!this.runDir) {
      const index = await this.nextIndex();
      this.runDir = path.join(this.baseDir, `run-${this.siteName}-${index}`);
    }
    return this.runDir;
  }

  /** Next run number for this site, based on the folders already present. */
  private async nextIndex(): Promise<number> {
    let entries: string[];
    try {
      entries = await readdir(this.baseDir);
    } catch {
      return 1; // base directory does not exist yet
    }

    const pattern = new RegExp(`^run-${this.siteName}-(\\d+)$`);
    let highest = 0;
    for (const entry of entries) {
      const match = pattern.exec(entry);
      if (match) {
        highest = Math.max(highest, Number.parseInt(match[1], 10));
      }
    }
    return highest + 1;
  }
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
