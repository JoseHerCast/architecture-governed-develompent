// Deterministic OpenAI-compatible provider for host tests. Never contacts a real model.
// Replies are scripted per model id; title-generation requests are answered without consuming the script.
import http from "node:http";

export function startLoopback(script, { headers = {} } = {}) {
  const requests = [];
  const cursor = {};
  const server = http.createServer((req, res) => {
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end("{}");
    }
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      const last = body.messages?.at(-1);
      const isTitle = typeof last?.content === "string" && last.content.includes("Reply with only the title");
      requests.push({ model: body.model, isTitle, body });
      let reply = { content: "Title" };
      if (!isTitle) {
        const list = script[body.model] ?? [{ content: "OK" }];
        const i = (cursor[body.model] = (cursor[body.model] ?? -1) + 1);
        reply = list[Math.min(i, list.length - 1)];
      }
      if (reply.status) {
        // A provider error, e.g. { status: 429, error: "You have reached your usage limit" } (quota exhausted).
        res.writeHead(reply.status, { "content-type": "application/json", "retry-after": "3600", connection: "close", ...headers });
        return res.end(JSON.stringify({ error: { message: reply.error ?? "error", type: "rate_limit_error", code: "rate_limit_exceeded" } }));
      }
      res.writeHead(200, { "content-type": "text/event-stream", connection: "close", ...headers });
      const base = { id: "loopback", object: "chat.completion.chunk", created: 1, model: body.model };
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant", ...reply }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: reply.tool_calls ? "tool_calls" : "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${server.address().port}`, requests, close: () => new Promise((r) => server.close(r)) }));
  });
}

let callId = 0;
export function toolCall(name, args) {
  callId++;
  return { tool_calls: [{ index: 0, id: `call-${callId}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] };
}
