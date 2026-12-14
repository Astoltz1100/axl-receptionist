// Run Axl Agency on your own computer: npm start, then open http://localhost:3000
// (On Netlify this file isn't used: netlify/functions/ runs app.js instead.)
import "dotenv/config";
import express from "express";
import { app, runScheduledJobs, isDemoMode } from "./app.js";

app.use(express.static("public"));
app.get(/.*/, (req, res) => res.sendFile("index.html", { root: "public" }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Axl Agency running on http://localhost:${PORT}`);
  if (isDemoMode()) console.log("Demo mode: no ANTHROPIC_API_KEY set, using the scripted demo agent.");
});

// Same background work Netlify runs every 10 minutes.
setInterval(() => runScheduledJobs(Date.now() + 5 * 60 * 1000).catch((e) => console.error("jobs", e.message)), 10 * 60 * 1000).unref();
