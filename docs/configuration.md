# Configuration

Pass options in the `options` object of a `plugins` entry in `opencode.json(c)`. Options belong to the entry that loads the plugin and are read from `ctx.options` during `setup`. See [installation](installation.md) for loading forms, path rules, config scopes, and duplicate-ID handling.

## Default example

The example shows every option at its default value and uses the npm package name. You can omit any option you do not need. For a local checkout, use the directory path instead; see [installation](installation.md#from-a-local-directory-package).

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-subagent-tools",
      "options": {
        "namespace": "subagent",
        "enforcePermissions": true,
        "sessionControlPolicy": "descendants",
        "readPolicy": "descendants",
        "allowedOutputFormats": ["text", "json"],
        "registerSkill": true,
        "limits": {
          "maxDiscoveryNodes": 200,
          "maxDiscoveryDepth": 8,
          "maxDiscoveryPages": 5,
          "maxListRows": 20,
          "maxTextLength": 16000,
        },
      },
    },
  ],
}
```

## Options

| Option | Type | Default | Effect |
| --- | --- | --- | --- |
| `namespace` | string | `"subagent"` | Tool namespace. Tools become `<namespace>_list`, `<namespace>_usage`, `<namespace>_activity`, and `<namespace>_send`. |
| `enforcePermissions` | boolean | `true` | Checks every mutation with `ctx.permission.assert`. Set to `false` to skip permission evaluation. See [permissions](security-model.md#permissions). |
| `sessionControlPolicy` | string | `"descendants"` | Which sessions `send` may target: `"descendants"`, `"all-except-ancestors"`, or `"all"`. See [session control policy](security-model.md#session-control-policy). |
| `readPolicy` | string | `"descendants"` | Which sessions the read-only tools may inspect: `"none"`, `"descendants"`, or `"all"`. Exact and case-sensitive; an invalid value falls back to `"descendants"`. See [read policy](security-model.md#read-policy). |
| `allowedOutputFormats` | string[] | `["text", "json"]` | Formats the tools may return. `["text"]` returns text only; `["json"]` always returns structured output. When both are allowed, tools also accept a per-call `format`; with one format the input is omitted. Unknown values are ignored; a non-array, an empty list, or a list with no recognized values falls back to the default, while a partially valid list keeps the recognized values. |
| `registerSkill` | boolean | `true` | Registers the bundled `SKILL.md` as a skill for the model. Set to `false` to skip skill registration; the tools still work. |

## Limits

All limits are integers and are clamped to the allowed range. Invalid values fall back to the default.

| Option | Default | Range | Effect |
| --- | --- | --- | --- |
| `maxDiscoveryNodes` | `200` | 1–5000 | Maximum nodes visited in one server discovery pass. |
| `maxDiscoveryDepth` | `8` | 1–32 | Maximum parent-chain depth walked during discovery and verification. |
| `maxDiscoveryPages` | `5` | 1–50 | Maximum `session.list` pages requested per parent. |
| `maxListRows` | `20` | 1–50 | Maximum rows returned by `list` per call. |
| `maxTextLength` | `16000` | 1–32000 | Maximum text length in Unicode code points accepted by `send`. |

Raising the discovery limits increases the number of `session.list` calls and discovery latency.

## Power-user example

The example raises the discovery limits and adjusts the list and text limits.

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-subagent-tools",
      "options": {
        "limits": {
          "maxDiscoveryNodes": 1000,
          "maxDiscoveryDepth": 16,
          "maxDiscoveryPages": 10,
          "maxListRows": 50,
          "maxTextLength": 24000,
        },
      },
    },
  ],
}
```
