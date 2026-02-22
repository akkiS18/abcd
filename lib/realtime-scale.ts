import type { Server as SocketIOServer } from "socket.io";

interface RedisRuntimeClient {
  connect: () => Promise<void>;
  duplicate: () => RedisRuntimeClient;
}

type RedisModule = {
  createClient: (params: { url: string }) => RedisRuntimeClient;
};

type RedisAdapterModule = {
  createAdapter: (pubClient: RedisRuntimeClient, subClient: RedisRuntimeClient) => unknown;
};

export async function configureRedisAdapter(
  io: SocketIOServer
): Promise<{ enabled: boolean; message: string }> {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) {
    return {
      enabled: false,
      message: "REDIS_URL not set. Running with in-memory adapter.",
    };
  }

  try {
    const redisModule = (await import("redis")) as RedisModule;
    const adapterModule = (await import("@socket.io/redis-adapter")) as RedisAdapterModule;

    const pubClient = redisModule.createClient({ url: redisUrl });
    const subClient = pubClient.duplicate();

    await pubClient.connect();
    await subClient.connect();

    io.adapter(adapterModule.createAdapter(pubClient, subClient) as never);

    return {
      enabled: true,
      message: "Redis adapter enabled.",
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    return {
      enabled: false,
      message: `Redis adapter disabled. ${reason}`,
    };
  }
}
