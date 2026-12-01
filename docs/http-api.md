# HTTP API

Mahuu includes a lightweight local HTTP JSON API server powered by Fairyfly's `http.serve`.

## Starting the Server

```sh
./mahuu --serve 4040
```

The server binds to `127.0.0.1` on the specified port (default `4040` if omitted) and logs:

```text
Mahuu server listening on http://127.0.0.1:4040
```

## Endpoints

### `GET /health`

Returns server status, version, active model, and provider.

```sh
curl http://127.0.0.1:4040/health
```

```json
{
  "ok": true,
  "version": "0.1.0",
  "model": "qwen3.5:4b",
  "provider": "ollama"
}
```

### `GET /v1/sessions`

Lists up to 25 recent sessions from `.mahuu/mahuu.db`.

```sh
curl http://127.0.0.1:4040/v1/sessions
```

```json
{
  "sessions": [
    {
      "id": "...",
      "cwd": "/path/to/workspace",
      "provider": "ollama",
      "model": "qwen3.5:4b",
      "title": "..."
    }
  ]
}
```

### `POST /v1/run`

Runs an agent turn against the workspace and returns the result JSON.

**Request body:**

| Field | Type | Required | Description |
|---|---|---|---|
| `prompt` | `string` | Yes | User prompt to execute |
| `sessionId` | `string` | No | Existing session ID to continue (creates a new session if omitted or not found) |
| `verify` | `string` | No | Verification command to run after edits for this request |

```sh
curl -X POST http://127.0.0.1:4040/v1/run \
  -H "Content-Type: application/json" \
  -d '{"prompt": "summarize the repo structure"}'
```

## Error Responses

- `400 Bad Request`: Invalid JSON body or missing `prompt` string (`{"error": "..."}`)
- `404 Not Found`: Unknown route (`{"error": "Not found"}`)
- `500 Internal Server Error`: Agent execution error (`{"error": "..."}`)
