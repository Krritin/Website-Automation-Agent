# Architecture

## Goal

A website automation agent with two modes: a general **LLM mode** that takes a plain-English task and carries it out on any website (deciding each step itself), and a deterministic **DOM mode** that fills the **Name** and **Description** fields on a form. Both document each run with screenshots and structured logs.

## Design at a glance

```
index.ts - choose mode -+- DOM mode: FormAgent (deterministic rules)
                        +- LLM mode: LlmAgent + LlmClient (Groq -> Gemini)
                                 |
                                 +- BrowserTools - Playwright / Chromium
                                 +- ScreenshotRecorder  (stage-by-stage images)
                                 +- Logger              (timestamped actions/decisions)

config.ts supplies the settings + the task; types.ts defines the shared shapes.
```

The core idea is a clean split between **what to do** (`FormAgent`) and **how to drive the browser** (`BrowserTools`). The agent composes the low-level tools; it only touches Playwright directly to read the page while detecting fields.

## Components

### BrowserTools (`browserTools.ts`)
A thin wrapper over Playwright that exposes exactly the seven required tools:
`open_browser`, `navigate_to_url`, `take_screenshot`, `click_on_screen(x, y)`,
`send_keys`, `scroll`, `double_click`. Every tool logs what it does. Nothing
above it needs to know Playwright exists.

### FormAgent (`formAgent.ts`)
The decision-maker. For each field it:
1. locates the field with layered detection,
2. focuses it with `click_on_screen`, clears it, and types with `send_keys`,
3. verifies the typed value by reading it back,
4. records the outcome (`filled` / `not-found` / `verify-failed`).

Detection is layered from most to least reliable:
1. `getByLabel` — accessible label
2. `getByRole("textbox")` — ARIA role + accessible name
3. `getByPlaceholder`
4. **DOM scoring** — score every visible input/textarea against the field names using label, aria-label, placeholder, name, id, and nearby text
5. **Scroll-and-retry** for off-screen fields

That layering is the "intelligence": it generalises to other URLs because almost
every real form exposes a field's meaning through at least one of those signals.
A field must match by *text* to qualify — the input/textarea type only breaks ties
between text matches, so unrelated inputs are never filled.

### LLM mode (`llmAgent.ts`, `llmClient.ts`, `pageObserver.ts`)
A general, prompt-driven agent. `pageObserver` turns the page into a compact
list of visible elements (index, tag, text, link href, label, placeholder).
`LlmAgent` sends that list plus the task to `LlmClient`, which calls **Groq**
first and falls back to **Gemini** on any error (both via the OpenAI-compatible
API). The model replies with one JSON action — `navigate_to_url`,
`type_into_element` (optionally pressing Enter), `click_element` (opens a link by
its href), `press_key`, `scroll`, `wait`, or `finish` — and the agent executes
it with BrowserTools, looping until the task is done or the step limit is hit.
Nothing is site- or task-specific: the model decides every step, so the same
agent handles "fill this form" or "search YouTube and open the 4th video".

### ScreenshotRecorder (`screenshots.ts`)
Owns the "document every step" policy. Each run gets its own
`run-<site>-<index>` folder (e.g. `run-shadcn-1`, then `run-shadcn-2`), and each
stage is saved as a separate, numbered image — viewport shots for the steps (so
scrolling/filling progress is visible) and a full-page shot for the final result.

### Logger (`logger.ts`)
Timestamped, levelled console logging (`INFO` / `WARN` / `ERROR` / `DECISION`).
`DECISION` lines explain *why* the agent picked a particular element.

### Config (`config.ts`) and Types (`types.ts`)
All runtime settings come from environment variables with sensible defaults. The
task (fill Name + Description) is built for whatever URL is supplied on the CLI.

## LLM-mode workflow

1. Ask the user for a task (or take it from the command line).
2. `open_browser`; screenshot **start**.
3. Observe the page → send the task + visible elements to the model → get one JSON action.
4. Execute the action (navigate / type / click / scroll / wait); screenshot the step.
5. Repeat until the model returns `finish` or the step limit is reached.
6. Screenshot **final**; close the browser.

## DOM-mode workflow

1. Read the URL from the command line (or fall back to the shadcn page).
2. `open_browser` -> `navigate_to_url`.
3. Screenshot: **page opened**.
4. Scroll down, screenshot **scrolled down**, scroll back to the top.
5. For each field (Name, Description):
   - detect -> focus -> clear -> type -> verify
   - screenshot: **filling \<field\>**
   - if not found: log "not available" and continue
6. Screenshot: **form filled** (full page).
7. Print a summary that covers every presence combination.
8. Close the browser.

## Edge-case handling

- **Missing field** — reported, not fatal; the agent fills whatever exists.
- **Name split across two inputs** — if a page shows separate "First Name" + "Last Name" fields, the agent splits the value ("Krritin Keshan" -> "Krritin" + "Keshan") and fills both.
- **No relevant fields at all** — one clear message, no crash.
- **Verification mismatch** — flagged in the logs as `verify-failed`.
- **Slow / never-idle pages** — the `networkidle` wait is caught and the run continues on the loaded DOM.
- **Navigation / browser failure** — caught at the top level; the browser is always closed and the process exits with a non-zero code.

## DOM mode vs LLM mode

- **DOM mode** is deterministic: the same page always produces the same result,
  and every decision can be explained line-by-line. It only fills genuine
  matches, so it never types into the wrong field — but it gives up when a page
  has no recognisable Name/Description field.
- **LLM mode** is a general agent: give it a plain-English task and it decides
  each step (navigate, search, open the Nth result, scroll, finish). Far more
  adaptable — it handles arbitrary goals on arbitrary sites — but less
  predictable, and it needs an API key.

Offering both makes the agent's decision-making explicit and comparable: run the
same URL each way and watch where the rule-based and AI-based approaches agree
or differ. LLM mode reuses the same BrowserTools and ScreenshotRecorder; only
the "what next?" decision changes.

## Design decisions

- **Playwright** — reliable automation, modern locator APIs, screenshots, and first-class TypeScript support.
- **Layered detection** — works on well-built accessible pages, with a scoring fallback for messier ones.
- **Graceful degradation** — makes "runs on any URL" a real feature rather than a crash risk.
- **Per-run screenshot folders** — every demonstration is self-contained and auditable.
