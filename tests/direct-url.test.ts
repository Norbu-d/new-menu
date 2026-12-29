import { describe, it } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error a plain .mjs script, without types
import { directUrl } from "../ops/direct-url.mjs";

describe("Neon address for migrations", () => {
  it("takes -pooler out of the host and keeps everything else", () => {
    assert.equal(
      directUrl("postgresql://o:p%40w-pooler.x@ep-a-b1-pooler.c-5.eu.example.test/neondb?sslmode=require&channel_binding=require"),
      "postgresql://o:p%40w-pooler.x@ep-a-b1.c-5.eu.example.test/neondb?sslmode=require&channel_binding=require",
    );
  });
  it("leaves any other address exactly as it is", () => {
    for (const u of ["postgresql://o:p@ep-a-b1.eu.example.test/neondb?sslmode=require", "postgresql://o:p@db:5432/x-pooler.y?schema=public"]) assert.equal(directUrl(u), u);
  });
});
