// A pretend user store. In a real app, look the session up in your database
// or use Multivrs Auth.
export interface User {
  name: string;
  role: "member" | "admin";
}

const users: Record<string, User> = {
  member: { name: "Sam", role: "member" },
  admin: { name: "Ada", role: "admin" },
};

export function userFor(session: string | undefined): User | undefined {
  return session ? users[session] : undefined;
}
