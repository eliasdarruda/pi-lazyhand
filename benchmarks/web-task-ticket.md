The court booking page in this repository has three problems. The page is in public/.

1. Times are shown in the visitor's own time zone. They must be in the time zone of the court (each slot carries a `timezone`), whatever the visitor's computer is set to, and must include the short zone name, for example `Sat, Jan 9, 6:30 PM PST`.
2. After someone uses the "Indoor only" filter, the Book buttons stop working. They must work before filtering, after filtering and after the filter is cleared again. One click must send exactly one booking.
3. "Summarise my week" always fails. The page calls the OpenAI Responses API (through our proxy at /v1/responses) but builds the request the way the older Chat Completions API expects. It must ask for a reply that follows the same JSON schema, with the same limit of 200 output tokens, and show the `summary` text from the reply.

Reproduce each problem in a real browser before you change anything, and confirm each fix in the browser afterwards. Check how Luxon handles zones and how the Responses API takes a JSON schema in their current documentation, not from memory, and link the pages you used in your comment.
