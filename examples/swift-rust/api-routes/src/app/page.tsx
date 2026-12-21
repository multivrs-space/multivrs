export default function Home() {
  return (
    <main>
      <h1>API routes</h1>
      <p>Try these from your terminal:</p>
      <pre>
        <code>{`curl localhost:3210/api/todos
curl -X POST localhost:3210/api/todos -d '{"title":"Ship it"}'
curl -X PATCH localhost:3210/api/todos/1 -d '{"done":true}'
curl -X DELETE localhost:3210/api/todos/1
curl localhost:3210/hello.txt`}</code>
      </pre>
    </main>
  );
}
