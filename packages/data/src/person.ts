import { createData, type Data, type DataOptions } from "./index";

/** Whoever is signed in, as every Multivrs session says it. */
export interface Person {
  getToken(): Promise<string | null>;
  state(): {
    userId: string | null;
    sessionId: string | null;
    organization: { id: string } | null;
  };
  subscribe(listener: () => void): () => void;
}

/** One client per database, so everything on the page shares its live connection. */
const clients = new WeakMap<Person, Map<string, Data>>();

/** A database client that acts as whoever is signed in now, or as nobody. */
export function dataFor(person: Person, { url, key }: Omit<DataOptions, "token">): Data {
  const made = clients.get(person) ?? new Map<string, Data>();
  clients.set(person, made);
  const name = `${url} ${key}`;
  const known = made.get(name);
  if (known) return known;

  const data = createData({ url, key, token: () => person.getToken() });
  made.set(name, data);
  const who = () => {
    const { userId, sessionId, organization } = person.state();
    return `${userId} ${sessionId} ${organization?.id}`;
  };
  let before = who();
  person.subscribe(() => {
    const now = who();
    if (now === before) return;
    before = now;
    data.signInChanged();
  });
  return data;
}

/** On a server: a database client that acts as this person (or as nobody, when null). */
export function dataAs(
  session: { token: string } | null,
  options: Omit<DataOptions, "token">,
): Data {
  return createData({ ...options, token: () => session?.token ?? null });
}
