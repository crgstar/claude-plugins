# session-delta

[日本語](README.ja.md)

Shows what Claude changed in your session, in two places. It also lists the links in Claude's replies in a pane.

**In the conversation**, the results of Edit and Write are drawn side by side: the old lines on the left, the new lines on the right, and a faint hatch where one side has no line. A removed line and an added line that are alike sit on the same row, and the words that changed in them are drawn in a stronger color (`/session-delta colors` switches to a color option without it). The row above each diff has two buttons:

- Widen the context: changes only → 10 more lines on each side → the whole file
- Switch every diff in the conversation between side by side and unified (old and new lines on separate rows)

![An Edit diff in the conversation, with the old lines on the left and the new lines on the right](screenshot-chat-en.png)

**In a pane beside the chat**, the `diff` button above the prompt (or `/session-delta`) lists the changed files, grouped by folder. Click a file to expand its diff. The menu at the top chooses what to compare:

- **This session**: uncommitted changes in the git repository, and files Claude edited outside it, compared with their content just before Claude first edited them. Changed files last modified before the session started are folded into a separate row.
- **Whole branch**: changes since the branch left the default branch.
- **One turn**: the Edit, Write and Bash changes made for one of your messages, for the 63 most recent turns. A Bash change is shown for a file Claude read, edited or wrote with Read, Edit or Write in this session, or one the command names by an absolute path (including one starting with `~/`), when the file changed across the command.

Press **ask** on a file to attach its diff to your next prompt. Test and generated files carry a badge, by the same rules as the built-in `/diff`.

![The change list in the pane, with one file's diff expanded](screenshot-pane-en.png)

**In a link pane**, the `links` button above the prompt (or `/session-delta links`) lists the links (http and https) in Claude's replies in this session, in the order they appeared. Each row shows the link's name, with the URL dimmed below it. The name is the text of a Markdown link `[name](URL)`, or else is made from the URL (on GitHub, the repository and the pull request or issue number and so on; elsewhere, "host › last part of the path"). A link that appears more than once gets one row. The pane starts at the 20 most recent links and pages back to older ones.

![The link pane, each row showing the link's name with its URL dimmed below it](screenshot-links-en.png)

## Requirements

- This plugin is a mod built on function hooks. Enable them with the `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1` environment variable (for example in the `env` field of `settings.json`).
- `git` for changes in a repository, and `diff` for files outside one.

## Install

```sh
claude plugin marketplace add crgstar/claude-plugins
claude plugin install session-delta@crgstar
```

## Commands

| Command | What it does |
|---|---|
| `/session-delta` | Opens the change list |
| `/session-delta links` | Opens the link list |
| `/session-delta off` | Leaves diffs in the conversation to the standard view |
| `/session-delta on` | Draws diffs in the conversation side by side again |
| `/session-delta colors` | Opens the color options for diffs |

## Notes

- To compare files outside git, the mod saves a copy of each file just before Claude first edits it in a session, under the plugin's data folder (`~/.claude/plugins/data/session-delta-crgstar/first-touches/`). Files over 1 MB are not copied. A session's copies are removed when a later session starts, once 30 days have passed since they were last updated.
- "This session" does not list files changed outside git by anything other than Edit and Write, such as a Bash command. Inside a repository, git shows every change.
- To show Bash changes in a turn, the mod keeps in memory the content of the files Claude read, edited or wrote with Read, Edit and Write, and compares them before and after each Bash command. Files over 1 MB are not kept. The number of files kept is limited too, and the ones touched least recently are dropped first. The diffs of files a Bash command changed are saved under the data folder (`~/.claude/plugins/data/session-delta-crgstar/bash-edits/`) and removed after 30 days, like the copies above.
- Some Bash changes are not shown in a turn: changes to a file the mod does not keep and the command does not name, changes made by a command run with `run_in_background` or by a subagent, and, after the plugin is reloaded or the session is resumed, changes to a file Claude has not touched again since. Files a subagent reads are not kept.
- A file outside git that Claude edited before the plugin was loaded in that session shows "diff unavailable", since there is no copy of its earlier content.
- Claude Code does not let plugins run commands that name its settings files, so changes to those files show "diff unavailable".
- Diffs too large to draw are left to the standard view.
- When a changed word falls inside a string or a comment, that string or comment is drawn without syntax colors on that line.
- In the unified layout, a line wider than the view, or any line when the width is unknown, is wrapped and drawn without coloring the changed words. In the conversation this also holds in fullscreen, where the width of a pane docked beside it cannot be subtracted.
- The link list holds only links in the text of Claude's replies. Links in your messages and in tool inputs and outputs (search results, command output, subagent reports and so on) are not listed.
- The link list is saved with the conversation. A resumed session continues it, and `/clear` empties it. Links from replies that a compaction removed from the conversation stay listed. Replies from before the plugin was loaded are read only from the newest 4096 entries of the conversation, so links in older replies, or in replies a compaction removed, are not listed. When the list outgrows what can be saved, the oldest links are dropped.
- The colors assume a dark terminal background.
- Text is shown in Japanese or English. The `language` setting of Claude Code decides it when set (Japanese → Japanese, anything else → English); otherwise the system locale (`LC_ALL`, `LC_MESSAGES`, `LANG`) does.
