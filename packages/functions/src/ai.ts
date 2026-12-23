import { apiErrorFromResponse } from "./api-error.js";
import { config } from "./config.js";
import { platformFetch } from "./platform-fetch.js";

export interface TranslateOptions {
  from?: string;
  context?: string;
}

export interface TranslateResult {
  text: string;
  from: string;
  to: string;
  [key: string]: unknown;
}

export interface ModerateResult {
  flagged: boolean;
  categories: Record<string, boolean>;
  [key: string]: unknown;
}

export type ImageAspect = "square" | "landscape" | "portrait";

export interface GenerateImageOptions {
  prompt: string;
  aspect?: ImageAspect;
}

export interface GenerateImageResult {
  image: string;
  content_type: string;
  aspect: ImageAspect | string;
  [key: string]: unknown;
}

export interface TranscribeOptions {
  /** The key of an asset of this project holding a sound recording (`audio/*`). */
  key: string;
  /** ISO 639-1 codes the recording may be in, the likeliest first (at most five). Omit to detect. */
  languages?: string[];
}

export interface TranscriptSegment {
  start_seconds: number;
  end_seconds: number;
  text: string;
}

/** `run402.transcript.v1`: the form a prepared video's transcript has too. */
export interface Transcript {
  schema: "run402.transcript.v1";
  language: string | null;
  language_detected: boolean;
  model: string;
  duration_seconds: number;
  segments: TranscriptSegment[];
}

export interface TranscribeResult {
  key: string;
  /** Hex SHA-256 of the recording's bytes: the transcript belongs to them. */
  sha256: string;
  /** The segments' words joined; empty when the recording holds no speech. */
  text: string;
  transcript: Transcript;
  /** True when a transcript kept for these bytes answered: nothing was charged. */
  reused: boolean;
  charged_usd_micros: number;
  [key: string]: unknown;
}

export const ai = {
  async translate(
    text: string,
    to: string,
    opts?: TranslateOptions,
  ): Promise<TranslateResult> {
    const body: Record<string, string> = { text, to };
    if (opts?.from) body.from = opts.from;
    if (opts?.context) body.context = opts.context;
    const res = await platformFetch(config.API_BASE + "/ai/v1/translate", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + config.SERVICE_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      // gateway-refusal — the gateway's answer to this call, relayed as Run402ApiError
      throw await apiErrorFromResponse(res, "Translation failed");
    }
    return res.json() as Promise<TranslateResult>;
  },

  async moderate(text: string): Promise<ModerateResult> {
    const res = await platformFetch(config.API_BASE + "/ai/v1/moderate", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + config.SERVICE_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) {
      // gateway-refusal — the gateway's answer to this call, relayed as Run402ApiError
      throw await apiErrorFromResponse(res, "Moderation failed");
    }
    return res.json() as Promise<ModerateResult>;
  },

  /**
   * The words in a recording the project stores (`POST /projects/v1/:project_id/ai/transcribe`):
   * $0.0002 a second from the organization's allowance, and nothing when the
   * bytes already have a transcript (`reused: true`).
   */
  async transcribe(options: TranscribeOptions): Promise<TranscribeResult> {
    if (!options || typeof options !== "object") {
      // local-check: argument — the options object is the call's own argument
      throw new Error("Transcribe options are required: { key, languages? }");
    }
    const body: Record<string, unknown> = { key: options.key };
    if (options.languages !== undefined) body.languages = options.languages;
    const res = await platformFetch(config.API_BASE + "/projects/v1/" + encodeURIComponent(config.PROJECT_ID) + "/ai/transcribe", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + config.SERVICE_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      // gateway-refusal — the gateway's answer to this call (a missing key, a recording too long, a short allowance), relayed as Run402ApiError
      throw await apiErrorFromResponse(res, "Transcription failed");
    }
    return res.json() as Promise<TranscribeResult>;
  },

  async generateImage(options: GenerateImageOptions): Promise<GenerateImageResult> {
    if (!options || typeof options !== "object") {
      // local-check: argument — the options object is the call's own argument
      throw new Error("Image generation options are required");
    }
    if (typeof options.prompt !== "string") {
      // local-check: argument — the helper trims the prompt, so it must be a string; an empty one is the gateway's to refuse
      throw new Error("Image generation prompt is required");
    }
    const aspect = options.aspect ?? "square";

    const res = await platformFetch(config.API_BASE + "/generate-image/v1", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + config.SERVICE_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prompt: options.prompt.trim(),
        aspect,
      }),
    });
    if (!res.ok) {
      // gateway-refusal — the gateway's answer to this call (a bad aspect or prompt included), relayed as Run402ApiError
      throw await apiErrorFromResponse(res, "Image generation failed");
    }
    return res.json() as Promise<GenerateImageResult>;
  },
};
