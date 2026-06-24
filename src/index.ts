import { createInterface } from "node:readline/promises";

import { config, DEFAULT_URL, buildTask } from "./config.js";
import { BrowserTools } from "./browserTools.js";
import { FormAgent } from "./formAgent.js";
import { LlmAgent } from "./llmAgent.js";
import { LlmClient } from "./llmClient.js";
import { Logger } from "./logger.js";
import { ScreenshotRecorder } from "./screenshots.js";

type Mode = "dom" | "llm";

/**
 * Application entry point. Two modes:
 *
 *   LLM mode (default) — a general, prompt-driven agent. You type a task in
 *     plain English and it carries it out on any website (Groq -> Gemini).
 *       npm start                                  -> asks for a task
 *       npm start -- "go to youtube and search X"  -> runs that task
 *
 *   DOM mode — the deterministic Name/Description form-filler (no API key).
 *       npm run start:dom            (or: npm start -- --mode dom <url>)
 */
const logger = new Logger();
const args = parseArgs(process.argv.slice(2));
const mode: Mode = args.mode ?? normalizeMode(process.env.MODE) ?? "llm";
let tools: BrowserTools | undefined;

try {
  tools = new BrowserTools(config, logger);

  if (mode === "dom") {
    const url = args.positional[0] ?? DEFAULT_URL;
    const screenshots = new ScreenshotRecorder(tools, config.screenshotDir, siteNameFromUrl(url));
    const agent = new FormAgent(tools, logger, screenshots);
    logger.info("Starting website automation agent", { mode, url });
    await agent.run(buildTask(url));
    logger.info("Run complete", { mode, screenshots: screenshots.directory });
  } else {
    const task = args.positional.join(" ").trim() || (process.stdin.isTTY ? await promptForTask() : "");
    if (!task) {
      throw new Error(
        'LLM mode needs a task. Example: npm start -- "search youtube for lofi music and open the first video"'
      );
    }
    const screenshots = new ScreenshotRecorder(tools, config.screenshotDir, labelFromPrompt(task));
    const llm = new LlmClient(logger);
    const agent = new LlmAgent(tools, logger, screenshots, llm);
    logger.info("Starting website automation agent", { mode, task });
    await agent.run(task);
    logger.info("Run complete", { mode, screenshots: screenshots.directory });
  }
} catch (error) {
  logger.error("Automation run failed", {
    message: error instanceof Error ? error.message : String(error)
  });
  process.exitCode = 1;
} finally {
  await tools?.close();
}

/** Ask the user for a free-form task (LLM mode). */
async function promptForTask(): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("\nDescribe the task for the agent — any website, any goal.");
    console.log('Example:  search youtube for lofi music and open the first video');
    console.log('(For the shadcn Name + Description form, run:  npm run start:dom)');
    return (await rl.question("Task > ")).trim();
  } finally {
    rl.close();
  }
}

function parseArgs(argv: string[]): { mode?: Mode; positional: string[] } {
  let mode: Mode | undefined;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if ((arg === "--mode" || arg === "-m") && argv[i + 1]) {
      mode = normalizeMode(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--mode=")) {
      mode = normalizeMode(arg.slice("--mode=".length));
    } else if (!arg.startsWith("-")) {
      positional.push(arg);
    }
  }

  return { mode, positional };
}

function normalizeMode(value?: string): Mode | undefined {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "llm") {
    return "llm";
  }
  if (normalized === "dom") {
    return "dom";
  }
  return undefined;
}

/** Short, filesystem-friendly run-folder label from the first words of a task. */
function labelFromPrompt(prompt: string): string {
  const label = prompt
    .toLowerCase()
    .split(/\s+/)
    .slice(0, 5)
    .join("-")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return label || "task";
}

/** Derive a short site name from a URL for the DOM-mode run folder. */
function siteNameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname) {
      const host = parsed.hostname.replace(/^www\./, "");
      const parts = host.split(".");
      const core = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
      return slug(core);
    }
    const base = parsed.pathname.split("/").filter(Boolean).pop() ?? "page";
    return slug(base.replace(/\.[a-z0-9]+$/i, ""));
  } catch {
    return "page";
  }
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "page";
}
