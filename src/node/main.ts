import worker from "../index";
import { errorResponse } from "../lib/http";
import { logAsJson, logStrayErrors } from "./log";
import { createService } from "./serve";
import { createFetch } from "./websocket";

// The Worker on Node. It stores nothing and needs no secret.

// What is left of the 10 seconds between SIGTERM and SIGKILL goes to ending
// what was cut off.
const GRACE_MS = 7000;
const MEGABYTE = 1024 * 1024;

logAsJson();
logStrayErrors();
globalThis.fetch = createFetch(globalThis.fetch);

const port = Number(process.env.PORT) || 3000;
const service = createService({
  fetch: (request, context) =>
    worker.fetch(request, {} as Env, context as ExecutionContext),
  refuse: (status, message) =>
    errorResponse(
      status,
      status < 500 ? "INVALID_REQUEST" : "INTERNAL_ERROR",
      message
    ),
  origin: `http://localhost:${port}`,
  mostRequests: 48,
  // Apps send whole articles. This much takes half a day to listen to.
  mostBodyBytes: MEGABYTE,
  mostOpenBodyBytes: 8 * MEGABYTE,
  receiveMs: 60_000,
  idleMs: 120_000,
});
service.server.listen(port, () => console.info(`listening on port ${port}`));

const stop = (signal: string) => {
  console.info(`stopping on ${signal}`);
  setTimeout(() => process.exit(0), GRACE_MS + 1500).unref();
  void service.stop(GRACE_MS).then(() => process.exit(0));
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
