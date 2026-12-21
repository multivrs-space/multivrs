export interface StoredFile {
  pathname: string;
  size: number;
  contentType: string;
  visibility: "public" | "private";
  updatedAt: string;
}

export interface StoredFilePage {
  files: StoredFile[];
  /** Pass it back for the next page; null on the last. */
  cursor: string | null;
}

/** A place to send a file's bytes, straight from where they are. */
export interface PreparedUpload {
  uploadUrl: string;
  headers: Record<string, string>;
  expiresIn: number;
}

/** A project's secret key, without the key itself. */
export interface ProjectKeyData {
  id: string;
  name: string;
  hint: string;
  lastUsedAt: string | null;
  createdAt: string;
}

/** What an account stores, against what its plan includes. */
export interface StorageUsage {
  usedBytes: number;
  files: number;
  /** Null for no limit. */
  includedBytes: number | null;
  /** More is billed instead of refused. */
  paysForExtra: boolean;
}
