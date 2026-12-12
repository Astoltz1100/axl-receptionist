// All of /api, /twilio, /stripe and /healthz run here (see the redirects in netlify.toml).
import serverless from "serverless-http";
import { app } from "../../app.js";

const PREFIX = "/.netlify/functions/api";

export const handler = serverless(app, {
  request(req) {
    // Depending on how the request was routed, the path can arrive with the function's own prefix.
    if (req.url.startsWith(PREFIX)) req.url = req.url.slice(PREFIX.length) || "/";
  },
});
