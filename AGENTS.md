# Repository guidance

## User documentation style

User-facing documentation in this repository includes `README.md` and
`pptb/powershell-workspace/README.md`, plus the docs-site landing page in
`alm4dataverse.github.io/projects/powershell-toolbox`. Write these for people using the workspace:

- Use the product name **Dataverse PowerShell Scripting Workspace** (and identify XrmToolBox support
  accurately). Lead with installation, supported hosts/requirements, connections, the main
  features and actionable troubleshooting.
- Explain behavior plainly: when a browser sign-in prompt appears, how Connect/Reconnect works,
  that Run opens a fresh console tab, that the script gallery uses GitHub Discussions and requires
  GitHub sign-in to browse/load/vote/comment/share, and how None/Low/Medium/High confirmation levels
  actually prompt.
- Keep internal implementation detail out of user guides: do not expose worker/package-versus-npm
  internals, `$ConfirmPreference`/`ConfirmImpact` implementation notes, Monaco/completion-host/
  loopback-port mechanics, developer feeds or build/test instructions unless the user must act.
  Keep contributor detail in `docs/development.md` and `docs/screenshots.md`.
- Do not put maintainer steps, build commands, developer-menu instructions or maintainer links in
  user READMEs or on the landing page. Keep README and landing-page headings/anchors/links aligned,
  and use only real screenshots from the repository for landing-page captions.
- Keep package metadata and user-facing links on the documentation version that matches the package
  release (using the versioned docs path when release tags exist). Keep release preparation metadata
  and package files aligned when the version changes.
- When UI text, connection behavior, confirmation behavior, requirements, install steps or
  screenshots change, update every affected README, screenshot, landing page and metadata in the
  same change. Validate Markdown links, heading anchors, code fences and examples before merging.
