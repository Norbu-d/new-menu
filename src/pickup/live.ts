import type { FastifyReply, FastifyRequest } from "fastify";
import { subscribe, type ShopEvent } from "../events/bus.js";
import { MAX_STREAM_MS } from "../events/sse.js";
import { AppError } from "../lib/errors.js";

/**
 * "Something changed" pings for guests' phones and the counter screen. The ping holds no data: the page
 * then fetches itself, which it also does every 15 s if this stream is not available. No query per ping.
 */
const MAX_STREAMS = 1000;
let open = 0;

export function streamPings(req: FastifyRequest, reply: FastifyReply, shopId: string, wants: (e: ShopEvent) => boolean): void {
  if (open >= MAX_STREAMS) throw new AppError("BUSY", 503, "Live updates are busy. The page still updates by itself.");
  open++;
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
  res.write("retry: 3000\n\ndata: hello\n\n"); // also covers a change made while the page was loading
  const off = subscribe(shopId, (e) => wants(e) && res.write("data: changed\n\n"));
  const beat = setInterval(() => res.write(": hb\n\n"), 20_000);
  const end = setTimeout(() => res.end(), MAX_STREAM_MS); // EventSource connects again by itself
  let closed = false;
  res.on("close", () => {
    if (closed) return;
    closed = true;
    open--;
    off();
    clearInterval(beat);
    clearTimeout(end);
  });
}
