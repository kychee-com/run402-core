import { apiErrorFromResponse } from "./api-error.js";
import { config } from "./config.js";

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

export const ai = {
  async translate(
    text: string,
    to: string,
    opts?: TranslateOptions,
  ): Promise<TranslateResult> {
    const body: Record<string, string> = { text, to };
    if (opts?.from) body.from = opts.from;
    if (opts?.context) body.context = opts.context;
    const res = await fetch(config.API_BASE + "/ai/v1/translate", {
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
    const res = await fetch(config.API_BASE + "/ai/v1/moderate", {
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

    const res = await fetch(config.API_BASE + "/generate-image/v1", {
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
