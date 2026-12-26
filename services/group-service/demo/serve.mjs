import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("./index.html", import.meta.url));
const sdk = readFileSync(new URL("../node_modules/livekit-client/dist/livekit-client.umd.js", import.meta.url));
createServer((req, res) => {
    if (req.url !== "/" && req.url !== "/sdk.js") return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": req.url === "/" ? "text/html" : "text/javascript",
        "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY" });
    res.end(req.url === "/" ? page : sdk);
}).listen(5174, "127.0.0.1", () => console.log("Open http://127.0.0.1:5174"));
