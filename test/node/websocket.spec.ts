import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";

import { createAudioStream } from "../../src/lib/tts";
import { createFetch } from "../../src/node/websocket";

// These run against a server on this computer, which speaks as Edge's does.

const servers: WebSocketServer[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.clients.forEach((client) => client.terminate());
    server.close();
  }
});

const audio = (bytes: Uint8Array) => {
  const headers = Buffer.from("Path:audio\r\nContent-Type:audio/mpeg\r\n");
  const length = Buffer.from([headers.length >> 8, headers.length & 255]);
  return Buffer.concat([length, headers, bytes]);
};
const END = "X-RequestId:1\r\nPath:turn.end\r\n\r\n{}";

/** Starts a server that does `speak` for each client that has said its text. */
async function start(
  speak: (client: WebSocket, texts: string[]) => unknown,
  status?: number
) {
  const requests: IncomingMessage[] = [];
  const server = new WebSocketServer({
    port: 0,
    host: "127.0.0.1",
    verifyClient: (_info, done) =>
      done(status === undefined, status, "Forbidden"),
  });
  servers.push(server);
  server.on("connection", (client, request) => {
    requests.push(request);
    const texts: string[] = [];
    client.on("message", (data) => {
      texts.push(String(data));
      if (texts.length === 2) {
        void speak(client, texts);
      }
    });
  });
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const nodeFetch = createFetch(fetch, {
    openMs: 1000,
    idleMs: 300,
    closeMs: 200,
  });
  const synthesize = (text = "hello") =>
    createAudioStream(
      { text },
      {
        crypto,
        fetch: (url, init) =>
          nodeFetch(
            String(url).replace(/^https:\/\/[^/]+/, `http://127.0.0.1:${port}`),
            init
          ),
      }
    );
  return { requests, synthesize, server };
}

