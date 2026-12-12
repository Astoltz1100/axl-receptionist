// Builds a single self-contained HTML file of the app that runs offline in the browser.
import fs from "node:fs";
import { PLANS } from "../plans.js";
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
let html = read("../public/index.html");
html = html.replace('<link rel="stylesheet" href="/styles.css" />', () => `<style>\n${read("../public/styles.css")}\n</style>`);
html = html.replace('<script type="module" src="/app.js"></script>', () =>
  `<script>\nwindow.__PLANS__ = ${JSON.stringify(PLANS)};\n${read("./mock-api.js")}\n</script>\n<script type="module">\n${read("../public/app.js").replaceAll("</script", "<\\/script")}\n</script>`);
fs.mkdirSync(new URL("./dist/", import.meta.url), { recursive: true });
fs.writeFileSync(new URL("./dist/Axl-Agency-demo.html", import.meta.url), html);
console.log("wrote demo/dist/Axl-Agency-demo.html", html.length, "bytes");
