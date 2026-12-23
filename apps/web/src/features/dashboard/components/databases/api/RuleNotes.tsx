import {
  API_ACTIONS,
  type ApiAction,
  type ApiRule,
} from "@/features/dashboard/types/database-api.types";

/** What to know about these rules before saving them. */
export function RuleNotes({
  rules,
  trustsSignIns,
}: {
  rules: Record<ApiAction, ApiRule>;
  /** Whether the API knows whose sign-ins to believe. */
  trustsSignIns: boolean;
}) {
  const needsSignIn = Object.values(rules).some(
    ({ who }) => who === "owner" || who === "signed_in",
  );
  const openToAll = API_ACTIONS.some(
    (action) => action !== "select" && rules[action].who === "everyone",
  );
  const blind =
    rules.select.who === "nobody" &&
    (rules.update.who !== "nobody" || rules.delete.who !== "nobody");
  return (
    <>
      {needsSignIn && !trustsSignIns ? (
        <Note>
          Choose whose sign-ins to trust, further down the API page. Until then
          nobody counts as signed in.
        </Note>
      ) : null}
      {openToAll ? (
        <Note>
          Anyone who finds your public key, which is in your pages, can do
          what's set to Everyone.
        </Note>
      ) : null}
      {blind ? (
        <Note>
          People can only change or delete what they can read, so give Read a
          rule as well.
        </Note>
      ) : null}
    </>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[12.5px] leading-relaxed text-amber-700 dark:text-amber-300">
      {children}
    </p>
  );
}
