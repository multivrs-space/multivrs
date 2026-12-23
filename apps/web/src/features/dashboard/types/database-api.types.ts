/** What the automatic API lets people do with a table's rows. */
export const API_ACTIONS = ["select", "insert", "update", "delete"] as const;
export type ApiAction = (typeof API_ACTIONS)[number];

/** Which people, and for which rows. */
export type ApiRule =
  | { who: "nobody" }
  | { who: "everyone" }
  | { who: "signed_in" }
  /** The person whose id is in this column of the row. */
  | { who: "owner"; column: string }
  /** A condition in SQL of their own. */
  | { who: "custom"; sql: string };

export interface ApiTable {
  name: string;
  columns: { name: string; type: string }[];
  /** Whether the API reaches it at all. */
  open: boolean;
  /** Whether apps may watch its rows. */
  live: boolean;
  rules: Record<ApiAction, ApiRule>;
  /** Policies made outside this page, which count as well. */
  otherPolicies: number;
}

/** Whose sign-ins the API trusts. */
export interface ApiSignIn {
  issuer: string;
  audience: string;
}

export interface DatabaseApi {
  /** Where the API is, or null where none is set up. */
  url: string | null;
  enabled: boolean;
  publicKey: string | null;
  secretKeyHint: string | null;
  signIn: ApiSignIn | null;
  tables: ApiTable[];
  canEdit: boolean;
}

/** A secret key, shown this once. */
export interface DatabaseApiSecret {
  secretKey: string;
}
