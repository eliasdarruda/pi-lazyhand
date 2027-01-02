# pi-lazyhand

[![Cost, time and token use of pi-lazyhand, Codex and Claude Code over 10 runs each. The numbers are in BENCHMARKS.md.](benchmarks/benchmark.png)](BENCHMARKS.md)

Three harnesses on the same tasks: pi-lazyhand and Codex with GPT-6.3 Astra on a ChatGPT subscription, and Claude Code with Opus 5.6 on a Claude subscription. pi-lazyhand matched Codex on quality, took about as long, and cost 22% less at API list prices: $6.73 against $8.66 for 10 runs. The saving comes from cached input; its uncached input was 12% higher. Claude Code cost $19.65. [How it was tested, with all 30 runs](BENCHMARKS.md).

## What it changes

Gives [pi](https://pi.dev) as little as possible up front and lets the model fetch the rest when it needs it. It applies to every session:

- The model gets a shell and a short prompt in place of pi's file tools and guides, and decides the rest itself. Tools from other extensions stay.
- It sees a usage meter after each turn. When it starts another `pi` from the shell, that run counts toward its parent.
- MCP servers are files, found and started only when needed.
- On a ChatGPT login, long sessions are compacted as Codex does it.
- Claude Code hooks run in pi too.
- `/btw` answers a side question while the model works.

It suits frontier models. Smaller ones may do better with pi's own prompt and tools: run `pi -ne` for a session without any extensions.

```bash
./install.sh    # once

pi
pi -p "make the failing test pass"
```

Your own choices win: `--tools` leaves the tools as you name them, and `--system-prompt` or a `SYSTEM.md` replaces the prompt.

After each turn the model sees a line like this. `/meter` shows you the same one.

```text
[meter] turn 7 · context 41.2k/200.0k · 233.0k tokens, 81% cached · $0.62 · 2 nested runs, own share $0.41 · 3m10s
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

On `openai-codex` models, long sessions are compacted as [Codex does it](https://github.com/openai/codex/blob/main/codex-rs/core/src/compact_remote_v2.rs):

- At 90% of the context window, or on `/compact`, OpenAI turns the conversation into an encrypted checkpoint. Your latest messages, up to 64k tokens, are kept word for word beside it.
- It takes one request: the session's next one plus a trigger, so almost all of it comes from the prompt cache.
- GPT-5.6 to GPT-6.3 share checkpoints, so you can switch between Sol, Astra, Terra and Luna freely. If a conversation is too big for the model you switch to, the previous model compacts it first.

Where it does more than Codex:

- Other models cannot read a checkpoint. The first time one needs it, the model that made it writes a handoff summary, which is saved in the session.
- If OpenAI's compaction fails, pi writes a normal text summary. If that fails too, the conversation is left as it was.
- `/compact <instructions>` uses pi's own compaction, because OpenAI's takes no instructions.

The thresholds are in `agent/settings.json`. When OpenAI releases a model, add it there, and to `SHARING_MODELS` in `src/compaction/checkpoint.ts` if Codex lists it with the same `comp_hash`. Requests above 272k tokens are priced higher; to compact GPT-6.2 Sol before that, set its `reserveTokens` to 255200.

To go back to pi's own compaction, disable `src/compaction/index.ts` in `pi config`.

## Claude Code hooks

The hooks in `.claude/settings.json`, `.claude/settings.local.json` and `~/.claude/settings.json` run in pi, with the same JSON on stdin, exit codes and answers as in Claude Code. The model sees what they report as `[hook] ...`. `/hooks` lists them.

- **A project's hooks need your approval.** They run only in folders saved as trusted (`/trust`, then restart pi). pi's own check is not enough: it does not ask about a folder that only has `.claude`.
- `PostToolUse` also runs after a `bash` command that fails, unlike in Claude Code. One command often edits files and then fails a test, and hooks that lint edits still have to see it.
- pi can be started from a folder inside the repo.
- Events: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Stop`, `PreCompact`, `PostCompact`, `SessionEnd`. Only `command` hooks run. Others, and those with an `if`, are skipped with a warning.
- The model works through `bash`, so hooks for `Edit` or `Write` rarely run, and MCP tools count as `Bash`.
- `transcript_path` is pi's session file, which has a different format from Claude Code's.
- Permission rules such as `permissions.deny` are not read.

To turn it off, disable `src/hooks/index.ts` in `pi config`.

## Side questions

`/btw <question>` works as in Claude Code. It asks about the session in a panel, also while the model is working, and the conversation never sees the question or the answer.

- It knows everything in the session except the reply still being written, and your last 20 side questions. It has no tools.
- It sends the session's own request with the question at the end, so most of it comes from the prompt cache. The cost counts in pi's footer and `/session`, but not in the meter.
- `/btw` alone reopens the last answer. Keys: `Esc`, `Enter` or `Space` close, `↑` `↓` scroll, `[` `]` step through earlier answers, `c` copies, `x` clears the earlier ones.
- Claude Code's `f`, which continues in a subagent, is missing: pi has no subagents.

To turn it off, disable `src/btw/index.ts` in `pi config`.

## This repo is the setup

Like dotfiles: `install.sh` links everything in `agent/` into `~/.pi/agent`, so the files pi uses are the ones in git. After `pi mcp add` or a change in `/settings`, commit and push.

```bash
git clone git@github.com:eliasdarruda/pi-lazyhand.git ~/workspace/pi-lazyhand
~/workspace/pi-lazyhand/install.sh
```

It installs the pi version this repo is tested with, links the files (keeping a backup of any it replaces) and adds the plugins. Run it again after adding something to `agent/`, such as `AGENTS.md`, `keybindings.json`, `prompts/`, `skills/`, `themes/` or `extensions/`.

Sign-ins (`auth.json`, `mcp-auth.json`), sessions and caches stay on the machine. Keep tokens out of `agent/mcp.json`: write `${MY_TOKEN}` and set the variable in your shell.

## Settings

All are environment variables, so nested runs inherit them.

| Variable                           | Meaning                                                                                                                                                                          |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LAZYHAND_TOOLS`                   | Tools to keep, comma-separated, `*` as wildcard. Default: all but pi's file tools. `+read,+edit` adds to the default; `bash` alone replaces it. Never turns on a tool pi has off |
| `LAZYHAND_MAX_DEPTH`               | How many levels of nested runs may use tools. `0` allows none                                                                                                                    |
| `LAZYHAND_PRICE_AS=provider/model` | Estimate dollars at this model's rates when the real cost is unknown, as on a subscription                                                                                       |

`LAZYHAND_DEPTH` is set for nested runs automatically.

A setting that cannot be read (`LAZYHAND_MAX_DEPTH=two`) blocks tool calls until it is fixed.

## Safety

- The model runs shell commands with your permissions and credentials, with no confirmation. Use a container for code you do not trust.
- Nothing limits what a run may spend. The meter only shows it.
- MCP tools are run through `bash`. Extensions that ask before a tool call see the shell command, not a separate MCP call, and `LAZYHAND_TOOLS=bash` does not block MCP. Use `--no-mcp` for that.
- Reports are read from command output, so a command could print a fake one and inflate the meter.

## How it works

`src/index.ts` connects pi's events to the other modules:

- `settings.ts` reads the environment, matches tool names, and decides when to refuse a tool call
- `usage.ts` prices messages and adds up spend
- `ledger.ts` tracks own and nested spend
- `report.ts` is the `[lazyhand:report]` line a nested run prints for its parent
- `meter.ts` and `prompt.ts` are the text the model sees

Nested runs report on stderr after every turn, because pi kills timed-out commands without warning. The parent keeps the latest report from each run. History is never edited, which keeps the provider's prompt cache valid.

For mcpfs, `src/mcpfs/index.ts` writes the files to a private temporary directory (`tree.ts`). Each file runs `client.js`, which sends its arguments over a socket to the pi process (`broker.ts`). That process holds the connections (`server.ts`) and credentials (`credentials.ts`), and reads options using the tool's schema (`arguments.ts`).

For compaction, `src/compaction/index.ts` makes the requests through pi's own Codex client. `checkpoint.ts` builds what is stored in pi's compaction entry and puts it into later requests.

For hooks, `src/hooks/config.ts` reads the settings, `run.ts` runs the commands and reads their answers, and `index.ts` connects them to pi's events. It is listed first in `package.json`, so hooks see commands before lazyhand adds to them.

For `/btw`, `src/btw/ask.ts` builds and sends the request, `overlay.ts` draws the panel, and `index.ts` keeps the answers.

## Develop

```bash
npm install
npm run check    # types, lint, tests
```

Most tests run the real pi against a scripted local model (`test/harness.ts`), so they need no credentials.

Lazyhand is based on pi-freehand and Microsoft's FreeHand, the file layout of mcpfs on [openai/mcpfs](https://github.com/openai/mcpfs), and compaction on [pi-codex-compaction](https://github.com/ogulcancelik/pi-extensions/tree/main/packages/pi-codex-compaction), and hooks on [pi-claude-hooks](https://github.com/jordyvanvorselen/pi-claude-hooks); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE). The projects it builds on keep their own notices in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
