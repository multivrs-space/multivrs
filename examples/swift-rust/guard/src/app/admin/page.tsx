"use bun";
"use guard";

export default function AdminPage() {
  return (
    <main>
      <h1>Admin</h1>
      <p>Only admins get this far. Members see a 403.</p>
    </main>
  );
}
