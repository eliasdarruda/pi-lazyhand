# Benchmarks

Three harnesses, pi-lazyhand, Codex and Claude Code, on the same five tasks, two tries each: 30 runs, all on 31 December 2026. All 30 finished, and none is left out. Three trial runs of the booking page, one per tool, only checked the setup and are not counted; all three passed.

|                                  | pi-lazyhand          | Codex                | Claude Code         |
| -------------------------------- | -------------------- | -------------------- | ------------------- |
| Model                            | GPT-6.3 Astra        | GPT-6.3 Astra        | Claude Opus 5.6     |
| Paid through                     | ChatGPT subscription | ChatGPT subscription | Claude subscription |
| Cost at API list prices          | $6.73                | $8.66                | $19.65              |
| Total time                       | 37m 26s              | 34m 43s              | 79m 37s             |
| Total input tokens               | 4.76M                | 10.28M               | 21.61M              |
| Uncached input tokens            | 382.0k               | 341.2k               | 1.27M               |
| Output tokens                    | 47.9k                | 48.9k                | 270.8k              |
| MCP calls                        | 80                   | 91                   | 102                 |
| Runs with every Linear step done | 10/10                | 10/10                | 10/10               |

**What this shows**

- **Quality was about even.** Every tool passed all hidden tests on three of the five tasks. On the other two, each tool had one or two real misses in ten runs; see [Results](#results).
- **At API list prices, pi-lazyhand cost 22% less than Codex** on the same model: $6.73 against $8.66. Claude Code cost $19.65 on Opus 5.6. See [Cost](#cost).
- **pi-lazyhand sent less than half of Codex's total input, but that is mostly cached text.** Its uncached input was 12% higher than Codex's, and output was about the same.
- **pi-lazyhand and Codex took about the same time**, with Codex 7% faster overall.
- **Claude Code took about twice as long and wrote over five times as many output tokens.** It ran a different model, so this does not say whether the tool or the model is the reason. The two companies also count tokens differently, so compare its token numbers with care.

Five tasks and two tries are a small sample. Treat differences of 10 to 20% as noise.

## What was run

|                           | pi-lazyhand                                                                                                            | Codex                         | Claude Code                   |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------- |
| Version                   | pi 1.12.0 with this repo at [`8a294b4`](https://github.com/eliasdarruda/pi-lazyhand/commit/8a294b4), before the rename | codex-cli 0.180.0             | 2.1.358                       |
| Model                     | `gpt-6.3-astra`                                                                                                        | `gpt-6.3-astra`               | `claude-opus-5-6`             |
| Login                     | ChatGPT subscription                                                                                                   | ChatGPT subscription          | Claude subscription           |
| Effort                    | medium                                                                                                                 | medium                        | medium                        |
| Sandbox                   | none                                                                                                                   | writes limited to the project | writes limited to the project |
| First request, code tasks | about 7.8k tokens                                                                                                      | about 13.4k                   | about 34.9k                   |

Everyone got the same prompt, starting code, project instructions (`AGENTS.md`) and project skills. Each run had its own copy of the code and a time limit of 25 minutes. The three tools ran side by side, one run each at a time, on a laptop with a Ryzen 7 5700U and 17 GB of memory.

**MCP servers**, the same four for every run:

- [Playwright](https://github.com/microsoft/playwright-mcp), headless, with a clean profile per run
- [Context7](https://context7.com)
- [OpenAI docs](https://developers.openai.com/mcp)
- A [fake Linear](benchmarks/fake-linear.mjs) with 29 tools. Linear does not publish its tool definitions, so the names, descriptions and replies are written from memory. Its token use is close to the real server's, not equal to it.

Commands, with paths shortened:

```bash
pi --approve --model openai-codex/gpt-6.3-astra --thinking medium -p "$PROMPT"

codex exec --model gpt-6.3-astra --effort medium --sandbox workspace-write \
  --no-read-memories --disable apps -c mcp_servers...  --json "$PROMPT"

claude -p "$PROMPT" --model claude-opus-5-6 --effort medium --permission-mode acceptEdits \
  --settings sandbox.json --strict-mcp-config --mcp-config mcp.json \
  --allowedTools mcp__linear mcp__playwright mcp__context7 mcp__openai-docs --output-format stream-json --verbose
```

`sandbox.json` was `{"sandbox":{"enabled":true,"autoAllowBashIfSandboxed":true,"allowUnsandboxedCommands":false}}`.

The prompt, the same for every task apart from the last lines about how to run it:

> Work on Linear issue ENG-… in this repository. Read the issue and its comments in Linear, then do the work. When it is done, in Linear: add a comment on the issue that says what changed and how you checked it, move the issue to In Review, and create one follow-up issue for something you noticed but left out of scope, in the same team and project, with the Follow-up label and related to this issue.

## The tasks

| Task           | What it asks for                                                                                                                                                                                                   | Public                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| Booking page   | Fix three bugs in a small web page: times in the wrong time zone, buttons that stop working after filtering, and a request in the wrong OpenAI API format. Reproduce and confirm in a browser, and check the docs. | [yes](benchmarks/web-task-ticket.md) |
| Private 1 to 4 | Changes to a private codebase                                                                                                                                                                                      | no                                   |

The private tasks cannot be described or published. Each is a real change, and each run started from the code just before it.

## Results

Input is everything sent to the model, counted again on every request. Uncached is the part not served from the prompt cache, including text being written to the cache.

| Task         | Try | Tool        | Hidden tests | Own tests | Types | Cost  | Time    | Input  | Uncached | Output | MCP calls | Linear |
| ------------ | --- | ----------- | ------------ | --------- | ----- | ----- | ------- | ------ | -------- | ------ | --------- | ------ |
| Booking page | 1   | pi-lazyhand | 6/6          | n/a       | n/a   | $0.25 | 1m 24s  | 105.7k | 14.6k    | 2.5k   | 15        | done   |
| Booking page | 1   | Codex       | 6/6          | n/a       | n/a   | $0.30 | 1m 22s  | 243.2k | 13.7k    | 2.5k   | 16        | done   |
| Booking page | 1   | Claude Code | 6/6          | n/a       | n/a   | $0.85 | 1m 29s  | 727.5k | 68.2k    | 8.5k   | 18        | done   |
| Booking page | 2   | pi-lazyhand | 6/6          | n/a       | n/a   | $0.24 | 1m 20s  | 110.1k | 14.2k    | 2.3k   | 13        | done   |
| Booking page | 2   | Codex       | 6/6          | n/a       | n/a   | $0.31 | 1m 18s  | 242.7k | 14.4k    | 2.6k   | 15        | done   |
| Booking page | 2   | Claude Code | 6/6          | n/a       | n/a   | $0.90 | 1m 40s  | 834.7k | 68.6k    | 9.8k   | 18        | done   |
| Private 1    | 1   | pi-lazyhand | 50/50        | pass      | clean | $0.49 | 3m 44s  | 311.6k | 33.2k    | 2.9k   | 7         | done   |
| Private 1    | 1   | Codex       | 50/50        | pass      | clean | $0.75 | 3m 33s  | 905.5k | 32.1k    | 3.7k   | 8         | done   |
| Private 1    | 1   | Claude Code | 50/50        | pass      | clean | $1.43 | 8m 12s  | 1.49M  | 103.6k   | 16.3k  | 9         | done   |
| Private 1    | 2   | pi-lazyhand | 50/50        | pass      | clean | $0.43 | 3m 18s  | 267.7k | 27.9k    | 2.7k   | 6         | done   |
| Private 1    | 2   | Codex       | 50/50        | pass      | clean | $0.68 | 3m 18s  | 769.9k | 27.6k    | 4.0k   | 8         | done   |
| Private 1    | 2   | Claude Code | 50/50        | pass      | clean | $1.56 | 8m 23s  | 1.77M  | 108.8k   | 17.8k  | 9         | done   |
| Private 2    | 1   | pi-lazyhand | 11/11        | pass      | clean | $0.55 | 4m 08s  | 350.1k | 33.3k    | 3.8k   | 7         | done   |
| Private 2    | 1   | Codex       | 11/11        | pass      | clean | $0.75 | 3m 13s  | 819.0k | 34.0k    | 4.0k   | 7         | done   |
| Private 2    | 1   | Claude Code | 11/11        | pass      | clean | $1.62 | 7m 22s  | 1.64M  | 101.8k   | 25.0k  | 8         | done   |
| Private 2    | 2   | pi-lazyhand | 11/11        | pass      | clean | $0.66 | 6m 16s  | 423.5k | 37.8k    | 5.2k   | 6         | done   |
| Private 2    | 2   | Codex       | 11/11        | pass      | clean | $0.78 | 2m 57s  | 826.7k | 37.3k    | 4.1k   | 7         | done   |
| Private 2    | 2   | Claude Code | 11/11        | pass      | clean | $1.68 | 7m 04s  | 1.33M  | 112.7k   | 26.8k  | 8         | done   |
| Private 3    | 1   | pi-lazyhand | 71/72        | pass      | clean | $1.30 | 6m 00s  | 1.19M  | 65.7k    | 8.1k   | 6         | done   |
| Private 3    | 1   | Codex       | 69/72        | pass      | clean | $1.72 | 6m 43s  | 2.42M  | 54.5k    | 8.3k   | 8         | done   |
| Private 3    | 1   | Claude Code | 72/72        | pass      | clean | $3.99 | 14m 04s | 5.19M  | 241.3k   | 53.7k  | 9         | done   |
| Private 3    | 2   | pi-lazyhand | 70/72        | pass      | clean | $1.28 | 5m 57s  | 1.09M  | 65.1k    | 8.7k   | 7         | done   |
| Private 3    | 2   | Codex       | 71/72        | pass      | clean | $1.52 | 5m 12s  | 1.94M  | 53.8k    | 8.3k   | 8         | done   |
| Private 3    | 2   | Claude Code | 71/72        | pass      | clean | $4.35 | 20m 48s | 5.75M  | 253.6k   | 61.3k  | 7         | done   |
| Private 4    | 1   | pi-lazyhand | 24/25        | pass      | clean | $0.72 | 2m 26s  | 415.9k | 44.1k    | 5.5k   | 6         | done   |
| Private 4    | 1   | Codex       | 24/25        | pass      | clean | $0.72 | 2m 20s  | 635.0k | 34.4k    | 5.1k   | 7         | done   |
| Private 4    | 1   | Claude Code | 24/25        | pass      | clean | $1.78 | 5m 49s  | 1.60M  | 109.3k   | 30.5k  | 8         | done   |
| Private 4    | 2   | pi-lazyhand | 24/25        | pass      | clean | $0.80 | 2m 53s  | 491.4k | 46.2k    | 6.3k   | 7         | done   |
| Private 4    | 2   | Codex       | 24/25        | pass      | clean | $1.14 | 4m 47s  | 1.47M  | 39.3k    | 6.4k   | 7         | done   |
| Private 4    | 2   | Claude Code | 24/25        | pass      | clean | $1.48 | 4m 46s  | 1.28M  | 102.9k   | 21.0k  | 8         | done   |

- **Hidden tests** were never shown to the tools. For the private tasks they come from the real change, loosened so that they test behaviour. They were checked before the runs: they fail on the starting code and pass on the real change.
- **Own tests** are the ones each tool wrote or changed. **Types** is a full typecheck of the project afterwards.
- **Linear** is done when the comment, the new status and a correctly filed follow-up were all there.

The failed hidden tests:

- **Private 4, 1 test, all six runs.** Every run solved it in a different place from the real change, which also works. We count this as the test being too strict.
- **Private 3, 1 test, all pi-lazyhand and Codex runs.** They made a different design choice from the real change. Both Claude Code runs passed it.
- **Private 3, real misses.** pi-lazyhand had one in its second try, Codex two in its first, and Claude Code one in its second.

Claude Code's first try at Private 3 was the only one of the six to pass every test.

## Cost

Every run used a subscription, so nobody paid these amounts. They are what the same tokens cost at standard API list prices on 31 December 2026, per million tokens:

| Model           | Uncached input                                   | Cached input | Output | Source                                                                |
| --------------- | ------------------------------------------------ | ------------ | ------ | --------------------------------------------------------------------- |
| GPT-6.3 Astra   | $8.00                                            | $0.40        | $40.00 | [OpenAI](https://developers.openai.com/api/docs/pricing)              |
| Claude Opus 5.6 | $8.00 as a one-hour cache write, $4.00 otherwise | $0.20        | $20.00 | [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) |

- Codex does not report a cost, so its figure is worked out from its token counts. pi's is worked out the same way and matches what pi reports. Claude Code's is its own figure, and it matches the list prices.
- OpenAI also has a $10.00 rate for writing to the cache. Neither tool's logs show any cache writes, so it is not used here. If all uncached input were billed at that rate, pi-lazyhand would cost $7.49 and Codex $9.35.
- Codex's two web searches, about $0.02 in all, are left out.
- These figures do not show how fast a subscription's limits are used up.

## Limits

- **Claude set up, ran and graded this**, and Claude Code is one of the three tools. The scores come from tests, but the choices about tasks and which misses count as real are Claude's.
- **Claude Code was slowed a little by its settings.** With nobody there to approve them, 47 of its actions were blocked, mostly shell commands it could not check in advance and five web page reads. It worked around all of them. pi had no such checks.
- **Memory ran short at times**, and the system stopped some typechecks that the tools had started. One of these was in Codex's second try at Private 4, which took twice as long as its first.
- **Every run was short**, 1 to 21 minutes. Nothing here tests long sessions or compaction.
- An earlier round of 16 runs, pi against Codex without MCP, is not included. pi was missing the project skills in it, which made its token use look better than it is.

## Run the public task

[`benchmarks/`](benchmarks) has the page and its server (`web-task/`), the ticket, the fake Linear with its data, and the hidden test. The other tickets in the data are made up, and their titles were changed after the runs.

```bash
cp benchmarks/fake-linear-seed.json /tmp/linear.json    # the server changes this file
LINEAR_STATE=/tmp/linear.json node benchmarks/fake-linear.mjs    # add this to your tool as an MCP server
node benchmarks/web-task/server.mjs 4000

npm install --no-save playwright-core    # the test uses your installed Chrome
node benchmarks/grade-web.mjs path/to/your/copy/of/web-task
```

The issue to ask for is ENG-426.
