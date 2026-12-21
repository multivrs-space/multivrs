export default function Home() {
  return (
    <main>
      <h1>Guards</h1>
      <p>
        <strong>Account</strong> needs any signed-in user. <strong>Admin</strong> also needs the
        admin role. Try both signed out, as a member and as an admin.
      </p>
    </main>
  );
}
