import type {
  FrameworkGuide,
  GuideStep,
} from "@/features/dashboard/components/CodeGuide";
import {
  FRAMEWORKS,
  type GuideFramework,
  type GuideLanguage,
  LANGUAGES,
} from "../guide-frameworks";

const SCHEMA = `import { collection, defineSchema, v } from "./_generated/server";

export default defineSchema({
  messages: collection({
    room: v.string(),
    author: v.string(),
    body: v.string(),
  }).index("room"),
});`;

const WRITE = `import { mutation, query, v } from "./_generated/server";

// Pages that show this are updated each time it changes.
export const list = query({
  args: { room: v.string() },
  handler: (ctx, { room }) =>
    ctx.db.documents("messages").where("room", "eq", room).list(),
});

// All of it happens, or none of it.
export const send = mutation({
  args: { room: v.string(), body: v.string() },
  handler: (ctx, { room, body }) =>
    ctx.db.documents("messages").create({
      room,
      body,
      author: ctx.auth.require(),
    }),
});`;

const LATER = `import { internal } from "./_generated/api";
import { cron, http, onChange } from "./_generated/server";

// By the clock.
export const cleanUp = cron({
  every: { hours: 1 },
  handler: (ctx) => ctx.runMutation(internal.messages.cleanUp),
});

// When another service calls your address.
export const paid = http({
  path: "/paid",
  handler: async (ctx, request) => {
    await ctx.runMutation(internal.orders.paid, await request.json());
    return new Response("Thank you");
  },
});

// When data changes, whoever changed it.
export const welcome = onChange({
  documents: "members",
  when: ["insert"],
  handler: (ctx, { now }) =>
    ctx.mail.send({
      from: "hello@example.com",
      to: now.email,
      subject: "Welcome",
      text: "Good to have you here.",
    }),
});`;

/** The part of an app that shows a room's messages and adds to them. */
function room({
  components,
  kind,
  sdk,
  up,
}: GuideFramework): Omit<GuideStep, "label"> {
  const api = `import { api } from "${up}multivrs/_generated/api";`;
  if (kind === "react")
    return {
      file: `${components}Room.tsx`,
      code: `"use client";
import { useMutation, useQuery } from "${sdk}/data";
${api}

export function Room({ room }: { room: string }) {
  const { data } = useQuery(api.messages.list, { room });
  const send = useMutation(api.messages.send);
  return (
    <>
      {data?.map((one) => <p key={one._id}>{one.body}</p>)}
      <button onClick={() => send.run({ room, body: "Hello" })}>Say hello</button>
    </>
  );
}`,
    };
  if (kind === "vue")
    return {
      file: `${components}Room.vue`,
      code: `<script setup lang="ts">
import { useMutation, useQuery } from "${sdk}/data";
${api}

const props = defineProps<{ room: string }>();
const { data } = useQuery(api.messages.list, () => ({ room: props.room }));
const { run: send } = useMutation(api.messages.send);
</script>

<template>
  <p v-for="one in data" :key="one._id">{{ one.body }}</p>
  <button @click="send({ room, body: 'Hello' })">Say hello</button>
</template>`,
    };
  if (kind === "svelte")
    return {
      file: `${components}Room.svelte`,
      code: `<script lang="ts">
  import { useMutation, useQuery } from "${sdk}/data";
  ${api}

  let { room }: { room: string } = $props();
  const messages = useQuery(api.messages.list, () => ({ room }));
  const send = useMutation(api.messages.send);
</script>

{#each messages.data ?? [] as one (one._id)}<p>{one.body}</p>{/each}
<button onclick={() => send.run({ room, body: "Hello" })}>Say hello</button>`,
    };
  if (kind === "angular")
    return {
      file: `${components}room.ts`,
      code: `import { Component, input } from "@angular/core";
import { injectMutation, injectQuery } from "${sdk}/data";
${api}

@Component({
  selector: "app-room",
  template: \`
    @for (one of messages.data(); track one._id) { <p>{{ one.body }}</p> }
    <button (click)="send.run({ room: room(), body: 'Hello' })">Say hello</button>
  \`,
})
export class Room {
  room = input.required<string>();
  messages = injectQuery(api.messages.list, () => ({ room: this.room() }));
  send = injectMutation(api.messages.send);
}`,
    };
  return {
    file: "src/room.ts",
    code: `import { createData } from "${sdk}/data";
import { api } from "../multivrs/_generated/api";

const data = createData({
  url: process.env.MULTIVRS_DATABASE_API_URL!,
  key: process.env.MULTIVRS_DATABASE_SECRET_KEY!,
});

const messages = await data.run(api.messages.list, { room: "general" });`,
  };
}

const CALLS: Record<GuideLanguage, string> = {
  Python: `messages = data.run("messages.list", room="general")`,
  Go: `messages, err := multivrs.Run[[]Message](ctx, client.Data, "messages.list",
	multivrs.Object{"room": "general"})`,
  Ruby: `messages = data.run("messages.list", room: "general")`,
  PHP: `$messages = $data->run('messages.list', ['room' => 'general']);`,
  ".NET": `var messages = await data.RunAsync<Message[]>("messages.list", new { room = "general" });`,
  Java: `var messages = data.run("messages.list", Map.of("room", "general"), Message[].class);`,
  Rust: `let messages: Vec<Message> = data.run("messages.list", json!({ "room": "general" })).await?;`,
};

/** From an empty folder to functions an app uses, in each framework. */
export function functionGuides(url: string): FrameworkGuide[] {
  const steps = (use: Omit<GuideStep, "label">): GuideStep[] => [
    {
      label: "Start",
      file: "Terminal",
      code: `# Your app reads these two:
#   MULTIVRS_DATABASE_API_URL=${url}
#   MULTIVRS_DATABASE_SECRET_KEY=sk_data_…

bunx multivrs-db init   # makes multivrs/ with an example
bunx multivrs-db dev    # deploys each time you save`,
    },
    { label: "Schema", file: "multivrs/schema.ts", code: SCHEMA },
    { label: "Write", file: "multivrs/messages.ts", code: WRITE },
    { label: "Use", ...use },
    { label: "Automate", file: "multivrs/events.ts", code: LATER },
  ];
  return [
    ...FRAMEWORKS.map((framework) => ({
      name: framework.name,
      install: `bun add ${framework.sdk} && bun add -d @multivrs/database-cli`,
      steps: steps(room(framework)),
    })),
    ...Object.entries(LANGUAGES).map(([name, { file, install, start }]) => ({
      name,
      install,
      steps: steps({
        file,
        code: `${start}\n\n${CALLS[name as GuideLanguage]}`,
      }),
    })),
    {
      name: "HTTP",
      steps: steps({
        file: "Terminal",
        code: `curl "${url}/v1/functions/messages.list" \\
  -H "x-api-key: pk_data_…" \\
  -H "content-type: application/json" \\
  -d '{"room":"general"}'`,
      }),
    },
  ];
}
