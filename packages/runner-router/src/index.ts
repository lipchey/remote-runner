import type { Env } from "./config.js";
export { RouterObject } from "./router-object.js";

export default {
  async fetch(request: Request, env: Env) {
    const method = { "/heartbeat": "POST", "/admission": "GET" }[new URL(request.url).pathname];
    if (!method) return new Response("Not found", { status: 404 });
    if (request.method !== method)
      return new Response("Method not allowed", { status: 405, headers: { Allow: method } });
    return env.ROUTER.get(env.ROUTER.idFromName("ariadne")).fetch(request);
  },
  async scheduled(_controller: ScheduledController, env: Env) {
    await env.ROUTER.get(env.ROUTER.idFromName("ariadne")).fetch(
      new Request("https://router/reconcile", { method: "POST" }),
    );
  },
} satisfies ExportedHandler<Env>;
