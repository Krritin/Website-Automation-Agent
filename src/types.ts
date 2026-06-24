/**
 * Shared TypeScript types for the website automation agent.
 *
 * Everything the modules pass around is defined here so the data flow is easy
 * to follow: config -> task -> field detection -> per-field outcome.
 */

/** The kind of form control we expect to fill. */
export type FieldType = "text" | "textarea";

/**
 * How a single logical field may be split across multiple inputs on a page,
 * e.g. a "Name" that some forms present as separate "First Name" + "Last Name".
 */
export interface SplitPart {
  /** Label to search for, e.g. "First Name". */
  label: string;
  /** Other names this part might use, e.g. ["First", "Given name"]. */
  aliases?: string[];
  /** Which slice of the parent value to use: the first word, or the rest. */
  part: "first" | "last";
}

/** A single field the agent should try to fill (e.g. "Name" -> "Krritin Keshan"). */
export interface FormFieldInstruction {
  /** The human label we search for on the page, e.g. "Name". */
  label: string;
  /** The value to type into the field. */
  value: string;
  /** Expected control type. Helps the detector prefer the right element. */
  type?: FieldType;
  /** Other names the field might use, e.g. ["Your name", "Full name"]. */
  aliases?: string[];
  /**
   * If a page splits this field into separate inputs (e.g. "First Name" +
   * "Last Name"), the agent fills these parts with the split value instead of
   * looking for one combined field.
   */
  splitInto?: SplitPart[];
}

/** One automation run: a URL plus the fields to fill on it. */
export interface AutomationTask {
  url: string;
  fields: FormFieldInstruction[];
}

/** Runtime settings, all overridable through environment variables. */
export interface AutomationConfig {
  headless: boolean;
  slowMoMs: number;
  actionTimeoutMs: number;
  screenshotDir: string;
}

/** A scored candidate element produced by the DOM-scoring detector. */
export interface FieldCandidate {
  /** Position within the page's input/textarea set, used with locator.nth(). */
  index: number;
  labelText: string;
  tagName: string;
  placeholder: string | null;
  ariaLabel: string | null;
  score: number;
}

/** Result of trying to fill one field. This drives the edge-case messages. */
export type FieldStatus = "filled" | "not-found" | "verify-failed";

export interface FieldOutcome {
  label: string;
  status: FieldStatus;
  /** Which detection strategy located the field (for the logs). */
  strategy?: string;
}

export type LogLevel = "INFO" | "WARN" | "ERROR" | "DECISION";

/* ---------------------------------------------------------------------------
 * LLM mode types
 * ------------------------------------------------------------------------- */

/** One visible, interactive element as shown to the model in LLM mode. */
export interface ObservedElement {
  index: number;
  tag: string;
  id: string | null;
  type: string | null;
  label: string;
  placeholder: string | null;
  name: string | null;
  ariaLabel: string | null;
  text: string;
  href: string | null;
  x: number;
  y: number;
}

/** A compact, LLM-readable snapshot of the current page. */
export interface PageObservation {
  url: string;
  title: string;
  elements: ObservedElement[];
}

/** One action the model can take in LLM mode (general browsing). */
export type LlmAction =
  | { action: "navigate_to_url"; url: string; reason: string }
  | { action: "type_into_element"; index: number; text: string; submit?: boolean; reason: string }
  | { action: "click_element"; index: number; reason: string }
  | { action: "press_key"; key: string; reason: string }
  | { action: "scroll"; direction: "up" | "down"; amount?: number; reason: string }
  | { action: "wait"; ms?: number; reason: string }
  | { action: "finish"; summary: string; reason: string };
