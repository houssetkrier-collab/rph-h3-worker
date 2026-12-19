export interface Env {
  UPSTREAM_ORIGIN?: string;
  UPSTREAM_BASE_PATH?: string;
  H3_BASE_URL?: string;
  H3_CARD_CODE?: string;
  ACCESS_TOKEN?: string;
  H3_MEDIA?: R2Bucket;
  STUDIO_DB?: D1Database;
  STUDIO_SECRET?: string;
  RUNNER_TOKEN?: string;
}

export type H3PresetFamily = "direct" | "recipe" | "upscale" | "motion" | "template";

export interface H3PresetInfo {
  name: string;
  label: string;
  family: H3PresetFamily;
  inputKind: "text" | "video";
  maxImages: number;
  maxRefVideos: number;
  maxRefAudios: number;
  defaultSeconds: number;
  durations: number[];
  width?: number;
  height?: number;
  available: boolean;
  description: string;
}

// Keep legacy numeric IDs on the wire. Opaque IDs (including leading zeroes) must round-trip verbatim.
export type H3JobId = number | string;

export interface H3UpstreamJob {
  id: H3JobId;
  status: "pending" | "running" | "done" | "failed" | "cancelled";
  preset: string;
  workflow_id: string;
  prompt: string;
  width: number | null;
  height: number | null;
  seconds: number | null;
  sampler_steps: number | null;
  interpolate: boolean | null;
  progress: string;
  error: string;
  has_video: boolean;
  has_poster: boolean;
  created_at: string;
  started_at: string;
  finished_at: string;
  client_request_id: string;
}

export interface H3CreateJobPayload {
  preset?: string;
  workflow_id?: string;
  prompt?: string;
  width?: number;
  height?: number;
  seconds?: number;
  sampler_steps?: number;
  interpolate?: boolean;
  images?: string[];
  ref_videos?: string[];
  ref_audios?: string[];
  video?: string;
}

export interface StoredJobImageMeta {
  role?: string;
  label?: string;
  character?: string;
  key?: string;
  url?: string;
  fromFrame?: boolean;
}

export interface StoredJobInput {
  preset?: string;
  workflow_id?: string;
  width?: number;
  height?: number;
  seconds?: number;
  sampler_steps?: number;
  interpolate?: boolean;
  images?: string[];
  imageRoles?: string[];
  imageMeta?: StoredJobImageMeta[];
  ref_videos?: string[];
  refVideoNames?: string[];
  ref_audios?: string[];
  refAudioNames?: string[];
  video?: string;
}

export interface StoredJobMeta {
  h3JobId: H3JobId;
  preset: string;
  workflowId?: string;
  prompt: string;
  characterName?: string;
  width: number | null;
  height: number | null;
  seconds: number | null;
  samplerSteps?: number | null;
  interpolate?: boolean | null;
  input?: StoredJobInput;
  hasPoster: boolean;
  videoKey: string;
  videoBytes?: number | null;
  posterKey: string | null;
  createdAt: string;
  persistedAt: string;
}

export interface LibraryPage {
  items: Array<StoredJobMeta & { archivedAt: number }>;
  totalCount: number;
  totalVideoBytes: number;
  totalsTruncated: boolean;
  characters: string[];
  hasMore: boolean;
  nextCursor: string | null;
}
