import type { ApiAction, ApiRule } from "./database-api.types";

/** A collection's rules can't hold SQL: the API service itself applies them. */
export type DocumentRule = Exclude<ApiRule, { who: "custom" }>;

export interface DocumentCollection {
  name: string;
  /** How many there are; counting stops at `MOST_COUNTED`. */
  documents: number;
  rules: Record<ApiAction, DocumentRule>;
  /** The fields of each index, in order. */
  indexes: string[][];
  /** What every document has to look like, as JSON Schema. */
  schema: Record<string, unknown> | null;
}

export const MOST_COUNTED = 10_000;

export interface DatabaseCollections {
  collections: DocumentCollection[];
  /** Whether apps can reach the database at all. */
  apiOn: boolean;
  /** Whether the API knows whose sign-ins to believe. */
  trustsSignIns: boolean;
  canEdit: boolean;
}

export interface StoredDocument {
  id: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  body: Record<string, unknown>;
}

export interface DocumentPage {
  documents: StoredDocument[];
  /** Asks for the page after this one, or null at the end. */
  next: string | null;
}
