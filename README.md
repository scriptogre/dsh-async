# dsh-async

Run one private DSH session per Todoist task, GitHub issue or PR. Replies stay in the original thread.

## Use

1. Write a request in a private Todoist task or an issue or PR in your own repository.
2. Add the `dsh` label (`@dsh` in Todoist).
3. Comment again to continue the session. Inline PR comments get inline replies.

On GitHub, 👀 means DSH accepted the prompt. Reactions use the signed-in `gh` account.

The first scan records existing items without starting sessions. New owner comments or a reapplied label start work.
DSH ignores shared Todoist projects, closed items and other authors. Failed posts retry without rerunning the worker.

## Install

Add `github:scriptogre/dsh-async#<full commit SHA>` in DSH Web **Plugins**.
The host needs the managing-tasks helper and an authenticated `gh` CLI.

Open **Settings > Async replies** to set owners, label, workspace, interval, timeout, preset, model and instructions.
The worker model list comes from the chat catalog.

## Webhooks

Polling works without webhooks. Each signed event requests a scan of its source. DSH reads the item again before replying.

Expose only the two POST routes below through HTTPS. The isolated listener defaults to `127.0.0.1:3081`.
Set `DSH_ASYNC_HOST` and `DSH_ASYNC_PORT` at launch to change the bind address. Keep the listener private.

| Route | DSH credential | Subscribe to |
| --- | --- | --- |
| `/github` | `DSH_GITHUB_WEBHOOK_SECRET` | `issues`, `pull_request`, `issue_comment`, `pull_request_review_comment` |
| `/todoist` | `DSH_TODOIST_CLIENT_SECRET` | `item:added`, `item:updated`, `note:added` |

Use JSON and the same secret in each GitHub repository webhook.
Set the [Todoist app](https://developer.todoist.com/appconsole.html) callback and authorize your account with OAuth.
Use its client secret, not a personal API token. The public URL must omit the port.

Run `node --test` with the DSH Node runtime.
