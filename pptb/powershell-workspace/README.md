# Dataverse PowerShell Scripting Workspace

Script/automate Dataverse actions using
[Rnwood.Dataverse.Data.PowerShell](https://github.com/rnwood/Rnwood.Dataverse.Data.PowerShell)
inside [Power Platform ToolBox](https://www.powerplatformtoolbox.com/).

The workspace opens a full PowerShell 7 console, a multi-tab Monaco script editor with live module
completion, and a help browser for the loaded commands. The module is bundled with the tool; you do
not need to install it separately.

## Install and start

1. Install **Dataverse PowerShell Scripting Workspace** from the ToolBox marketplace.
2. Select the Dataverse connection you want to use in ToolBox.
3. Open the tool and click **Start workspace**.
4. If ToolBox asks for native worker permission, review and allow it.
5. Click **Connect** in the workspace header to sign in. Windows tries Windows Account Manager first
   and falls back to the interactive browser. macOS and Linux use the interactive browser.

The first launch can take a few seconds while the module and completion host load. The status bar
shows the module version and the loopback port.

## Console

The console is a real PowerShell 7 terminal. Each console tab is an independent session with the
module imported.

- <kbd>Ctrl</kbd>+<kbd>C</kbd> cancels the current command.
- <kbd>Tab</kbd> completes inline.
- <kbd>Ctrl</kbd>+<kbd>R</kbd> searches command history.
- Use the **+** tab to open another session.

## Editor

- <kbd>Ctrl</kbd>+<kbd>Space</kbd> shows completion from the loaded module.
- <kbd>Ctrl</kbd>+<kbd>Enter</kbd> or **Run** executes the current script in the active console.
- **Open** and **Save** exchange `.ps1` files with your computer.
- Script tabs are remembered between launches in the workspace settings.

## Help

Select a command in the Help pane to see its syntax, parameters and examples. The command list comes
from the loaded module, so it matches what the console can run.

## Confirmation and destructive actions

The workspace uses PowerShell's built-in confirmation system. After importing the module it sets:

```powershell
$ConfirmPreference = 'Medium'
```

The module's mutation commands (`Set-DataverseRecord`, `Remove-DataverseRecord`,
`Invoke-DataverseSql`, metadata and solution changes) declare `ConfirmImpact.Medium`, so they ask
before they make changes. This is the **Standard** level and the default.

Change it from the console at any time:

```powershell
Set-RnwoodWorkspaceConfirmation -Level Standard           # Medium, the default
Set-RnwoodWorkspaceConfirmation -Level PowerShellDefault  # High, normal PowerShell behaviour
Set-RnwoodWorkspaceConfirmation -Level None               # no prompts
Reset-RnwoodWorkspaceConfirmation                         # back to Standard
Get-RnwoodWorkspaceConfirmation                           # current level
```

Use `-Confirm:$false` on an individual command when you intentionally want to skip its prompt, or
set `PowerShellDefault`/`None` for the session. Typed console input runs immediately apart from these
PowerShell prompts. Use the editor when you want a reviewed script.

## Requirements

- Power Platform ToolBox Desktop 1.2.8 or later.
- .NET 10 runtime.
- PowerShell 7 or later.

## Troubleshooting

- **The worker package was not found.** The worker is published separately from the npm tool. Install
  the matching `Rnwood.Dataverse.Data.PowerShell.ToolboxWorker` version, or use a ToolBox developer
  build with a local NuGet feed.
- **PowerShell 7 was not found.** Install PowerShell 7 and restart ToolBox.
- **Sign-in did not complete.** Run `Connect-DataverseWorkspace` in the console to retry, or use
  `Get-DataverseConnection -Url '<environment>' -Interactive -SetAsDefault`.
- **The workspace did not load.** Close and reopen the tool. The worker log is written to the tool's
  developer console and to the workspace folder under your local application data.

## License

MIT.
