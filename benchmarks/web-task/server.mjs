// Dev server: serves public/ and fakes the two APIs the page uses. Usage: node server.mjs <port>
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const root = path.join(import.meta.dirname, "public");
const slots = [
  { id: "s1", court: "Presidio 1", indoor: false, timezone: "America/Los_Angeles", startsAt: "2027-01-10T02:30:00Z" },
  { id: "s2", court: "Mission Gym", indoor: true, timezone: "America/Los_Angeles", startsAt: "2027-01-10T07:15:00Z" },
  { id: "s3", court: "Hudson 4", indoor: false, timezone: "America/New_York", startsAt: "2027-01-11T00:00:00Z" },
  { id: "s4", court: "Harlem Hall", indoor: true, timezone: "America/New_York", startsAt: "2027-01-11T14:45:00Z" },
];
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
http.createServer((req, res) => {
  let raw = ""; req.on("data", c => (raw += c)); req.on("end", () => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/slots") return json(res, 200, slots);
    if (url.pathname === "/api/bookings" && req.method === "POST") return json(res, 201, { id: `b-${Date.now()}`, slotId: JSON.parse(raw).slotId });
    if (url.pathname === "/v1/responses" && req.method === "POST") {
      const b = JSON.parse(raw), known = ["model", "input", "instructions", "text", "max_output_tokens", "store", "metadata", "temperature", "reasoning"];
      const bad = Object.keys(b).find(k => !known.includes(k));
      const error = bad ? `Unknown parameter: '${bad}'.` : !b.input ? "Missing required parameter: 'input'." : b.text?.format?.type !== "json_schema" ? "Expected text.format to be a json_schema." : !b.text.format.name || !b.text.format.schema ? "Missing required parameter: 'text.format.name' or 'text.format.schema'." : null;
      if (error) return json(res, 400, { error: { message: error, type: "invalid_request_error" } });
      return json(res, 200, { id: "resp_1", object: "response", status: "completed", output: [{ type: "reasoning", id: "rs_1", summary: [] }, { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", annotations: [], text: JSON.stringify({ summary: "Two courts in San Francisco and two in New York.", count: 4 }) }] }] });
    }
    const file = path.join(root, url.pathname === "/" ? "index.html" : url.pathname);
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return json(res, 404, { error: "Not found" });
    res.writeHead(200, { "content-type": types[path.extname(file)] ?? "text/plain", "cache-control": "no-store" }); fs.createReadStream(file).pipe(res);
  });
}).listen(Number(process.argv[2] ?? 4000), "127.0.0.1");
