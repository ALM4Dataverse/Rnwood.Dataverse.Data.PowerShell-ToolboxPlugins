# Security policy

Report suspected vulnerabilities privately to the maintainers listed in `package.json`. Do not open
a public issue for a security report.

The workspace runs native code as the current user. The worker is not an operating-system sandbox.
It can access files and the network and starts PowerShell 7 child processes. The loopback workspace
uses a short-lived bearer token and is bound to `127.0.0.1` or `localhost` only. The static UI shell
assets load without that token because they are served to a cross-origin iframe; every API and
terminal request still requires the token. ToolBox access tokens are never sent to the worker; the
user signs in explicitly in PowerShell.
