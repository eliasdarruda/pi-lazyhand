# pi-barehand

Changes how [pi](https://pi.dev) works, for every session:

- The model gets a shell and a short prompt in place of pi's file tools and guides, and decides the rest itself. Tools from other extensions stay.
- It sees a usage meter after each turn. When it starts another `pi` from the shell, that run counts toward its parent.
- MCP servers are files, found and started only when needed.
- On a ChatGPT login, long sessions are compacted the way Codex does it.

It suits frontier models. Smaller ones may do better with pi's own prompt and tools: run `pi -ne` for a session without any extensions.

```bash
pi install ~/workspace/pi-barehand    # once

pi
pi -p "make the failing test pass"
BAREHAND_BUDGET_USD=5 BAREHAND_ENFORCE=1 pi
```

Your own choices win: `--tools` leaves the tools as you name them, and `--system-prompt` or a `SYSTEM.md` replaces the prompt.

After each turn the model sees a line like this. `/meter` shows you the same one.

```text
[meter] turn 7 · context 41.2k/200.0k · 233.0k tokens, 81% cached · $0.62 · 2 nested runs, own share $0.41 · $4.38 left · 3m10s
```

## MCP servers as files

mcpfs replaces pi's own MCP support. It reads the same `mcp.json`, so `pi mcp add`, `pi mcp remove` and `pi mcp login` work as before. The prompt only names the servers. Their tools are files the model looks up from the shell:

```text
$MCPFS/search <words>             find tools on every server
$MCPFS/<server>/connect           start a server and list its tools
$MCPFS/<server>/tools/<tool>      run a tool; --help or cat shows how
$MCPFS/<server>/resources [uri]   list or read resources
```

```bash
$MCPFS/github/tools/search_issues --query "login bug" --limit 5 | grep open
```

- A server starts the first time it is used and stops with the session. Its tool list is cached in `~/.pi/agent/mcpfs`, so later sessions can browse and search it without starting it. The first `search` starts every server that has no cached list.
- `/mcp` shows which servers are running. If one needs a sign-in, run `pi mcp login <server>` in a terminal.
- `"exposure": "hidden"` and `"toolExposure": { "delete_*": "hidden" }` still keep tools away from the model. Other `exposure` values make no difference here.
- `--no-mcp` turns it off for one run. To go back to pi's own MCP support, disable `src/mcpfs/index.ts` in `pi config`.

## Compaction

When a session on an `openai-codex` model gets long, or you run `/compact`, two things are saved:

- **OpenAI's checkpoint**, which is encrypted. Only the model that made it can read it, and it gets this one.
- **pi's text summary.** Every other model gets this one, so you can switch models at any time and switch back.

If OpenAI's compaction fails, the summary is used by itself and a notice says so. `/compact <instructions>` always uses pi's own compaction, because OpenAI's takes no instructions. Both requests count on the meter.

pi decides when to compact. `setup/settings.json` sets that to about 245k tokens for GPT-6.2 Sol and GPT-6.3 Astra, because requests above 272k are priced higher. To go back to pi's own compaction, disable `src/compaction/index.ts` in `pi config`.

## Set up a new machine

```bash
npm install -g @earendil-works/pi-coding-agent@1.12.0
git clone git@github.com:eliasdarruda/pi-barehand.git ~/workspace/pi-barehand
cd ~/workspace/pi-barehand && npm install
mkdir -p ~/.pi/agent && cp -n setup/*.json ~/.pi/agent/
pi install ~/workspace/pi-barehand
```

Then start `pi` and sign in with `/login`. `cp -n` keeps files you already have, so merge those by hand. Sign-ins (`auth.json`, `mcp-auth.json`) and sessions stay out of this repo.

## Settings

All are environment variables, so nested runs inherit them.

| Variable                                        | Meaning                                                                                                                                                                          |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BAREHAND_TOOLS`                                | Tools to keep, comma-separated, `*` as wildcard. Default: all but pi's file tools. `+read,+edit` adds to the default; `bash` alone replaces it. Never turns on a tool pi has off |
| `BAREHAND_BUDGET_USD`, `BAREHAND_BUDGET_TOKENS` | Budget for this run and everything nested in it. Shown on the meter                                                                                                              |
| `BAREHAND_ENFORCE=1`                            | Refuse tool calls once a budget is spent                                                                                                                                         |
| `BAREHAND_MAX_DEPTH`                            | How many levels of nested runs may use tools. `0` allows none                                                                                                                    |
| `BAREHAND_PRICE_AS=provider/model`              | Estimate dollars at this model's rates when the real cost is unknown, as on a subscription                                                                                       |

`BAREHAND_DEPTH` is set for nested runs automatically.

A setting that cannot be read (`BAREHAND_BUDGET_USD='$5'`) blocks tool calls until it is fixed, rather than leaving you with no limit. So does an enforced dollar budget when the cost is unknown.

## Safety

- The model runs shell commands with your permissions and credentials, with no confirmation. Use a container for code you do not trust.
- Budgets are checked before each tool call, so a run can overshoot by a turn. Nested runs started in parallel each get the whole remainder.
- MCP tools are run through `bash`. Extensions that ask before a tool call see the shell command, not a separate MCP call, and `BAREHAND_TOOLS=bash` does not block MCP. Use `--no-mcp` for that.
- Reports are read from command output, so a command could print a fake one and inflate the meter.

## How it works

`src/index.ts` connects pi's events to the other modules:

- `settings.ts` reads the environment and matches tool names
- `usage.ts` prices messages and adds up spend
- `ledger.ts` tracks own and nested spend, and decides when to refuse a tool call
- `report.ts` is the `[barehand:report]` line a nested run prints for its parent
- `meter.ts` and `prompt.ts` are the text the model sees

Nested runs report on stderr after every turn, because pi kills timed-out commands without warning. The parent keeps the latest report from each run. History is never edited, which keeps the provider's prompt cache valid.

For mcpfs, `src/mcpfs/index.ts` writes the files to a private temporary directory (`tree.ts`). Each file runs `client.js`, which sends its arguments over a socket to the pi process (`broker.ts`). That process holds the connections (`server.ts`) and credentials (`credentials.ts`), and reads options using the tool's schema (`arguments.ts`).

For compaction, `src/compaction/index.ts` sends the session's next request with a compaction trigger added, which lets OpenAI reuse its prompt cache. `checkpoint.ts` stores the result in pi's compaction entry and puts it into later requests.

## Develop

```bash
npm install
npm run check    # types, lint, tests
```

Most tests run the real pi against a scripted local model (`test/harness.ts`), so they need no credentials.

Barehand is based on pi-freehand and Microsoft's FreeHand, the file layout of mcpfs on [openai/mcpfs](https://github.com/openai/mcpfs), and compaction on [pi-codex-compaction](https://github.com/ogulcancelik/pi-extensions/tree/main/packages/pi-codex-compaction); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
