/** Names for the location codes database servers use in their hostnames. */
export const DATABASE_LOCATION_LABELS: Record<string, string> = {
  iad1: "Washington, D.C., USA",
  cpt1: "Cape Town, South Africa",
  dub1: "Dublin, Ireland",
  local: "This machine",
};

export function databaseLocationLabel(location: string): string {
  return DATABASE_LOCATION_LABELS[location] ?? location;
}

/** A location customers can pick, with the Postgres versions it runs. */
export interface DatabaseLocationOption {
  location: string;
  label: string;
  versions: string[];
}
