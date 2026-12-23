import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { RealtimeProvider, useChannel } from "../src/realtime";

test("shares who's here once for each change, though sharing changes the page", async () => {
  const window = new Window();
  Object.assign(globalThis, { document: window.document, IS_REACT_ACT_ENVIRONMENT: true, window });
  const { createRoot } = await import("react-dom/client");
  const shared: unknown[] = [];
  let open = () => {};
  const real = globalThis.WebSocket;
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 0;
    onopen = () => {};
    onmessage = (_: { data: string }) => {};
    constructor() {
      open = () => {
        this.readyState = 1;
        this.onopen();
      };
    }
    send(text: string) {
      const { channel, presence, ref, type } = JSON.parse(text);
      const tell = (data: object) => this.onmessage({ data: JSON.stringify(data) });
      const member = { id: "me", presence, user: "ada" };
      if (type === "presence") shared.push(presence);
      if (type === "join") tell({ channel, members: [member], ref, type: "joined" });
      else tell({ channel, member, ref, type: "member" });
    }
    close() {}
  } as unknown as typeof WebSocket;

  let renders = 0;
  let here: unknown[] = [];
  function Page({ typing }: { typing: boolean }) {
    const { members } = useChannel<unknown, { typing: boolean }>("room:1", {
      presence: { typing },
    });
    renders += 1;
    here = members.map(({ presence }) => presence);
    return null;
  }
  const show = (typing: boolean) => (
    <RealtimeProvider pass={async () => ({ token: "t", url: "ws://localhost" })}>
      <Page typing={typing} />
    </RealtimeProvider>
  );
  const root = createRoot(window.document.createElement("div") as unknown as Element);
  await act(async () => root.render(show(false)));
  await act(async () => open());
  expect(here).toEqual([{ typing: false }]);
  await act(async () => root.render(show(true)));
  expect(here).toEqual([{ typing: true }]);
  expect(shared).toEqual([{ typing: true }]); // the first went with joining
  expect(renders).toBeLessThan(12);
  await act(async () => root.unmount());
  globalThis.WebSocket = real;
});
