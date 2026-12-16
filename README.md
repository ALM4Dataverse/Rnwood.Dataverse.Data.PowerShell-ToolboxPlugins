# Rnwood.Dataverse.Data.PowerShell ToolBox Plugins

Script and automate Dataverse actions using the
[Rnwood.Dataverse.Data.PowerShell](https://github.com/ALM4Dataverse/Rnwood.Dataverse.Data.PowerShell)
module inside [Power Platform ToolBox](https://www.powerplatformtoolbox.com/).

Read the documentation at [alm4dataverse.github.io/powershell-toolbox](https://alm4dataverse.github.io/powershell-toolbox/).

**Dataverse PowerShell Scripting Workspace** lets you:

- run PowerShell scripts in a tabbed console with cmdlet completion;
- write and run scripts in an editor with live cmdlet completion;
- look up cmdlet syntax, parameters and examples in a help pane;
- browse and search shared scripts in the script gallery, vote and comment, or share your own;
- use the Dataverse environment selected in Power Platform ToolBox automatically.

The module is included with the tool, so you do not need to install it separately.

![Dataverse PowerShell Scripting Workspace in Power Platform ToolBox](./docs/images/screens/pptb-workspace.png)

## Connections

The workspace uses the Dataverse environment selected in Power Platform ToolBox. When you select
a different environment, new console tabs, the script editor, completion and Run use it. Existing
console tabs keep the connection they were opened with and show its name in brackets. Run always
opens a fresh console tab for the selected script.

## Safety

Changing Dataverse data prompts for confirmation by default. Each script tab has a **Confirm**
list in the editor toolbar. Choose **None**, **Low**, **Medium** or **High** before running it.
New tabs start at **Medium**. You can still set `$ConfirmPreference` directly inside a console.

## Requirements

- Power Platform ToolBox Desktop 1.2.8 or later.
- .NET 10 runtime.
- PowerShell 7 or later (`pwsh`) installed on `PATH` or in a standard install location.
- A Dataverse connection in Power Platform ToolBox.

## License

MIT. The included Rnwood module is MIT-licensed by Rob Wood and project contributors.

## Support

Report bugs and feature requests in
[this repository's issues](https://github.com/ALM4Dataverse/Rnwood.Dataverse.Data.PowerShell-ToolboxPlugins/issues).
Security reports should follow the [security policy](./SECURITY.md).
