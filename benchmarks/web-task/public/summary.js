const schema = {
  type: "object",
  properties: { summary: { type: "string" }, count: { type: "integer" } },
  required: ["summary", "count"],
  additionalProperties: false,
};

export async function summarise(slots) {
  const response = await fetch("/v1/responses", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "gpt-6.2-sol",
      messages: [
        { role: "system", content: "Summarise the court slots in one sentence." },
        { role: "user", content: JSON.stringify(slots) },
      ],
      response_format: { type: "json_schema", json_schema: { name: "week_summary", strict: true, schema } },
      max_tokens: 200,
    }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error.message);
  return JSON.parse(body.choices[0].message.content).summary;
}
