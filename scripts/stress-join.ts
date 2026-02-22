import { performance } from "node:perf_hooks";

import { io, type Socket } from "socket.io-client";

interface QuestionPushPayload {
  questionId: string;
  options?: string[];
}

interface CliOptions {
  serverUrl: string;
  pin: string;
  clients: number;
  nicknamePrefix: string;
  joinTimeoutMs: number;
  holdMs: number;
  submitOnQuestion: boolean;
  transport: "websocket" | "polling" | "both";
}

interface JoinResult {
  nickname: string;
  ok: boolean;
  latencyMs: number;
  message?: string;
}

function readArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const inline = process.argv.find((item) => item.startsWith(prefix));
  if (inline) {
    return inline.slice(prefix.length);
  }

  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0) {
    return process.argv[idx + 1];
  }

  return undefined;
}

function parseBool(name: string, defaultValue: boolean): boolean {
  const raw = readArg(name);
  if (!raw) {
    return defaultValue;
  }

  return ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());
}

function parseIntArg(name: string, defaultValue: number): number {
  const raw = readArg(name);
  if (!raw) {
    return defaultValue;
  }

  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || !Number.isInteger(value)) {
    throw new Error(`--${name} must be a positive integer`);
  }

  return value;
}

function parseOptions(): CliOptions {
  const serverUrl = (readArg("url") ?? "http://localhost:3000").trim();
  const pin = (readArg("pin") ?? "").trim();
  const clients = parseIntArg("clients", 50);
  const nicknamePrefix = (readArg("prefix") ?? "stress_user_").trim();
  const joinTimeoutMs = parseIntArg("join-timeout-ms", 8000);
  const holdMs = parseIntArg("hold-ms", 15000);
  const submitOnQuestion = parseBool("submit-on-question", true);
  const transportRaw = (readArg("transport") ?? "websocket").trim().toLowerCase();
  const transport =
    transportRaw === "both" || transportRaw === "polling" || transportRaw === "websocket"
      ? transportRaw
      : "websocket";

  if (!pin) {
    throw new Error("PIN required. Use --pin=123456");
  }

  return {
    serverUrl,
    pin,
    clients,
    nicknamePrefix,
    joinTimeoutMs,
    holdMs,
    submitOnQuestion,
    transport,
  };
}

function percentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const index = Math.min(sortedValues.length - 1, Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1));
  return sortedValues[index];
}

async function runClient(index: number, options: CliOptions): Promise<{ result: JoinResult; socket: Socket | null }> {
  const nickname = `${options.nicknamePrefix}${index + 1}`;
  const startedAt = performance.now();

  return new Promise((resolve) => {
    const socket = io(options.serverUrl, {
      transports:
        options.transport === "both"
          ? ["websocket", "polling"]
          : options.transport === "polling"
            ? ["polling"]
            : ["websocket"],
      reconnection: false,
      timeout: options.joinTimeoutMs,
    });

    const timeout = setTimeout(() => {
      socket.disconnect();
      resolve({
        result: {
          nickname,
          ok: false,
          latencyMs: Math.round(performance.now() - startedAt),
          message: "join timeout",
        },
        socket: null,
      });
    }, options.joinTimeoutMs + 500);

    socket.on("connect_error", (error: Error) => {
      clearTimeout(timeout);
      socket.disconnect();
      resolve({
        result: {
          nickname,
          ok: false,
          latencyMs: Math.round(performance.now() - startedAt),
          message: `connect_error: ${error.message}`,
        },
        socket: null,
      });
    });

    socket.on("connect", () => {
      socket.emit(
        "player:join",
        {
          pin: options.pin,
          nickname,
        },
        (ack: { ok: boolean; message?: string }) => {
          clearTimeout(timeout);
          const latencyMs = Math.round(performance.now() - startedAt);

          if (!ack?.ok) {
            socket.disconnect();
            resolve({
              result: {
                nickname,
                ok: false,
                latencyMs,
                message: ack?.message ?? "join failed",
              },
              socket: null,
            });
            return;
          }

          if (options.submitOnQuestion) {
            socket.on("question:push", (payload: QuestionPushPayload) => {
              const optionCount = Array.isArray(payload.options) && payload.options.length > 0 ? payload.options.length : 2;
              const selectedIndex = Math.floor(Math.random() * optionCount);

              socket.emit(
                "answer:submit",
                {
                  pin: options.pin,
                  questionId: payload.questionId,
                  selectedIndex,
                },
                () => undefined
              );
            });
          }

          resolve({
            result: {
              nickname,
              ok: true,
              latencyMs,
            },
            socket,
          });
        }
      );
    });
  });
}

async function preflightCheck(options: CliOptions): Promise<void> {
  const base = options.serverUrl.replace(/\/+$/, "");
  const healthUrl = `${base}/api/health`;
  const socketProbeUrl = `${base}/socket.io/?EIO=4&transport=polling`;

  try {
    const health = await fetch(healthUrl);
    if (!health.ok) {
      throw new Error(`health status ${health.status}`);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Server reachable emas (${healthUrl}). Avval serverni ishga tushiring. Details: ${reason}`
    );
  }

  try {
    const socketProbe = await fetch(socketProbeUrl);
    if (!socketProbe.ok) {
      throw new Error(`socket probe status ${socketProbe.status}`);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Socket endpoint ishlamayapti (${socketProbeUrl}). "npm run dev" bilan custom serverni yoqing. Details: ${reason}`
    );
  }
}

async function main() {
  const options = parseOptions();
  console.log("Stress test started");
  console.log(JSON.stringify(options, null, 2));

  await preflightCheck(options);

  const startedAt = performance.now();
  const responses = await Promise.all(
    Array.from({ length: options.clients }, (_, i) => runClient(i, options))
  );

  const ok = responses.filter((item) => item.result.ok);
  const failed = responses.filter((item) => !item.result.ok);
  const latencies = ok.map((item) => item.result.latencyMs).sort((a, b) => a - b);
  const avgLatency = latencies.length > 0 ? Math.round(latencies.reduce((sum, value) => sum + value, 0) / latencies.length) : 0;

  console.log("");
  console.log("Join summary");
  console.log(`- clients: ${options.clients}`);
  console.log(`- success: ${ok.length}`);
  console.log(`- failed: ${failed.length}`);
  console.log(`- avg latency: ${avgLatency} ms`);
  console.log(`- p95 latency: ${percentile(latencies, 95)} ms`);
  console.log(`- p99 latency: ${percentile(latencies, 99)} ms`);

  if (failed.length > 0) {
    console.log("");
    console.log("Failures");
    failed.slice(0, 15).forEach((item) => {
      console.log(`- ${item.result.nickname}: ${item.result.message ?? "unknown error"}`);
    });
  }

  console.log("");
  console.log(`Holding sockets for ${options.holdMs} ms to observe stability...`);
  await new Promise((resolve) => setTimeout(resolve, options.holdMs));

  responses.forEach((item) => {
    item.socket?.disconnect();
  });

  const durationMs = Math.round(performance.now() - startedAt);
  const successRate = options.clients > 0 ? (ok.length / options.clients) * 100 : 0;
  console.log(`Completed in ${durationMs} ms. Success rate: ${successRate.toFixed(1)}%`);

  if (successRate < 95) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Stress test failed: ${message}`);
  process.exit(1);
});
