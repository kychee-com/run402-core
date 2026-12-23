import { apiErrorFromResponse } from "./api-error.js";
import { config } from "./config.js";
import { platformFetch } from "./platform-fetch.js";

/** A managed job of this project, as `GET /jobs/v1/:job_id` answers it. */
export interface ManagedJob {
  job_id: string;
  job_type: string;
  /** `queued`, `running`, `succeeded`, `failed` or `cancelled`. */
  status: string;
  created_at: string;
  started_at?: string;
  completed_at?: string;
  /** A finished job's outputs, by filename. */
  artifacts?: Record<string, Record<string, unknown>>;
  metadata?: Record<string, unknown>;
  error?: { code?: string; message?: string; [key: string]: unknown };
  [key: string]: unknown;
}

async function jobRequest(jobId: string, method: "GET" | "DELETE"): Promise<ManagedJob> {
  if (typeof jobId !== "string" || jobId.trim() === "") {
    // local-check: argument — the job id is a required argument of the call
    throw new TypeError("jobs: jobId is required");
  }
  const res = await platformFetch(`${config.API_BASE}/jobs/v1/${encodeURIComponent(jobId)}`, {
    method,
    headers: { Authorization: `Bearer ${config.SERVICE_KEY}` },
  });
  // gateway-refusal — the gateway's answer to the job read or cancel, relayed as Run402ApiError
  if (!res.ok) throw await apiErrorFromResponse(res, method === "GET" ? "Job read failed" : "Job cancel failed");
  return (await res.json()) as ManagedJob;
}

/**
 * The project's managed jobs, read and cancelled with the project's key.
 * A refusal throws `Run402ApiError` with the gateway's `status`, `code`, `details` and `next_actions`.
 */
export const jobs = {
  /** The job and its state. */
  get: (jobId: string): Promise<ManagedJob> => jobRequest(jobId, "GET"),
  /** Cancels a job that has not finished, and returns it. */
  cancel: (jobId: string): Promise<ManagedJob> => jobRequest(jobId, "DELETE"),
};
