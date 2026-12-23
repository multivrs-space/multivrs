import type { Organizations, OtherAccount, SignInOptions } from "@multivrs/js";
import { reading, useAuth, useMultivrs } from "./context";

/** The organizations they're in, and moving between them: read `current`. */
export function useOrganizations(): { readonly current: Organizations } {
  const now = reading(useMultivrs().organizations);
  return {
    get current() {
      return now();
    },
  };
}

/** For people with several accounts in one browser. */
export function useAccounts(): {
  /** Accounts signed in here besides the one in use. */
  readonly others: OtherAccount[];
  switchTo(id: string): Promise<void>;
  /** Sign in to one more, keeping this one a click away. */
  add(options?: SignInOptions): Promise<void>;
} {
  const multivrs = useMultivrs();
  const auth = useAuth();
  let others = $state.raw<OtherAccount[]>([]);
  $effect(() => {
    let gone = false;
    const show = (found: OtherAccount[]) => {
      if (!gone) others = found;
    };
    if (auth.userId) multivrs.accounts().then(show, () => show([]));
    else show([]);
    return () => {
      gone = true;
    };
  });
  return {
    add: (options) => multivrs.signIn({ ...options, addAccount: true }),
    get others() {
      return others;
    },
    switchTo: multivrs.switchAccount,
  };
}
