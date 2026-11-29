// PROTOTYPE (#134), never merged: runs in VS Code's extension host; activates Polyscope, whose activate() loads the
// user-supplied solclientjs when POLYSCOPE_PROTOTYPE_SOLCLIENT is set, and waits for what it wrote.
const vscode = require('vscode')
const { existsSync } = require('node:fs')
exports.run = async () => {
  await vscode.extensions.getExtension('ducttapeworks.polyscope').activate()
  for (let i = 0; i < 100 && !existsSync(process.env.POLYSCOPE_PROTOTYPE_OUT); i++) await new Promise((r) => setTimeout(r, 200))
}
