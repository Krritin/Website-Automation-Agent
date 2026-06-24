import OpenAI from "openai";

import { llmConfig } from "./config.js";
import { Logger } from "./logger.js";

interface LlmProvider {
  name: string;
  model: string;
  client: OpenAI;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * Talks to an LLM through the OpenAI-compatible API, trying providers in order:
 * **Groq first, then Gemini as a fallback**. Both Groq and Google expose
 * OpenAI-compatible endpoints, so the same SDK and call shape work for both —
 * only the base URL, key, and model differ.
 *
 * Edge-case handling: if a provider errors (rate limit, network, bad key, …)
 * the next provider is tried; only if all fail does the call throw.
 */
export class LlmClient {
  private readonly providers: LlmProvider[] = [];

  constructor(private readonly logger: Logger) {
    const nvidiaKey = process.env.NVIDIA_API_KEY;
    const groqKey = process.env.GROQ_API_KEY;
    const geminiKey = process.env.GEMINI_API_KEY;

    // Push order = fallback order. All three speak the OpenAI-compatible API;
    // the first that responds wins, and on any error the next is tried.
    if (nvidiaKey) {
      this.providers.push({
        name: "nvidia",
        model: llmConfig.nvidiaModel,
        client: new OpenAI({ apiKey: nvidiaKey, baseURL: "https://integrate.api.nvidia.com/v1" })
      });
    }
    if (groqKey) {
      this.providers.push({
        name: "groq",
        model: llmConfig.groqModel,
        client: new OpenAI({ apiKey: groqKey, baseURL: "https://api.groq.com/openai/v1" })
      });
    }
    if (geminiKey) {
      this.providers.push({
        name: "gemini",
        model: llmConfig.geminiModel,
        client: new OpenAI({
          apiKey: geminiKey,
          baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/"
        })
      });
    }

    if (this.providers.length === 0) {
      throw new Error(
        "LLM mode needs an API key. Set NVIDIA_API_KEY, GROQ_API_KEY, or GEMINI_API_KEY in your .env file."
      );
    }

    this.logger.info("LLM providers ready", {
      order: this.providers.map((p) => `${p.name}:${p.model}`)
    });
  }

  /** Ask for a JSON reply, falling back from Groq to Gemini if a provider fails. */
  async completeJson(messages: ChatMessage[]): Promise<string> {
    let lastError: unknown;

    for (const provider of this.providers) {
      try {
        this.logger.info("Calling LLM", { provider: provider.name, model: provider.model });
        const response = await provider.client.chat.completions.create({
          model: provider.model,
          messages,
          response_format: { type: "json_object" },
          temperature: 0
        });
        const content = response.choices[0]?.message?.content;
        if (content && content.trim()) {
          return content;
        }
        throw new Error("provider returned an empty response");
      } catch (error) {
        lastError = error;
        this.logger.warn(`LLM provider "${provider.name}" failed; trying the next one`, {
          message: error instanceof Error ? error.message : String(error)
        });
      }
    }

    throw new Error(
      `All LLM providers failed. Last error: ${
        lastError instanceof Error ? lastError.message : String(lastError)
      }`
    );
  }
}
