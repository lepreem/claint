import { Hono } from "hono";
import { sql } from "./db";

const app = new Hono();

app.get("/health", async (c) => {
  try {
    await sql`select 1`;
    return c.json({ ok: true, db: "up" });
  } catch (err) {
    return c.json({ ok: false, db: "down", error: String(err) }, 503);
  }
});

export default {
  port: Number(process.env.PORT ?? 3000),
  fetch: app.fetch,
};
