import type {
  ApiAction,
  ApiRule,
  ApiTable,
} from "@/features/dashboard/types/database-api.types";

export const ACTION_LABELS: Record<ApiAction, string> = {
  select: "Read",
  insert: "Add",
  update: "Change",
  delete: "Delete",
};

export const WHO_LABELS: Record<ApiRule["who"], string> = {
  nobody: "Nobody",
  owner: "Only its owner",
  signed_in: "Anyone signed in",
  everyone: "Everyone",
  custom: "My own condition",
};

/** The column most likely to hold whose row it is. */
export function likelyOwner({ columns }: ApiTable): string | null {
  const names = columns.map((column) => column.name);
  const usual = ["user_id", "userId", "owner_id", "ownerId", "author_id"];
  return (
    usual.find((name) => names.includes(name)) ??
    names.find((name) => /user|owner|author/i.test(name)) ??
    null
  );
}

/** Where a table starts when it's first opened: safe, and often right. */
export function firstRules(table: ApiTable): ApiTable["rules"] {
  const column = likelyOwner(table);
  const rule: ApiRule = column ? { who: "owner", column } : { who: "nobody" };
  return { select: rule, insert: rule, update: rule, delete: rule };
}

/** The rules in a line, such as "Read: everyone · Add: its owner". */
export function rulesInShort({ otherPolicies, rules }: ApiTable): string {
  const everyWho = new Set(Object.values(rules).map(({ who }) => who));
  const [only] = everyWho;
  if (everyWho.size === 1 && only && only !== "nobody" && !otherPolicies) {
    return `Everything: ${WHO_LABELS[only].toLowerCase()}`;
  }
  const parts = (Object.keys(ACTION_LABELS) as ApiAction[]).flatMap((action) =>
    rules[action].who === "nobody"
      ? []
      : [
          `${ACTION_LABELS[action]}: ${WHO_LABELS[rules[action].who].toLowerCase()}`,
        ],
  );
  if (otherPolicies) {
    parts.push(
      otherPolicies === 1
        ? "1 rule made in SQL"
        : `${otherPolicies} rules made in SQL`,
    );
  }
  return parts.join(" · ") || "Open, but nobody may do anything yet";
}
