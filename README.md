# Rnwood.Dataverse.Data.PowerShell ToolBox Plugins

Script/automate Dataverse actions using the
[Rnwood.Dataverse.Data.PowerShell](https://github.com/rnwood/Rnwood.Dataverse.Data.PowerShell)
module inside [Power Platform ToolBox](https://www.powerplatformtoolbox.com/).

Read the documentation at [alm4dataverse.github.io/powershell-toolbox](https://alm4dataverse.github.io/powershell-toolbox/).

The tool is **Dataverse PowerShell Scripting Workspace**. It gives you:

- an interactive PowerShell 7 console with tabs and Ctrl+Space completion;
- a Monaco script editor with live module completion, Run, Open and Save;
- a help browser with syntax, parameters and examples from the loaded module, which follows the
  editor cursor and highlights the parameter in use (with a **Follow cursor** switch);
- a GitHub Discussions script gallery with search, tags, detail, comments, voting, submit/edit and
  load-to-editor;
- automatic use of the Dataverse environment selected in ToolBox;
- the released Rnwood module bundled in a .NET 10 worker, so there is no separate module install.

Loaded in a ToolBox developer build with a local test connection:

![Dataverse PowerShell Scripting Workspace loaded in Power Platform ToolBox](docs/images/pptb-workspace.png)

## How it works

```
Power Platform ToolBox Desktop
  └─ Dataverse PowerShell Scripting Workspace (React tool)
       └─ native .NET 10 worker (NuGet tool)
            ├─ loopback HTTP + WebSocket workspace
            │    ├─ xterm.js console
            │    ├─ Monaco editor
            │    └─ help pane
            └─ PowerShell 7 child processes
                 └─ bundled Rnwood.Dataverse.Data.PowerShell module
```

The worker chooses a free loopback port and serves the workspace behind a short-lived bearer token.
The ToolBox tool checks that the returned URL is on the loopback interface and then embeds the
workspace in an iframe. The workspace reuses the connection selected in ToolBox; its access token is
handed only to the local worker process and is never written to workspace files. On macOS and Linux
it uses interactive browser sign-in when no host token is available.

## Changing connections

When you select a different environment in the host, existing console tabs keep the connection they
were created with and show its name in brackets, for example `PowerShell 1 (ALM4D-DEV)`. New console
tabs, the script editor, completion and Run use the newly selected environment. Run always opens a
fresh console tab for the selected script.

## Safety

The workspace sets PowerShell's built-in `$ConfirmPreference` to `Medium` after importing the module.
The module's mutation commands (`Set-DataverseRecord`, `Remove-DataverseRecord`,
`Invoke-DataverseSql`, metadata and solution changes) declare `ConfirmImpact.Medium`, so they prompt
inside the console by default:

```
Are you sure you want to perform this action?
[Y] Yes  [A] Yes to All  [N] No  [L] No to All  [S] Suspend  [?] Help
```

Each script tab has a **Confirm** list in the editor toolbar. New tabs start at `Medium`; choose
`None`, `Low`, `Medium` or `High` (`High` is PowerShell's normal default). The selected level is
applied when the script runs in its new console. Inside a console you can still set
`$ConfirmPreference` directly.

## Requirements

- Power Platform ToolBox Desktop 1.2.8 or later.
- .NET 10 runtime (the worker targets `net10.0`; a later major runtime is allowed by roll-forward).
- PowerShell 7 or later (`pwsh`) on `PATH` or in a standard install location.
- A Dataverse connection in ToolBox.

## Repository layout

- `pptb/powershell-workspace/` - Power Platform ToolBox tool (React + Vite).
- `workspace/` - the loopback workspace UI served by the worker (Monaco + xterm.js).
- `worker/Rnwood.Dataverse.Data.PowerShell.ToolboxWorker/` - .NET 10 worker, HTTP/WebSocket host,
  PowerShell sessions, completion host and gallery API.
- `shared/Rnwood.Dataverse.Data.PowerShell.ScriptGallery/` - shared GitHub Discussions gallery
  client and models used by ToolBox and the XrmToolBox plugin.
- `xrmtoolbox/` - the migrated XrmToolBox plugin loader, plugin and host projects.
- `scripts/build.ps1` - builds the UI, prepares the module payload and packs the worker.
- `scripts/build-xrmtoolbox.ps1` - prepares the module payload and packs the XrmToolBox NuGet package.
- `tests/` - worker smoke test.
- `docs/development.md` - build, test and local ToolBox instructions.

## Build and test

```powershell
npm install
pwsh -NoProfile -File scripts/build.ps1
```

The build downloads the pinned `Rnwood.Dataverse.Data.PowerShell` module from PowerShell Gallery
(`4.0.0` by default), copies the `net8.0` payload into the worker, builds the UI and
creates `artifacts/worker/Rnwood.Dataverse.Data.PowerShell.ToolboxWorker.0.1.0.nupkg`.

Set `RNWOOD_MODULE_PATH` to a local module build to skip the download.

The migrated XrmToolBox package keeps the existing NuGet package ID and is built on Windows with:

```powershell
pwsh -NoProfile -File scripts/build-xrmtoolbox.ps1 -ModuleVersion 4.0.0 -Version 4.0.0
```

## License

MIT. The bundled Rnwood module is MIT-licensed by Rob Wood and project contributors. Portions of
the Web API proxy research were informed by the MIT-licensed SQL 4 CDS project; the current version
uses explicit PowerShell sign-in and does not include that proxy.

## Support

Report bugs and feature requests in
[this repository's issues](https://github.com/ALM4Dataverse/Rnwood.Dataverse.Data.PowerShell-ToolboxPlugins/issues).
Security reports should follow the [security policy](./SECURITY.md).