describe("a synthesis", () => {
  it("asks as the Worker does, and passes the audio on part by part", async () => {
    let proceed = () => {};
    let said: string[] = [];
    const { requests, synthesize } = await start(async (client, texts) => {
      said = texts;
      client.send("Path:turn.start\r\n\r\n{}");
      client.send(audio(new Uint8Array([1, 2])));
      await new Promise<void>((resolve) => {
        proceed = resolve;
      });
      client.send(audio(new Uint8Array([3])));
      client.send(END);
    });
    const reader = (await synthesize("one < two")).getReader();

    expect((await reader.read()).value).toEqual(new Uint8Array([1, 2]));
    proceed();
    expect((await reader.read()).value).toEqual(new Uint8Array([3]));
    expect((await reader.read()).done).toBe(true);

    expect(said[0]).toContain("Path:speech.config");
    expect(said[1]).toContain("one &lt; two");
    expect(requests[0].url).toMatch(/^\/consumer\/.*&Sec-MS-GEC-Version=2-/);
    expect(requests[0].headers).toMatchObject({
      "accept-encoding": "gzip, deflate, br, zstd",
      "accept-language": "en-US,en;q=0.9",
      cookie: expect.stringMatching(/^muid=[0-9A-F]{32};$/),
      pragma: "no-cache",
      "sec-websocket-version": "13",
      upgrade: "websocket",
      "user-agent": expect.stringContaining(" Edg/"),
    });
    expect(requests[0].headers).not.toHaveProperty("sec-websocket-extensions");
  });

  it("tells with which status it was refused", async () => {
    const { synthesize } = await start(() => {}, 403);
    await expect(synthesize()).rejects.toThrow(
      "WebSocket upgrade failed with status 403"
    );
  });

  it("does not keep the connection on which it was refused", async () => {
    const closed = vi.fn();
    const server = createServer().on("upgrade", (_request, socket) => {
      socket.on("end", closed).on("error", closed).resume();
      socket.write("HTTP/1.1 403 Forbidden\r\nContent-Length: 1000\r\n\r\nno");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const response = await createFetch(fetch)(`http://127.0.0.1:${port}/`, {
      headers: { Upgrade: "websocket" },
    });

    expect(response.status).toBe(403);
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    server.close();
  });

  it("fails when nobody is there", async () => {
    const { synthesize, server } = await start(() => {});
    server.close();
    await expect(synthesize()).rejects.toThrow("ECONNREFUSED");
  });

  it("ends the connection when the client has gone", async () => {
    const closed = vi.fn();
    const { synthesize } = await start((client) => {
      client.on("close", closed);
      client.send(audio(new Uint8Array(10)));
    });
    const reader = (await synthesize()).getReader();
    await reader.read();
    await reader.cancel();
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  });

  it("has the other side wait for a client that reads slowly", async () => {
    let sent = 0;
    const part = new Uint8Array(50_000);
    const { synthesize } = await start(async (client) => {
      for (; sent < 2000; sent += 1) {
        await new Promise((resolve) => client.send(audio(part), resolve));
      }
      client.send(END);
    });
    const reader = (await synthesize()).getReader();
    await reader.read();
    // Longer than it may be silent: it is not, but was told to wait.
    await sleep(600);
    expect(sent).toBeLessThan(1000);

    let size = part.length;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.length;
    }
    expect(size).toBe(2000 * part.length);
  });

  it("may take longer than it may be silent", async () => {
    const { synthesize } = await start(async (client) => {
      for (let part = 1; part <= 5; part += 1) {
        client.send(audio(new Uint8Array([part])));
        await sleep(120);
      }
      client.send(END);
    });
    const sound = await new Response(await synthesize()).arrayBuffer();
    expect([...new Uint8Array(sound)]).toEqual([1, 2, 3, 4, 5]);
  });

  it("may take as long before its first sound", async () => {
    const { synthesize } = await start(async (client) => {
      for (let part = 1; part <= 5; part += 1) {
        client.send("Path:audio.metadata\r\n\r\n{}");
        await sleep(120);
      }
      client.send(audio(new Uint8Array([1])));
      client.send(END);
    });
    const sound = await new Response(await synthesize()).arrayBuffer();
    expect([...new Uint8Array(sound)]).toEqual([1]);
  });

  // The first part goes to who waits for it. With more of them, the other side is told to wait in between.
  it.each([1, 3])(
    "breaks off when nothing comes any more after %i parts",
    async (parts) => {
      const closed = vi.fn();
      const { synthesize } = await start((client) => {
        client.on("close", closed);
        for (let part = 1; part <= parts; part += 1) {
          client.send(audio(new Uint8Array(10)));
        }
      });
      const reader = (await synthesize()).getReader();
      for (let part = 1; part <= parts; part += 1) {
        await reader.read();
      }
      await expect(reader.read()).rejects.toThrow(
        "nothing was received for 300"
      );
      await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    }
  );

  it("ends soon after its last word, whatever the other side does", async () => {
    const { synthesize } = await start((client) => {
      client.send(audio(new Uint8Array(10)));
      client.send(END);
      client.pause(); // and so never agrees to end the connection
    });
    const reader = (await synthesize()).getReader();
    await reader.read();
    const startedAt = Date.now();
    expect((await reader.read()).done).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(290);
  });
});

it("keeps what comes before the socket is accepted", async () => {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  servers.push(server);
  server.on("connection", (client) => client.send("early"));
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const { webSocket } = (await createFetch(fetch)(`http://127.0.0.1:${port}/`, {
    headers: { Upgrade: "websocket" },
  })) as unknown as { webSocket: WebSocket & { accept: () => void } };
  await sleep(50);

  const heard = vi.fn();
  webSocket.addEventListener("message", ({ data }) => heard(data));
  webSocket.accept();
  await vi.waitFor(() => expect(heard).toHaveBeenCalledWith("early"));
});

it("leaves every other request to fetch", async () => {
  const original = vi.fn(async () => new Response("ok"));
  const nodeFetch = createFetch(original as unknown as typeof fetch);
  const response = await nodeFetch("https://a.test/", {
    headers: { Accept: "*/*" },
  });

  expect(await response.text()).toBe("ok");
  expect(original).toHaveBeenCalledExactlyOnceWith("https://a.test/", {
    headers: { Accept: "*/*" },
    signal: expect.any(AbortSignal),
  });
});
