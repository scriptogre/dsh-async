# dsh-async

Run private DSH sessions for marked Todoist tasks and GitHub issues or PRs. Replies go to the original thread.

## Use

1. Write the request in a private Todoist task or an owned GitHub issue or PR.
2. Add the `dsh` label. Todoist shows it as `@dsh`.
3. Wait for the next scan. A short reply starts with `DSH:`.
4. Comment again to continue the same session.

The `Async` workspace holds the sessions. Collapse it in the sidebar. DSH must stay running for scans.
## Settings

Open **Settings > Async replies** or the plugin row's **Configure** page. Set the interval, timeout, workspace, owners, label, worker preset, worker model, and worker instructions. The model list comes from the chat model catalog.

## Components

- `src/todoist.js` reads private marked tasks and comments through the managing-tasks helper.
- `src/github.js` reads owned marked issues and PR comments through `gh`.
- `src/dsh.js` owns one named session per item.
- `src/service.js` handles the quiet first scan, persistence, retries, and same-thread replies.
- `index.js` registers the plugin, options, and scan timer. `client.js` draws the settings page.

## Limits

- Existing marked items are recorded on the first scan and stay quiet until a new comment or label application.
- Shared Todoist projects, completed items, closed GitHub items, and other authors are ignored.
- Inline PR review comments get a reply in their review thread. Conversation comments stay in the PR conversation.
- A failed worker turn posts one short failure. A failed post retries without rerunning the model.
- The host stores item metadata, session mappings, consumed comment IDs, and pending requests in DSH storage.

## Install

Add this GitHub source in DSH Web **Plugins** at the tested commit:
```text
github:scriptogre/dsh-async#<full commit SHA>
```

The bundle adds the `Async replies` preset and host plugin. The host needs the managing-tasks helper and an authenticated `gh` CLI. Run `node --test` with the DSH Node runtime.
