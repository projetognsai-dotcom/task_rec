# run → data

Nothing is blocking. One small thing would make the run log line and the history more exact.

## Keep the number of clients that were not run (`stopped`)
`TR.run` now sends `runs.add(taskId, run)` with an extra field `stopped` (number of rows that did not run
because the person pressed "Parar", or the vault was not opened). In a batch, `fail` counts only real errors,
and every row keeps its own `status: 'ok' | 'fail' | 'stopped'`.

`normRun` builds a fixed object, so `stopped` is dropped. The rows still have it, and the history modal
counts it from them, so nothing breaks. Two small requests:

1. Keep `stopped` in `normRun` (`stopped: r.stopped ?? rows.filter((x) => x.status === 'stopped').length`).
2. Mention it in `runSummary`, for example `executou para 3 clientes — 1 concluída, 2 não executados`. Today a
   stopped batch logs `executou para 3 clientes — 0 concluídas`.

For a single run that was stopped, `TR.run` still sends `fail: 1`, so the log does not say "concluída".
