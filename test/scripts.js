// Use the shipped page order for classic-script VM tests so adding a module only changes index.html.
const fs = require("node:fs");
const path = require("node:path");
const read = (name) => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const pageScripts = [...read("index.html").matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
const engineIndex = pageScripts.indexOf("engine.js");
if (engineIndex === -1 || pageScripts.at(-1) !== "app.js") throw new Error("Missing engine or app entry point");
const engineScripts = pageScripts.slice(0, engineIndex + 1);
const uiScripts = pageScripts.filter((s) => s.startsWith("ui/"));
const appSource = () => [...uiScripts, "app.js"].map(read).join("\n");
module.exports = { read, pageScripts, engineScripts, uiScripts, appSource };
