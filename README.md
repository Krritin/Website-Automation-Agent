# Website Automation Agent

**Submitted by:** Krritin Keshan (Roll No. 24BCS10122)

A website automation agent built with **TypeScript** and **Playwright**, with two modes:

- **LLM mode** (default) — type a task in plain English and it carries it out on **any** website, deciding each step itself (e.g. *"search youtube for lofi music and open the first video"*). Powered by **NVIDIA**, with **Groq** and **Gemini** as automatic fallbacks.
- **DOM mode** — a deterministic agent for the assignment's specific task: find the **Name** and **Description** fields on a form, fill them, verify, and screenshot every step.

Both modes share the same browser tools, logging, and per-run screenshots.

## What it does

**LLM mode** runs an observe → decide → act loop: it looks at the page's visible elements, asks the model for the next action (navigate, type, click a link, scroll, finish), executes it, and repeats until your task is done — screenshotting every step. Nothing is hardcoded; the model decides every step in real time.

**DOM mode** runs a fixed pipeline: open the page → detect the Name and Description fields with layered strategies → fill and verify them → screenshot each stage → handle missing fields gracefully (see [Edge case handling](#edge-case-handling)).

## Two modes

`npm start` runs **LLM mode** and asks for your task; **DOM mode** is available via `npm run start:dom`.

| Mode | What it does | Behaviour |
|---|---|---|
| **LLM mode** (default) | You give a plain-English task; an AI model (**NVIDIA → Groq → Gemini** fallback) looks at the page and decides each action (navigate / type / click / scroll) until it's done | General-purpose: works on any site for any goal, e.g. *"search YouTube for lofi music and open the first video"*. Flexible, but needs an API key. |
| **DOM mode** | Deterministic rules find the **Name** and **Description** fields (accessible labels, roles, placeholders, DOM scoring) and fill them | Precise & predictable; ideal for the assignment's specific form task. Needs no API key. |

Together they show the agent's decision-making: DOM mode follows fixed rules; LLM mode reasons about the page in real time. If a provider errors or is rate-limited, it automatically falls through to the next (**NVIDIA → Groq → Gemini**).

**LLM mode setup** (DOM mode needs no keys):

```bash
cp .env.example .env
# add at least one free key (it tries NVIDIA -> Groq -> Gemini):
# NVIDIA_API_KEY=nvapi-...   (https://build.nvidia.com)
# GROQ_API_KEY=gsk_...       (https://console.groq.com)
# GEMINI_API_KEY=...         (https://aistudio.google.com/apikey)
```

## Required tools

All seven browser tools from the brief live in `src/browserTools.ts`:

`open_browser` · `navigate_to_url` · `take_screenshot` · `click_on_screen(x, y)` · `send_keys` · `scroll` · `double_click`

## Requirements

- Node.js 18 or newer
- npm

## Setup

```bash
npm install
npm run install:browsers   # one-time Chromium download for Playwright
```

Optional — copy the example environment file and edit it:

```bash
cp .env.example .env
```

## Run

**DOM mode** — fills the **Name** and **Description** fields on the shadcn form (the assignment task). Deterministic and reliable, no API key:

```bash
npm run start:dom                                  # shadcn Name + Description
npm run start:dom -- https://some-site.com/form    # any form URL
```

**LLM mode (default)** — `npm start` asks for a task, then carries it out on any site (browser is visible by default, so you can watch it live):

```bash
npm start
# Task > search youtube for lofi music and open the first video
```

Or pass the task directly:

```bash
npm start -- "search youtube for lofi music and open the first video"
```

The browser is visible by default. The DOM-mode First/Last name split demo is `npm run start:dom -- https://vinothqaacademy.com/demo-site/` (see [Edge case handling](#edge-case-handling)).

## Example tasks (LLM mode)

Type any of these at the `Task >` prompt, or pass as `npm start -- "<task>"`:

- `search youtube for lofi music and open the first video`
- `go to wikipedia, search for Alan Turing and open his article`
- `go to google and search for playwright automation, then open the first result`
- `go to news.ycombinator.com and open the top story`

> Filling the **Name** and **Description** fields on the shadcn form is best done with **DOM mode** (`npm run start:dom`) — it's deterministic and purpose-built for that. LLM mode is for open-ended navigation tasks like the ones above (it loops on the shadcn *docs* page, which is full of nav links).

## Getting API keys (LLM mode only)

LLM mode tries providers in order — **NVIDIA → Groq → Gemini** — so any one working key (all free) is enough. DOM mode needs none.

**NVIDIA (primary):**
1. Open <https://build.nvidia.com> and sign in.
2. Pick a model (e.g. Llama 3.3 70B Instruct) and click **Get API Key**.
3. Copy the key (starts with `nvapi-`) into `.env`:  `NVIDIA_API_KEY=nvapi-...`

**Groq:**
1. Open <https://console.groq.com> → **API Keys** → **Create API Key**.
2. Copy the key (starts with `gsk_`) into `.env`:  `GROQ_API_KEY=gsk_...`

**Gemini:**
1. Open <https://aistudio.google.com/apikey> → **Create API key**.
2. Copy the key into `.env`:  `GEMINI_API_KEY=...`

Then run `npm start` and give it a task. Keep `.env` private — it is git-ignored.

## Edge case handling

The agent is built to run on any page, so the Name and Description fields may or may not exist. It never crashes on a missing field:

| Page has… | Behaviour |
|---|---|
| **Both** Name and Description | Fills both and verifies them |
| **Separate First Name + Last Name** (no single Name field) | Splits the value — "Krritin Keshan" → "Krritin" into First Name, "Keshan" into Last Name |
| **Only** Name | Fills Name, reports "Description not available" |
| **Only** Description | Fills Description, reports "Name not available" |
| **Neither** | Fills nothing, prints "No Name or Description field was found" |

## Process screenshots

Every run writes a numbered set of screenshots — one file per stage — into its own folder, so each demo is self-contained:

```
screenshots/run-<site>-<n>/        e.g. screenshots/run-shadcn-1/
  01-page-opened.png
  02-scrolled-down.png
  03-filling-name.png
  04-filling-description.png
  05-form-filled.png        (full-page proof of the finished form)
```

The folder is named after the site (DOM mode) or the task (LLM mode) plus an auto-incrementing run number, so repeated runs never overwrite each other. LLM-mode runs look like `run-go-to-youtube-search-1/` with stages `start`, `step-1-navigate_to_url`, `step-2-type_into_element`, …, `final`.

## Configuration

Everything is configurable through environment variables (in `.env`):

| Variable | Default | Purpose |
|---|---|---|
| `TARGET_URL` | shadcn form | Page to automate when no URL is passed |
| `HEADLESS` | `false` | Run with a visible browser or headless |
| `SLOW_MO_MS` | `150` | Slow actions down so the demo is watchable |
| `ACTION_TIMEOUT_MS` | `10000` | Per-action timeout (ms) |
| `SCREENSHOT_DIR` | `screenshots` | Where per-run screenshot folders are saved |
| `NAME_VALUE` | `Krritin Keshan` | Text typed into the Name field |
| `DESCRIPTION_VALUE` | _(default message)_ | Text typed into the Description field |

## How it stays "intelligent" without an LLM

Finding the right field on an unknown page is done with **layered detection**, not AI. The task is always the same (fill Name + Description); only the page layout changes, and layout is something selectors and heuristics handle well:

1. Accessible label — `getByLabel`
2. Textbox role — `getByRole("textbox")`
3. Placeholder — `getByPlaceholder`
4. **DOM scoring** — every visible input/textarea is scored on how well its label, aria-label, placeholder, name, id, and nearby text match "Name"/"Description"
5. **Scroll-and-retry** for fields below the fold

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the full design.

## Project structure

```text
src/
  index.ts          Entry point: reads the URL, wires everything together
  browserTools.ts   The 7 required low-level browser tools (Playwright)
  formAgent.ts      The agent: detect -> fill -> verify, with edge-case handling
  screenshots.ts    Captures the full process as separate stage images
  config.ts         Environment configuration + the Name/Description task
  logger.ts         Timestamped action/decision logging
  types.ts          Shared TypeScript types
```

## Build / type-check

```bash
npm run build
```
