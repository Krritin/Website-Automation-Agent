import "dotenv/config";

import type { AutomationConfig, AutomationTask } from "./types.js";

/** Read an integer from the environment, falling back to a default. */
function numberFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** Read a boolean ("1", "true", "yes", "y") from the environment. */
function booleanFromEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }
  return ["1", "true", "yes", "y"].includes(raw.toLowerCase());
}

/** Browser + output settings, all overridable through a .env file. */
export const config: AutomationConfig = {
  headless: booleanFromEnv("HEADLESS", false),
  slowMoMs: numberFromEnv("SLOW_MO_MS", 150),
  actionTimeoutMs: numberFromEnv("ACTION_TIMEOUT_MS", 10_000),
  screenshotDir: process.env.SCREENSHOT_DIR ?? "screenshots"
};

/**
 * Settings for LLM mode. It calls Groq first and falls back to Gemini, so the
 * models for both are configurable. Keys (GROQ_API_KEY / GEMINI_API_KEY) are
 * read in llmClient.ts.
 */
export const llmConfig = {
  nvidiaModel: process.env.NVIDIA_MODEL ?? "meta/llama-3.3-70b-instruct",
  groqModel: process.env.GROQ_MODEL ?? "llama-3.3-70b-versatile",
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-2.5-flash",
  maxSteps: numberFromEnv("LLM_MAX_STEPS", 25)
};

/**
 * The page to automate when no URL is given on the command line.
 * This is the shadcn React Hook Form example from the assignment brief.
 */
export const DEFAULT_URL =
  process.env.TARGET_URL ?? "https://ui.shadcn.com/docs/forms/react-hook-form";

/**
 * Build the automation task for a given URL.
 *
 * The assignment is always "fill the Name and Description fields", so those two
 * fields are fixed here and only the URL changes. The typed values can be
 * overridden via NAME_VALUE / DESCRIPTION_VALUE so the demo can be personalised
 * without touching the code.
 */
export function buildTask(url: string): AutomationTask {
  return {
    url,
    fields: [
      {
        label: "Name",
        aliases: ["Your name", "Full name"],
        value: process.env.NAME_VALUE ?? "Krritin Keshan",
        type: "text",
        // If the page uses separate First/Last name inputs, split the value
        // ("Krritin Keshan" -> "Krritin" + "Keshan") and fill both.
        splitInto: [
          {
            label: "First Name",
            aliases: ["First", "First name", "Firstname", "Given name", "fname"],
            part: "first"
          },
          {
            label: "Last Name",
            aliases: ["Last", "Last name", "Lastname", "Surname", "Family name", "lname"],
            part: "last"
          }
        ]
      },
      {
        label: "Description",
        aliases: ["Bio", "About", "Message", "Comment", "Comments", "Query", "Feedback", "Remarks"],
        value:
          process.env.DESCRIPTION_VALUE ??
          "This text was filled automatically by the website automation agent.",
        type: "textarea"
      }
    ]
  };
}
