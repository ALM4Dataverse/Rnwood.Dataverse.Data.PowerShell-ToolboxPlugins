# Screenshot inventory

Every user-visible screen must have a current screenshot checked into `docs/images/screens/`.
Screenshots are part of the user documentation and are reviewed with the code that changes them.
Maintainers must capture every new or changed screen and state, including success, empty, loading,
signed-out and error states, before a pull request is merged.

| Screen | File | Update when |
| --- | --- | --- |
| ToolBox starting / consent | `docs/images/screens/pptb-starting.png` | Worker startup, consent or error copy changes |
| ToolBox workspace | `docs/images/screens/pptb-workspace.png` | Header, editor, terminal, help or theme changes |
| ToolBox workspace — changed connection | `docs/images/screens/pptb-connections.png` | Console tab, connection switch or Run behavior changes |
| ToolBox console completion | `docs/images/screens/pptb-completion.png` | Completion popup or terminal input changes |
| ToolBox gallery — signed out | `docs/images/screens/pptb-gallery-signin.png` | Sign-in prompt or auth copy changes |
| ToolBox gallery — list | `docs/images/screens/pptb-gallery.png` | Gallery layout, list cards or filters change |
| ToolBox gallery — detail | `docs/images/screens/pptb-gallery-detail.png` | Detail layout, script card or comments change |
| ToolBox gallery — share/edit | `docs/images/screens/pptb-gallery-editor.png` | Share/edit form changes |
| XrmToolBox tool list | `docs/images/screens/xrmtoolbox-tools.png` | Plugin packaging, title, icon or version changes |
| XrmToolBox workspace — connected | `docs/images/screens/xrmtoolbox-connected.png` | Header, host token connection or workspace UI changes |

## Capturing

- Use a developer build with the local NuGet feed and a local test connection.
- Do not include tokens, tenant IDs, email addresses or customer data. Use a test environment.
- Capture the whole window at its normal size; do not crop away the tool header or status.
- Update the table and the image in the same pull request as the UI change.
- Keep the previous image only when the inventory explicitly needs a historical comparison.
