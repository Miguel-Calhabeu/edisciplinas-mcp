# Project agent memory

This file is the project's committed home for project-intrinsic agent knowledge: build, test, release, architecture, and sharp-edge notes that should travel with the code.

- Add durable project-specific notes here as they are discovered through real work.

## Moodle sharp edges

- Mocks have hidden real bugs here: check new WS calls against production with a read-only probe that prints only counts, shapes and error codes. Unknown parameters fail with `invalidparameter`, and documented fields can be `null`.
- `pluginfile.php` reports errors as HTTP 200 + JSON, and only `/webservice/pluginfile.php/` accepts the WS token.
- `core_calendar_get_action_events_by_timesort` returns oldest first, including items from semesters ago.
- CI scans tracked files for secret-looking strings: build fake tokens in tests with `.repeat()`.

## Maintaining this file

Keep this file for knowledge useful to almost every future agent session in this project.
Do not repeat what the codebase already shows; point to the authoritative file or command instead.
Prefer rewriting or pruning existing entries over appending new ones.
When updating this file, preserve this bar for all agents and keep entries concise.
