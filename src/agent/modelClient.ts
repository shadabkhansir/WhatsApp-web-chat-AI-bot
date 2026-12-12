// Narrow port over the Anthropic Messages API. The runner and prompt builder depend only on this
// interface, so tests script a fake and never reach the network.
import Anthropic from "@anthropic-ai/sdk";

/** Exactly the request shape we send: non-streaming messages.create params. */
export type ModelRequest = Anthropic.MessageCreateParamsNonStreaming;

/** The parts of the response the runner reads. */
export interface ModelResponse {
  content: Anthropic.ContentBlock[];
  stop_reason: Anthropic.StopReason | null;
  usage: Pick<Anthropic.Usage, "input_tokens" | "output_tokens"> &
    Partial<Pick<Anthropic.Usage, "cache_read_input_tokens" | "cache_creation_input_tokens">>;
}

export interface ModelCallOptions {
  /** Per-request timeout in ms; the runner lowers it as the turn deadline approaches. */
  timeoutMs?: number;
}

export interface ModelClient {
  createMessage(req: ModelRequest, opts?: ModelCallOptions): Promise<ModelResponse>;
}

/** 429, 5xx, 529, connection failure or timeout: the turn should be tried again later. */
export class ModelTransientError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "ModelTransientError";
    this.status = status;
  }
}

export const DEFAULT_MODEL_TIMEOUT_MS = 15_000;

export interface AnthropicModelClientOptions {
  timeoutMs?: number;
  maxRetries?: number;
  baseURL?: string;
}

/** Real client. Error messages passed on are content-free (status and class name only). */
export function anthropicModelClient(apiKey: string, opts: AnthropicModelClientOptions = {}): ModelClient {
  const defaultTimeout = opts.timeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS;
  const client = new Anthropic({
    apiKey,
    timeout: defaultTimeout,
    maxRetries: opts.maxRetries ?? 1,
    ...(opts.baseURL ? { baseURL: opts.baseURL } : {}),
  });
  return {
    async createMessage(req, callOpts) {
      try {
        const res = await client.messages.create(req, { timeout: callOpts?.timeoutMs ?? defaultTimeout });
        return { content: res.content, stop_reason: res.stop_reason, usage: res.usage };
      } catch (err) {
        if (err instanceof Anthropic.APIConnectionError) {
          // includes APIConnectionTimeoutError
          throw new ModelTransientError(err.constructor.name);
        }
        if (err instanceof Anthropic.RateLimitError) throw new ModelTransientError("rate_limited", 429);
        if (err instanceof Anthropic.InternalServerError) {
          // 5xx including 529 overloaded
          throw new ModelTransientError("server_error", err.status);
        }
        if (err instanceof Anthropic.APIError && (err.status === 408 || err.status === 409)) {
          throw new ModelTransientError("request_timeout", err.status);
        }
        throw err;
      }
    },
  };
}
