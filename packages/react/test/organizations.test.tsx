import { describe, expect, test } from "bun:test";
import type { ActiveOrganization } from "@multivrs/auth";
import { renderToString } from "react-dom/server";
import { ActingBanner, MultivrsProvider, Protect, useAuth } from "../src";
import { Domains, Teams } from "../src/organization-groups";
import { roleName } from "../src/organization-switcher";
import { joinFromLink } from "../src/organizations";
import type { SessionSource, SessionState } from "../src/session";

const org: ActiveOrganization = {
  id: "org_1",
  slug: "acme",
  role: "finance",
  permissions: ["invoices:write"],
};
const page = (organization: ActiveOrganization | null, children: React.ReactNode) =>
  renderToString(
    <MultivrsProvider initialSession={{ userId: "user_1", sessionId: "sess_1", organization }}>
      {children}
    </MultivrsProvider>,
  );

describe("what a role allows", () => {
  const may = (props: { role?: string; permission?: string }, at = org as typeof org | null) =>
    page(at, <Protect {...props}>in</Protect>) === "in";

  test("Protect", () => {
    expect(may({ permission: "invoices:write" })).toBe(true);
    expect(may({ permission: "invoices:read" })).toBe(false);
    expect(may({ role: "finance" })).toBe(true);
    expect(may({ role: "admin" })).toBe(false);
    expect(may({ role: "finance", permission: "invoices:read" })).toBe(false);
    // Working in none of them allows nothing.
    expect(may({ permission: "invoices:write" }, null)).toBe(false);
    expect(may({}, null)).toBe(true);
  });

  test("useAuth", () => {
    const Says = () => {
      const { orgId, orgRole, has } = useAuth();
      return `${orgId} ${orgRole} ${has({ permission: "invoices:write" })}`;
    };
    expect(page(org, <Says />)).toBe("org_1 finance true");
    expect(page(null, <Says />)).toBe("null null false");
  });

  test("role names", () => {
    const t = (english: string) => `t(${english})`;
    expect(roleName("admin", t)).toBe("t(Admin)");
    expect(roleName("lead", t, [{ key: "lead", name: "Team lead" }])).toBe("Team lead");
    expect(roleName("team-lead", t)).toBe("Team lead");
    expect(roleName("member", t, [{ key: "member", name: "Guest" }])).toBe("Guest");
  });
});

describe("teams, domains and signing in as someone", () => {
  const part = {
    t: ((words: string) => words) as never,
    busy: false,
    open: null,
    toggle: () => {},
    change: async () => {},
  };

  test("Protect asks for a team", () => {
    const at = { ...org, teams: ["design"] };
    expect(page(at, <Protect team="design">in</Protect>)).toBe("in");
    expect(page(at, <Protect team="support">in</Protect>)).toBe("");
    expect(page(org, <Protect team="design">in</Protect>)).toBe("");
  });

  test("the banner shows only while someone is acting", () => {
    const at = (actor?: string) =>
      renderToString(
        <MultivrsProvider
          initialSession={{ userId: "user_1", sessionId: "s", organization: null, actor }}
        >
          <ActingBanner />
        </MultivrsProvider>,
      );
    expect(at()).toBe("");
    expect(at("ada@agency.example")).toContain("ada@agency.example, you");
  });

  test("only people who manage can change teams", () => {
    const teams = [{ id: "team_1", slug: "design", name: "Design", members: 2 }];
    const show = (manages: boolean) =>
      renderToString(<Teams {...part} manages={manages} members={[]} more={false} teams={teams} />);
    expect(show(false)).toContain("Design");
    expect(show(true).match(/<button/g)?.length ?? 0).toBeGreaterThan(
      show(false).match(/<button/g)?.length ?? 0,
    );
  });

  test("a domain shows its record until it's proved", () => {
    const one = { id: "odom_1", domain: "acme.com", mode: "join", role: "member" } as const;
    const show = (proved: boolean) =>
      renderToString(
        <Domains
          {...part}
          domains={[
            {
              ...one,
              verified_at: proved ? "2026-12-01T00:00:00Z" : null,
              record: proved
                ? null
                : { type: "TXT", name: "_multivrs.acme.com", value: "multivrs-verify=x" },
            },
          ]}
          mayGive={() => true}
          open="odom_1"
          options={null}
          roleName={(key) => key}
        />,
      );
    expect(show(false)).toContain("acme.com");
    expect(show(true)).not.toContain("multivrs-verify");
  });
});

describe("an emailed invitation", () => {
  const visit = (address: string, answer: () => Promise<unknown>) => {
    const kept = new Map<string, string>();
    const calls: string[] = [];
    const listeners = new Set<() => void>();
    let state = { isSignedIn: false, isGuest: false } as SessionState;
    Object.assign(globalThis, {
      window: Object.assign(new EventTarget(), {
        location: { href: address },
        sessionStorage: {
          getItem: (key: string) => kept.get(key) ?? null,
          setItem: (key: string, value: string) => kept.set(key, value),
          removeItem: (key: string) => kept.delete(key),
        },
      }),
    });
    const source = {
      state: () => state,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      account(path: string, body: Record<string, unknown>) {
        calls.push(`${path} ${body.token}`);
        return answer();
      },
      update: async () => void calls.push("update"),
    } as unknown as SessionSource;
    const stop = joinFromLink(source);
    return {
      calls,
      kept,
      async signIn(isGuest = false, userId = "user_1") {
        state = { ...state, isSignedIn: true, isGuest, userId };
        for (const listener of listeners) listener();
        await new Promise((resolve) => setTimeout(resolve, 5));
      },
      done() {
        stop();
        Reflect.deleteProperty(globalThis, "window");
      },
    };
  };
  const link = "https://acme.example/sign-up?invite=oi_abc";
  const joined = ["/organizations/answer oi_abc", "update"];

  test("joins once they've signed in", async () => {
    const at = visit(link, async () => ({}));
    expect(at.calls).toEqual([]);
    await at.signIn(true);
    expect(at.calls).toEqual([]);
    await at.signIn();
    await at.signIn();
    expect(at.calls).toEqual(joined);
    expect(at.kept.size).toBe(0);
    at.done();
  });

  test("one that's over is let go, and one we couldn't ask about is kept", async () => {
    const over = visit(link, () => Promise.reject({ status: 400 }));
    await over.signIn();
    expect(over.calls).toEqual(joined);
    expect(over.kept.size).toBe(0);
    over.done();
    const offline = visit(link, () => Promise.reject(new TypeError("offline")));
    await offline.signIn();
    expect(offline.kept.size).toBe(1);
    offline.done();
  });

  test("someone else's waits for them, and is asked about once", async () => {
    let mine = false;
    const at = visit(link, () =>
      mine ? Promise.resolve({}) : Promise.reject({ status: 400, code: "invitation_not_yours" }),
    );
    await at.signIn(false, "user_wrong");
    await at.signIn(false, "user_wrong");
    expect(at.calls).toEqual(["/organizations/answer oi_abc"]);
    expect(at.kept.size).toBe(1);
    mine = true;
    await at.signIn(false, "user_right");
    expect(at.calls).toEqual(["/organizations/answer oi_abc", ...joined]);
    expect(at.kept.size).toBe(0);
    at.done();
  });

  test("leaves the app's own invitations alone", async () => {
    const at = visit("https://acme.example/?invite=theirs", async () => ({}));
    await at.signIn();
    expect(at.calls).toEqual([]);
    at.done();
  });
});
