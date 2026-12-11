# Changelog

## 0.1.0

- Initial Power Platform ToolBox port of the XrmToolBox PowerShell Scripting Workspace, released as the
  Dataverse PowerShell Scripting Workspace.
- Interactive PowerShell 7 console tabs with Ctrl+Space completion, Monaco editor completion, and command help.
- A single workspace header using the Rnwood.Dataverse.Data.PowerShell module icon.
- Uses the Dataverse connection selected in ToolBox with explicit WAM or interactive sign-in.
- Bundles the released Rnwood.Dataverse.Data.PowerShell module for PowerShell 7 on .NET 8 and .NET 10.
- Packs the module and workspace UI once, keeping the worker NuGet package near 53 MB.
- Sets `$ConfirmPreference = 'Medium'` by default so destructive module commands prompt, with
  `Set-RnwoodWorkspaceConfirmation` and `Reset-RnwoodWorkspaceConfirmation` to change the level.
