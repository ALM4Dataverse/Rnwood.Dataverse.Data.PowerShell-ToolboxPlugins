# Dataverse PowerShell Scripting Workspace

Script and automate Dataverse actions using
[Rnwood.Dataverse.Data.PowerShell](https://github.com/ALM4Dataverse/Rnwood.Dataverse.Data.PowerShell)
inside [Power Platform ToolBox](https://www.powerplatformtoolbox.com/).

The workspace opens a full PowerShell 7 console, a multi-tab script editor with live module
completion, a help browser for loaded commands and a script gallery. The module is bundled with the
tool; you do not need to install it separately.

## Install and start

1. Install **Dataverse PowerShell Scripting Workspace** from the ToolBox marketplace.
2. Select the Dataverse connection you want to use in ToolBox.
3. Open the tool and click **Start workspace**.
4. If ToolBox asks for native worker permission, review and allow it.
5. If a browser sign-in prompt opens, approve it. If you need to retry, click **Connect** or
   **Reconnect** in the workspace header. On Windows, Web Account Manager is optional and may open
   behind the ToolBox window.

The first launch can take a few seconds while the workspace loads. The status bar shows the module
version and connection status.

## Console

The console is a real PowerShell 7 terminal. Each console tab is an independent session with the
module imported.

- <kbd>Ctrl</kbd>+<kbd>C</kbd> cancels the current command.
- <kbd>Tab</kbd> completes inline.
- <kbd>Ctrl</kbd>+<kbd>R</kbd> searches command history.
- Use the **+** tab to open another session.

## Editor

- <kbd>Ctrl</kbd>+<kbd>Space</kbd> shows completion from the loaded module.
- <kbd>Ctrl</kbd>+<kbd>Enter</kbd> or **Run** runs the current script in a new console tab bound to
  the current connection.
- **Open** and **Save** exchange `.ps1` files with your computer.
- Script tabs are remembered between launches in the workspace settings.

## Help

Select a command in the Help pane to see its syntax, parameters and examples. The command list comes
from the loaded module, so it matches what the console can run.

## Script gallery

Open **Script gallery** to browse and search community scripts from GitHub Discussions. Sign in with
GitHub to load a script into the editor, vote or comment on scripts, or share your own.

## Confirmation and destructive actions

PowerShell prompts before changing Dataverse data by default. Each script tab has a **Confirm** list
in the editor toolbar. Choose **None**, **Low**, **Medium** or **High** before running the script. New
tabs start at **Medium**.

The list follows PowerShell's confirmation levels for the module's data-changing commands:

| Level | When PowerShell asks before changing data |
| --- | --- |
| **None** | Never. |
| **Low** | Asks before low-, medium- and high-impact actions, including all module data changes. |
| **Medium** (default) | Asks before medium- and high-impact actions, including these module commands. |
| **High** | Uses PowerShell's normal default and does **not** prompt for these medium-impact module commands. |

The module's data-changing commands are medium-impact, so **High** prompts less than **Medium** for
these commands. Use `-Confirm:$false` on an individual command when you intentionally want to skip its
prompt. Typed console input runs immediately apart from these PowerShell prompts. Use the editor
when you want a reviewed script. Inside a console you can also set `$ConfirmPreference` directly.

## Requirements

- Power Platform ToolBox Desktop 1.2.8 or later on Windows or Linux, or XrmToolBox on Windows.
- .NET 10 runtime.
- PowerShell 7 or later.
- A Dataverse connection selected in the host application.

## Troubleshooting

- **The tool reports a missing component or does not start.** Update to the latest published tool
  version. If you use a custom or developer configuration, ask your administrator to install the
  matching components.
- **PowerShell 7 was not found.** Install PowerShell 7 and restart ToolBox.
- **Sign-in did not complete.** Use **Connect** or **Reconnect** in the workspace header. If it still
  fails, sign in to the connection in ToolBox, then start the workspace again.
- **The workspace did not load.** Close and reopen the tool. If it still fails, include the workspace
  log and the steps you took when reporting the issue.

## License

MIT.
