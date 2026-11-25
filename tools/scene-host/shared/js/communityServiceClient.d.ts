export type CommunityAuthentication =
  | { mode: "none" }
  | { mode: "bearer"; token: string }
  | { mode: "anonymous"; clientId: string }
  | { mode: "custom"; issue?: (context: { request(path: string, init?: RequestInit): Promise<any>; signal: AbortSignal }) => Promise<{ apiKey: string }>; headers?: (context: { url: string; method: string; signal: AbortSignal }) => HeadersInit | Promise<HeadersInit> };
export interface CommunityCapabilities {
  protocolVersion?: number;
  authentication?: { modes: string[] };
  features?: Record<string, boolean>;
  inputModalities?: string[];
  [key: string]: unknown;
}
export class CommunityServiceError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(message: string, options?: { status?: number; code?: string; details?: unknown; cause?: unknown });
}
export function normalizeCommunityServiceUrl(value: string): string;
export function createCommunityServiceClient(options: {
  baseUrl: string; authentication?: CommunityAuthentication; fetch?: typeof fetch;
}): {
  readonly baseUrl: string;
  discover(options?: { signal?: AbortSignal }): Promise<CommunityCapabilities>;
  request(path: string, init?: RequestInit): Promise<Response>;
  requestJson<T = unknown>(path: string, init?: RequestInit): Promise<T>;
  configure(next: { baseUrl?: string; authentication?: CommunityAuthentication }): void;
  dispose(): void;
};
