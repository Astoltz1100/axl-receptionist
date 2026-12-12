// All of /api, /twilio, /stripe and /healthz run here.
// The Express app is written for a normal server, so each request is converted for it and back.
import serverless from "serverless-http";
import { app } from "../../app.js";

const express = serverless(app);

export default async (req) => {
  const url = new URL(req.url);
  const headers = Object.fromEntries(req.headers);
  headers["x-forwarded-proto"] ||= url.protocol.replace(":", "");
  headers.host ||= url.host;
  const body = Buffer.from(await req.arrayBuffer());
  const r = await express({
    httpMethod: req.method,
    path: url.pathname,
    queryStringParameters: Object.fromEntries(url.searchParams),
    headers,
    multiValueHeaders: {},
    body: body.length ? body.toString("base64") : null,
    isBase64Encoded: true,
    requestContext: {},
  }, {});
  const out = new Headers();
  for (const [k, v] of Object.entries(r.headers || {})) out.set(k, String(v));
  for (const [k, vs] of Object.entries(r.multiValueHeaders || {})) { out.delete(k); for (const v of vs) out.append(k, String(v)); }
  const status = r.statusCode || 200;
  const payload = status === 204 || status === 304 ? null : r.isBase64Encoded ? Buffer.from(r.body || "", "base64") : r.body;
  return new Response(payload, { status, headers: out });
};

export const config = { path: ["/api/*", "/twilio/*", "/stripe/*", "/healthz"] };
