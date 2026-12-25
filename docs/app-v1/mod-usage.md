# `agents.usage`

Read one provider's **account quota**. Per-run token and cost data are available
separately through `runs.list`. Add `"agents.usage"` to the mod manifest's
`operations` array. In an enabled mod, call it through the SDK:

```js
const usage = await window.bottleneckMod.api.call("agents.usage", {
  provider: "codex",
});
```

The request is an object with one required field, `provider`. Accepted values
in this checkout are `claude`, `codex`, `grok`, `antigravity`, `opencode`,
and `custom`.

Example SDK result with both windows:

```json
{
  "provider": "codex",
  "checkedAt": 1798056000000,
  "observedAt": 1798055700000,
  "primary": { "usedPercent": 32, "resetsAt": 1798059600000 },
  "weekly": { "usedPercent": 74, "resetsAt": 1798315200000 },
  "detail": "From the official Codex quota report in local session logs."
}
```

All six response keys are present. Timestamps are UTC Unix epoch milliseconds.

| Field | Meaning |
| --- | --- |
| `provider` | Provider requested by the caller. |
| `checkedAt` | When Bottleneck started this check. |
| `observedAt` | When the report was recorded or read, depending on the provider. It is `null` when there is no observation and can be older than the check, especially for Codex. A Codex observation can still be present after its windows expire. |
| `primary` | The provider's primary allowance window, or `null`. Its duration varies. |
| `weekly` | The weekly allowance window, or `null`. |
| `detail` | Human-readable source or availability text for display. Its wording can change. |

Each window has `usedPercent`, a number from 0 through 100, and `resetsAt`,
an integer timestamp. Zero means a reported window has used 0% of its
allowance. A null window means there is no usable reading for that window.

| Provider | Current behavior |
| --- | --- |
| Codex | Reads local quota reports. Maps five-hour and weekly windows by duration and omits expired windows. |
| Claude | Reads the CLI usage report. A session window, a weekly window, or both may be available, depending on the account. |
| Grok | Maps a weekly billing period to `weekly` or a monthly period to `primary`. |
| Antigravity | Reports the model group with the highest weekly usage in `weekly`. Other group readings appear as text in `detail`. |
| OpenCode and custom | Return null windows. |

Example SDK result when account usage is unavailable:

```json
{
  "provider": "opencode",
  "checkedAt": 1798056000000,
  "observedAt": null,
  "primary": null,
  "weekly": null,
  "detail": "Account usage is not available for this agent yet."
}
```

If both windows are null, display an unavailable state. Handle promise
rejections separately for call failures, such as a missing manifest
declaration. The operation starts no model turn, but it can run a provider CLI
or scan local reports. Start with a check when the mod is visible and offer a
refresh action. See the [usage implementation](../../app/src/main/agents/usage.ts)
and [usage tests](../../app/src/main/agents/usage.test.ts).
