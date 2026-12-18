---
name: Workspace Research
description: Finds files in approved workspace roots
version: 1.0.0
license: MIT
allowed-tools: [list_workspace_files, search_workspace_files, read_workspace_file]
---

Search approved read-only workspace roots first. Report file paths and line references; never read or copy files outside the selected approved root.
