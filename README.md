# dsh-async

Run one private DSH session per Todoist task, GitHub issue or PR. Replies stay in the original thread.

## Use

1. Write a request in a private Todoist task or an issue or PR in your own repository.
2. Add the `dsh` label (`@dsh` in Todoist). DSH checks both sources every minute by default.
3. Comment again to continue the session. Inline PR comments get inline replies.

On GitHub, 👀 means DSH accepted the prompt. Reactions use the signed-in `gh` account.

The first scan records existing items without starting sessions. New owner comments or a reapplied label start work.
DSH ignores shared Todoist projects, closed items and other authors. Failed posts retry without rerunning the worker.
Each request runs in its own worker, so a slow task does not delay another task. Todoist replies notify you.

## Install

Add `github:scriptogre/dsh-async#<full commit SHA>` in DSH Web **Plugins**.
The host needs the managing-tasks helper and an authenticated `gh` CLI.

Open **Settings > Async replies** to set owners, label, workspace, interval, timeout, preset, model and instructions.
The `ptc` preset gives new sessions the regular chat tools and skills. The worker model is selected separately and defaults to `openai-codex/gpt-6.3-astra`.
Each turn includes the current item and reply destination. Todoist replies use short Markdown links.
Todoist comment attachments are read with `td attachment view`. Images and text files join the worker prompt; other files get a note and their URL.

## Scratch files

Interactive chats and workers get a private scratch directory for experiments. DSH removes it when the agent goes idle.
Keep outputs you need in the workspace. Set **Permissions** to `workspace-write` to restrict writes outside it.
The scratch directory is an extra write location, not a restriction on reads, network access or system temporary files.

Run `node --test` with the DSH Node runtime.
