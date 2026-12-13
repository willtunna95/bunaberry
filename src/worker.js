// Coming-soon Worker: static site from public/ plus the mailing-list signup.
import { subscribe } from "./subscribe.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/subscribe" && request.method === "POST") return subscribe(request, env);
    if (url.pathname.startsWith("/api/")) return new Response("Not found", { status: 404 });
    return env.ASSETS.fetch(request);
  },
};
