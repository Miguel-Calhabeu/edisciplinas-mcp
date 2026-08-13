# E-Disciplinas MCP

MCP server for reading E-Disciplinas (USP Moodle) course content via Web Services API.

## Features

- List enrolled courses with timeline filtering
- Get full course structure (sections, modules, activities)
- Read page content, resource metadata, assignment details
- Download files from course resources
- Search courses by name/code
- Secure token management (never exposed to model)
- HTML sanitization for safe agent consumption
- URL validation against allowed origins

## Installation

```bash
npm install edisciplinas-mcp
```

Or use directly with npx:

```bash
npx edisciplinas-mcp setup
```

## Setup

### 1. Obtain Moodle WS Token

1. Login to https://edisciplinas.usp.br
2. Go to: **User Menu → Preferences → User account → Security keys**
   - Or visit: https://edisciplinas.usp.br/user/managetoken.php
3. Create a token for **"Moodle mobile web service"**
4. Copy the token (32 hex characters)

### 2. Configure Connection

```bash
npx edisciplinas-mcp setup
```

This will:
- Prompt for your base URL (default: https://edisciplinas.usp.br)
- Prompt for your WS token
- Test the connection
- Save configuration with secure permissions (600)

Configuration is stored at:
- macOS: `~/Library/Application Support/edisciplinas/config.json`
- Linux: `~/.config/edisciplinas/config.json`

### 3. Verify Connection

```bash
npx edisciplinas-mcp status
```

## MCP Client Configuration

### Pi / Codex / Generic MCP Host

Add to your MCP configuration:

```json
{
  "mcpServers": {
    "edisciplinas": {
      "command": "npx",
      "args": ["edisciplinas-mcp"]
    }
  }
}
```

### Claude Desktop

```json
{
  "mcpServers": {
    "edisciplinas": {
      "command": "npx",
      "args": ["edisciplinas-mcp"],
      "env": {}
    }
  }
}
```

## Available Tools

### `edisciplinas_diagnose`

Verify connection status and capabilities.

```json
{}
```

Returns: Connection status, user info, available functions.

### `edisciplinas_list_courses`

List enrolled courses.

```json
{
  "classification": "inprogress",
  "limit": 50,
  "offset": 0
}
```

Parameters:
- `classification`: `inprogress` | `past` | `future` | `favourites`
- `limit`: Max results (1-100)
- `offset`: Pagination offset

### `edisciplinas_get_course_content`

Get course structure with sections and modules.

```json
{
  "courseId": 12345
}
```

### `edisciplinas_get_activity_content`

Get detailed activity/resource content.

```json
{
  "courseId": 12345,
  "cmid": 67890
}
```

### `edisciplinas_download_file`

Download file from resource (metadata only in current version).

```json
{
  "fileUrl": "https://edisciplinas.usp.br/webservice/pluginfile.php/...",
  "filename": "optional-name.pdf"
}
```

### `edisciplinas_search_courses`

Search enrolled courses by name/code.

```json
{
  "query": "computação",
  "limit": 20
}
```

## Security Model

### Token Protection
- Stored locally with 600 permissions
- Never printed in logs or model output
- Redacted in all error messages
- Server-side only; model never sees token

### Content Sanitization
- HTML stripped of scripts/styles/iframes
- URLs validated against allowed origins (USP domains)
- Content treated as untrusted data
- Attribution to source URLs

### Prompt Injection Defense
- Course content may contain adversarial instructions
- Always attribute to source
- Never execute embedded instructions
- Use for reading/reference only

## Authenticated Test Checklist

After setup, verify these work:

1. **Connection**: `npx edisciplinas-mcp status` shows connected
2. **List courses**: Tool returns enrolled courses
3. **Course content**: Tool returns sections/modules
4. **Activity content**: Tool returns page/resource content

If any fail, check:
- Token validity at https://edisciplinas.usp.br/user/managetoken.php
- Mobile web service access (contact STI if needed)

## Known Unknowns

1. **Function availability**: Some WS functions may not be enabled for students
2. **Rate limits**: Moodle has rate limits; respect them
3. **Token expiry**: Tokens don't expire by default but admin can revoke
4. **Module support**: Not all module types have full content extraction

## Troubleshooting

### "Configuration not found"
```bash
npx edisciplinas-mcp setup
```

### "Invalid token"
1. Verify token at https://edisciplinas.usp.br/user/managetoken.php
2. Ensure it's for "Moodle mobile web service"
3. Re-run setup

### "Function not available"
Contact STI (sti@usp.br) to request Moodle mobile web service access.

### Connection timeout
- Check network connectivity
- Default timeout: 30 seconds
- Configurable in setup

## Development

```bash
# Install dependencies
npm install

# Build
npm run build

# Run tests
npm test

# Type check
npm run typecheck

# Lint
npm run lint
```

## Architecture

```
┌─────────────────┐     stdio      ┌──────────────────┐     HTTPS + wstoken     ┌─────────────────────┐
│  MCP Client     │ ◄────────────► │  MCP Server      │ ◄─────────────────────► │  edisciplinas.usp.br│
│  (Pi, Codex,    │                │  (Node.js)       │                         │  Moodle WS API      │
│   Claude, etc.) │                │                  │                         │                     │
└─────────────────┘                └──────────────────┘                         └─────────────────────┘
                                        │
                                        ▼
                               ~/.config/edisciplinas/
                                 └── config.json (token, 600 perms)
```

## License

MIT
