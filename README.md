# dsh-async

Answer marked Todoist tasks and GitHub issues or pull requests from one private DSH session per item.

## Use

1. Write the request in a private Todoist task description or an owned GitHub issue or PR.
2. Add the Todoist label `dsh` (shown as `@dsh`) or the GitHub label `dsh`.
3. Wait for one short reply directly in the original conversation.
4. Comment on that conversation to continue the same session.

The `Async` DSH workspace holds the sessions. Collapse it in grouped sidebar view to hide their rows. The workspace name stays visible, and each browser remembers its own collapse state.
## Behavior

- The first successful scan records existing marked items without running them.
- Later scans queue new items, owner comments, and label re-applications. They ignore edits and prior comments.
- Only private Todoist tasks created by the configured owner and unshared projects are eligible.
- GitHub requires the configured owner's issue or PR, repository, and latest `dsh` label event.
- One item runs at a time. Each item keeps its session ID, request ID, consumed comments, and pending reply in DSH storage.
- A reply starts with `DSH:`. It is posted once to the same Todoist task, GitHub conversation, or inline PR review thread.
- Timeouts and failed turns produce one short failure reply. Connector outages retry on a later scan.
- A closed, unmarked, completed, or inaccessible item receives no late reply. Its session mapping remains.
## Limits

- DSH must be running for polling. Offline Todoist edits are picked up after sync.
- Worker tools include shell, files, and web search so code and research tasks can run. The worker is instructed not to post replies or make unrelated changes. Tool permissions apply.
- The configured Todoist account and GitHub login are checked by identity. An account change stops matching rather than widening access.
- GitHub inline review comments return to their review thread. Conversation comments return to the main conversation.

## Install

In DSH Web `0.3.0-rc.2`, add this GitHub source in **Plugins**:

```text
github:scriptogre/dsh-async#<full commit SHA>
```

The bundle inserts the `Async replies` preset and the host service. The host service needs `td` through `~/.agents/skills/managing-tasks/scripts/managing-tasks`, and an authenticated `gh` CLI.

Run tests with `node --test` using the DSH-installed Node runtime.
