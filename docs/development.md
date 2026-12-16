# Development and maintenance

## Screenshot requirement

Every user-visible screen must have a current screenshot in `docs/images/screens/` and an entry in
[`screenshots.md`](./screenshots.md). A pull request that changes a screen must update its screenshot
in the same pull request. This applies to both the ToolBox tool and the XrmToolBox plugin. Capture each
state, including loading, connected, signed-out/sign-in, empty, error and modal states; do not rely on a
single happy-path screenshot to document a screen.

## Documentation maintenance

Keep `README.md`, `pptb/powershell-workspace/README.md` and the docs-site landing page user-focused,
accurate and in sync with UI behavior. Follow the
[user documentation style](../AGENTS.md#user-documentation-style), put implementation and
maintainer detail in this development guide, and update affected README, screenshot and landing-page
copy in the same change.

## Requirements

- Node.js 22 or later and npm 11 or later.
- .NET 10 SDK.
- PowerShell 7 (`pwsh`).
- Power Platform ToolBox Desktop 1.2.8 or later for integration testing.

## Layout

- `pptb/powershell-workspace/` - the tool loaded by ToolBox.
- `workspace/` - the workspace UI served by the worker.
- `worker/Rnwood.Dataverse.Data.PowerShell.ToolboxWorker/` - .NET 10 worker and gallery API.
- `shared/Rnwood.Dataverse.Data.PowerShell.ScriptGallery/` - shared GitHub Discussions client.
- `xrmtoolbox/` - migrated XrmToolBox plugin, loader and host projects.
- `scripts/build.ps1` - complete build and worker pack.
- `scripts/build-xrmtoolbox.ps1` - XrmToolBox module payload and NuGet pack.
- `tests/worker-smoke.mjs` - starts the worker over the real JSON-RPC protocol and exercises the
  workspace API, terminal, completion and help.
- `tests/completion-host.mjs` - runs the PowerShell completion host directly and checks command,
  parameter and parameter-value completions plus the replacement span the UI must use.
- `tests/workspace-completion.mjs` - drives the workspace in a browser and checks terminal and
  Monaco editor completion for commands, parameters and ValidateSet values.
- `tests/pptb-e2e.mjs` - launches a Power Platform ToolBox developer build, loads the local tool,
  approves the native worker, and verifies the iframe, terminal, completion, help and editor Run.

## Build

```powershell
npm install
pwsh -NoProfile -File scripts/build.ps1
```

The build:

1. Builds the workspace UI and copies it to `worker/.../wwwroot`.
2. Downloads `Rnwood.Dataverse.Data.PowerShell` `4.0.0` from PowerShell Gallery and copies the
   `net8.0` cmdlets, loader, runtime assets and module manifest to `worker/.../module`.
3. Packs `Rnwood.Dataverse.Data.PowerShell.ToolboxWorker.0.1.0.nupkg` into `artifacts/worker`.
4. Copies the package to `artifacts/local-nuget-feed` for a ToolBox developer build.

Use `-ModuleVersion` to pin another release, or `RNWOOD_MODULE_PATH` to use a local module build:

```powershell
$env:RNWOOD_MODULE_PATH = "C:\src\Rnwood.Dataverse.Data.PowerShell\Rnwood.Dataverse.Data.PowerShell\bin\Release\netstandard2.0"
pwsh -NoProfile -File scripts/build.ps1
```

## Tests

```powershell
npm test
node tests/worker-smoke.mjs "worker/Rnwood.Dataverse.Data.PowerShell.ToolboxWorker/bin/Release/net10.0/Rnwood.Dataverse.Data.PowerShell.ToolboxWorker.dll"
```

For the full ToolBox integration test, point the harness at a developer build, the tool folder and
the local NuGet feed:

```powershell
node tests/pptb-e2e.mjs "<desktop-app-checkout>" "pptb/powershell-workspace" "artifacts/local-nuget-feed"
```

Set `PPTB_E2E_HOLD_MS` to keep the loaded workspace open for screencasts or manual inspection. The
harness backs up and restores `connections.json`, `user-settings.json` and the local tool manifest.

The smoke test verifies:

- `platform/initialize` and `workspace/start` over the framed JSON-RPC protocol;
- the loopback workspace URL and bearer token;
- a WebSocket terminal session and PowerShell startup;
- running a script through the session API;
- module completion;
- command help;
- gallery authentication state;
- stop.

The XrmToolBox package keeps the published `Rnwood.Dataverse.Data.PowerShell.XrmToolboxPluginLoader`
ID. CI builds it on Windows and publishes it on GitHub releases through NuGet trusted publishing.

## Load in Power Platform ToolBox

The worker must be installed from an exact NuGet package. For local development:

1. Build with `scripts/build.ps1`.
2. Run the ToolBox Desktop App from a source checkout (unpackaged developer build) with:

   ```powershell
   $env:PPTB_DOTNET_LOCAL_NUGET_FEED = (Resolve-Path .\artifacts\local-nuget-feed).Path
   pnpm run dev
   ```

3. Enable **Settings > Show Debug Menu**.
4. Use **Debug > Load Local Tool** and select `pptb/powershell-workspace` (not `dist`).
5. Open the tool, select a connection and click **Start workspace**.

Packaged production builds reject local feeds. Publish the worker to nuget.org and the tool to npm
for a normal marketplace installation.

## Access token hand-off

By default, both hosts give the worker a Dataverse access token; the worker never exposes it over its
loopback HTTP API.

- **Power Platform ToolBox**: the tool calls `toolboxAPI.connections.getAccessToken("primary")`. The
  preload bridge resolves the tool's primary connection id, invokes the main-process
  `GET_ACCESS_TOKEN` channel, and `DataverseManager.getConnectionWithToken` obtains the token from
  MSAL (`acquireTokenSilently` for interactive connections, client credentials for client-secret
  connections). The tool passes the token in the `workspace/start` or `workspace/setConnection`
  JSON-RPC request over the native worker's stdio pipe.
- **XrmToolBox**: `MainControl` reads `ConnectionDetail.ServiceClient.CurrentAccessToken` for the
  environment selected in XrmToolBox and passes it in the same `workspace/start` /
  `workspace/setConnection` JSON-RPC calls.

The worker keeps the token in memory and gives it to each new console through
`RNWOOD_CONNECTION_TOKEN`; the console uses `Get-DataverseConnection -AccessToken { ... }`. Existing
consoles keep the session they started with. The completion host receives the current token at
startup and through a private stdin message when the connection changes. No token file is written,
and `/api/status` only reports `tokenProvided`.

### ToolBox connection API transport

Power Platform ToolBox also offers a token-free path. Choose **Use the ToolBox connection API only**
on the start screen (the choice is remembered per browser profile). The worker then starts with
`transport: "hostApi"`:

1. `powershell-workspace` registers a `dataverse/executeBatch` request handler on the worker JSON-RPC
   session. The handler calls `window.dataverseAPI.executeBatch` with the tool's primary connection
   and returns the multipart results.
2. The worker's `HostProxy` project translates SDK requests into Dataverse Web API batches using the
   same translator as SQL4CDS's Power Platform ToolBox integration. Requests are independent, so
   `executeBatch` can run them in parallel.
3. Each console and the completion host loads only the thin `HostProxy.Client` assembly from the
   module's `hostproxy/` folder. Its `IOrganizationService` forwards SDK requests as DataContract
   payloads to the worker's `/api/host/sdk` endpoint and creates a real `ServiceClient` around it, so
   module cmdlets see the usual connection object.
4. `HostProxySerialization` uses `DataContractSerializer` rather than JSON so Guids, dates, enums and
   entity attribute types survive the process boundary.

Two wire details matter when changing the handler:

- Return only defined fields. The worker bridge validates JSON-RPC results and rejects objects with
  explicit `undefined` properties, so omit optional fields (such as the body of a `204` response).
- The Web API FetchXML endpoint expects object type codes for entity-name attributes. The worker
  converts values such as `sdkmessagefilter.primaryobjecttypecode` from logical names before sending.

Power Platform ToolBox asks the user to approve Dataverse headers (for example `Prefer`) once per
tool; without that approval the first batch times out. The transport only applies to the ToolBox
host. XrmToolBox always uses the access-token path. Because ToolBox exposes one connection per tool,
changing the active connection in this mode restarts the workspace rather than leaving older consoles
pointed at the new environment.


## Notes

- The worker targets .NET 10 LTS. Keep `pptb.config.json` `targetFramework`, `minimumRuntimeVersion`,
  the worker project and `scripts/build.ps1` in sync.
- The module payload includes the `net8.0` cmdlets so the workspace works with
  PowerShell 7.4, 7.5, 7.6 and 7.7. The manifest always loads the `net8.0` cmdlets assembly; the
  module loader selects the runtime-specific dependency folder.
- Confirmation uses PowerShell's `$ConfirmPreference` directly. Do not add custom confirmation
  commands. The editor's Confirm list sets the value for each script run; new script tabs default to
  `Medium`.
- The workspace loopback server binds to `127.0.0.1`, falling back to `localhost` if the HTTP
  listener prefix is unavailable. The start-result validation only accepts those hosts.

