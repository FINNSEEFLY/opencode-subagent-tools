# opencode-subagent-tools

Four tools for OpenCode V2 let an agent inspect and message subagent sessions. Use them to list children and usage, read a bounded activity snapshot, or send a steer, queue, or context message.

> Plugin ID: `subagent-tools`. Default tool namespace: `subagent`.

Requires OpenCode 2.4.6+; tested against 2.6.6.

## Quick start

```sh
opencode plugin add opencode-subagent-tools
```

GitHub:

```sh
opencode plugin add github:finnseefly/opencode-subagent-tools
```

After install, run `opencode reload` and ask the agent to call `subagent_list`. For manual/local installation, see [installation](docs/installation.md).

## Tools

| Tool | What it does |
| --- | --- |
| `subagent_list` | List child sessions with status, activity, age, cost, and token usage. |
| `subagent_usage` | Read cost, tokens, current context, status, and activity for a session. |
| `subagent_activity` | Read a bounded snapshot: state, background work, pending permissions, tools, last text, last error, compaction summary. |
| `subagent_send` | Send a steer, queue, or context message to a session. |

The plugin also registers a `subagent-tools` skill with operational guidance. Tool names above use the default `subagent` namespace; change the `namespace` option to use a different prefix. Each tool returns text or JSON by default; use `allowedOutputFormats` to allow only one format. See the [tool reference](docs/reference.md) for inputs, outputs, formats, and defaults.

## Configuration

A minimal example; every option is optional and the values shown are defaults. See [configuration](docs/configuration.md) for all options, limits, ranges, and examples.

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-subagent-tools",
      "options": {
        "enforcePermissions": true,
        "sessionControlPolicy": "descendants",
        "readPolicy": "descendants",
      },
    },
  ],
}
```

`send` is the only mutating tool. It uses the `subagent.control` permission action, and the default policies limit access to the caller's subtree. See the [security model](docs/security-model.md) for policy rules and how to add an `ask` or `deny` rule for approval.

## Documentation

- [Installation](docs/installation.md)
- [Configuration](docs/configuration.md)
- [Tool reference](docs/reference.md)
- [Security model](docs/security-model.md)
- [Security policy](SECURITY.md)
- [Limitations](docs/limitations.md)
- [Development](docs/development.md)
- [Changelog](CHANGELOG.md)

## License

MIT. See [LICENSE](./LICENSE).
