import WebSocket from "ws";

// A Worker opens a WebSocket with `fetch`, and so does src/lib/tts.ts. Node's
// `fetch` cannot. This one can, and does everything else as before.

export type Limits = {
  /** An answer has to begin within this time. */
  openMs: number;
  /** What sends nothing for so long is given up, unless it was told to wait. */
  idleMs: number;
  /** The other side has so long to agree that the connection ends. */
  closeMs: number;
};

const LIMITS: Limits = { openMs: 15_000, idleMs: 30_000, closeMs: 1000 };

/** The socket as Workers has it: nothing is read before `accept`. */
function toAccepted(socket: WebSocket, limits: Limits) {
  let idle: NodeJS.Timeout | undefined;
  const wait = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      socket.emit(
        "error",
        new Error(`nothing was received for ${limits.idleMs} ms`)
      );
      socket.terminate();
    }, limits.idleMs);
  };
  socket.pause();
  socket.on("message", wait);
  socket.on("close", () => clearTimeout(idle));

  return Object.assign(socket, {
    accept() {
      this.resume();
    },
    pause() {
      clearTimeout(idle);
      WebSocket.prototype.pause.call(socket);
    },
    resume() {
      if (socket.readyState === WebSocket.OPEN) {
        wait();
      }
      WebSocket.prototype.resume.call(socket);
    },
    close(code?: number, reason?: string) {
      clearTimeout(idle);
      WebSocket.prototype.resume.call(socket);
      WebSocket.prototype.close.call(socket, code, reason);
      setTimeout(() => socket.terminate(), limits.closeMs).unref();
    },
  });
}

function openWebSocket(url: string, init: RequestInit, limits: Limits) {
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((value, name) => {
    // The library makes these itself.
    if (name !== "upgrade" && name !== "sec-websocket-version") {
      headers[name] = value;
    }
  });

  return new Promise<{
    status: number;
    webSocket?: ReturnType<typeof toAccepted>;
  }>((resolve, reject) => {
    const socket = new WebSocket(url.replace(/^http/, "ws"), {
      headers,
      handshakeTimeout: limits.openMs,
      maxPayload: 4 * 1024 * 1024,
      // Audio is compressed already, and a Worker does not ask for it.
      perMessageDeflate: false,
    });
    socket.binaryType = "arraybuffer";
    socket.on("error", reject);
    socket.on("open", () =>
      resolve({ status: 101, webSocket: toAccepted(socket, limits) })
    );
    socket.on("unexpected-response", (request, response) => {
      request.destroy();
      resolve({ status: response.statusCode ?? 0 });
    });
  });
}

export function createFetch(
  original: typeof fetch,
  limits: Limits = LIMITS
): typeof fetch {
  return (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    if (new Headers(init.headers).get("upgrade") === "websocket") {
      return openWebSocket(String(input), init, limits);
    }
    return original(input as RequestInfo, {
      signal: AbortSignal.timeout(limits.idleMs),
      ...init,
    });
  }) as typeof fetch;
}
