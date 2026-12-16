# Dataverse PowerShell Scripting Workspace

Script and automate Dataverse actions using the
[Rnwood.Dataverse.Data.PowerShell](https://github.com/ALM4Dataverse/Rnwood.Dataverse.Data.PowerShell)
module inside [Power Platform ToolBox](https://www.powerplatformtoolbox.com/) or XrmToolBox on
Windows.

Read the documentation at [alm4dataverse.github.io/powershell-toolbox](https://alm4dataverse.github.io/powershell-toolbox/).

**Dataverse PowerShell Scripting Workspace** lets you:

- run PowerShell scripts in a tabbed console with cmdlet completion;
- write and run scripts in a script editor with live cmdlet completion;
- look up cmdlet syntax, parameters and examples in a help pane;
- browse and search community scripts in the script gallery, load scripts into the editor, vote
  and comment, or share your own;
- use the Dataverse environment selected in the host application automatically.

The script gallery shows community scripts from GitHub Discussions. Sign in with GitHub to browse
and load scripts, vote or comment, and share your own.

The module is included with the tool, so you do not need to install it separately.

![Dataverse PowerShell Scripting Workspace in Power Platform ToolBox](./docs/images/screens/pptb-workspace.png)

## Install

- **Power Platform ToolBox Desktop (Windows or Linux):** install **Dataverse PowerShell Scripting
  Workspace** from the ToolBox marketplace.
- **XrmToolBox (Windows):** install **PowerShell Scripting Workspace** from the XrmToolBox Tool
  Library, select a Dataverse environment, and open the workspace.

## Connections

The workspace uses the Dataverse environment selected in Power Platform ToolBox or XrmToolBox. On
first use, complete the browser sign-in prompt if one opens. Use **Connect** or **Reconnect** in the
workspace header to retry if needed.

When you select a different environment, new console tabs, the script editor, completion and **Run**
use the new environment. Existing console tabs keep the connection they were opened with and show
its name in brackets. **Run** always opens a fresh console tab for the selected script.

## Safety

PowerShell prompts before changing Dataverse data by default. Each script tab has a **Confirm** list
in the editor toolbar. Choose **None**, **Low**, **Medium** or **High** before running it. New tabs
start at **Medium**.

The **Confirm** list follows PowerShell confirmation levels for the module's data-changing commands:

| Level | When PowerShell asks before changing data |
| --- | --- |
| **None** | Never. |
| **Low** | Asks before low-, medium- and high-impact actions, including all module data changes. |
| **Medium** (default) | Asks before medium- and high-impact actions, including these module commands. |
| **High** | Uses PowerShell's normal default and does **not** prompt for these medium-impact module commands. |

Use `-Confirm:$false` on an individual command when you intentionally want to skip its prompt. Typed
console input runs immediately apart from these PowerShell prompts. Use the editor when you want a
reviewed script. You can also set `$ConfirmPreference` directly inside a console.

## Script gallery

Open the **Script gallery** to browse and search community scripts from GitHub Discussions. Sign in
with GitHub to load a script into the editor, vote or comment on scripts, or share your own.

## Requirements

- **Power Platform ToolBox Desktop 1.2.8 or later** on Windows or Linux, or **XrmToolBox on
  Windows**.
- **.NET 10 runtime.**
- **PowerShell 7 or later** (`pwsh`) installed on `PATH` or in a standard install location.
- **A Dataverse connection** selected in the host application.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Tool reports a missing component or does not start | Update to the latest published tool version. If it still fails, report the issue and include the log file path. |
| PowerShell 7 was not found | Install PowerShell 7 and restart the host application. |
| Sign-in did not complete | Use **Connect** or **Reconnect** in the workspace header. If it still fails, sign in to the connection in the host application and start the workspace again. |
| The workspace did not load | Close and reopen the tool. If it still fails, include the workspace log and the steps you took when reporting the issue. |

## License

MIT. The included Rnwood module is MIT-licensed by Rob Wood and project contributors.

## Support

Report bugs and feature requests in
[this repository's issues](https://github.com/ALM4Dataverse/Rnwood.Dataverse.Data.PowerShell-ToolboxPlugins/issues).
Security reports should follow the [security policy](./SECURITY.md).
