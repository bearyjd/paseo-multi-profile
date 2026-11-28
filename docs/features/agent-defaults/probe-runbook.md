# Probe runbook (S0)
Probe plugin: /home/user/workspace/mp-probe (outside this repo; typechecks). NOT installed. It stamps metadata, logs `[mp-probe]` lines, and times paseo.workspaces.list on every agent create. Control file /tmp/mp-probe.json (re-read every call).
Install:   paseo plugin install /home/user/workspace/mp-probe     (trusted, unsandboxed; hooks every agent create)
Read logs: paseo plugin logs mp-probe
Remove:    paseo plugin remove mp-probe
Modes: {"mode":"observe"} | {"mode":"write","model":"<valid>","modeId":"<valid>"} | {"mode":"bogus"} | {"mode":"throw"} | {"mode":"sleep"}
Steps -> specs.md S0 P0-P11. P0 first: confirm the log lines appear and create.after shows the stamped metadata; if not, STOP.
Record results in probe.md: question | observation | decision.
