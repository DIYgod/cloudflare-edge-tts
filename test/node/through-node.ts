import { once } from "node:events";
import { request as sendHttp, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

import { vi } from "vitest";

import { createService, type Context } from "../../src/node/serve";

// Every request that a test of the Worker makes goes over HTTP to the service
// as it is on Node.
vi.mock("../../src/index", async (importOriginal) => {
  const { default: worker } =
    await importOriginal<typeof import("../../src/index")>();

  return {
    default: {
      async fetch(request: Request, env: Env, context: Context) {
        const { server, stop } = createService({
          fetch: (received) =>
            worker.fetch(received, env, context as ExecutionContext),
          refuse: (status) => new Response(null, { status }),
          origin: new URL(request.url).origin,
          mostRequests: 1,
          mostBodyBytes: 1000,
          mostOpenBodyBytes: 1000,
          receiveMs: 5000,
          idleMs: 5000,
        });
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        try {
          const { pathname, search } = new URL(request.url);
          const headers: Record<string, string> = {};
          request.headers.forEach((value, name) => {
            headers[name] = value;
          });
          const sent = sendHttp({
            port: (server.address() as AddressInfo).port,
            host: "127.0.0.1",
            agent: false,
            method: request.method,
            path: pathname + search,
            headers,
          });
          sent.end(Buffer.from(await request.arrayBuffer()));
          const [received] = (await once(sent, "response")) as [
            IncomingMessage,
          ];
          const chunks: Buffer[] = [];
          for await (const chunk of received) {
            chunks.push(chunk as Buffer);
          }
          return new Response(
            received.statusCode === 204 ? null : Buffer.concat(chunks),
            {
              status: received.statusCode,
              headers: received.headers as Record<string, string>,
            }
          );
        } finally {
          await stop(1000);
        }
      },
    },
  };
});
