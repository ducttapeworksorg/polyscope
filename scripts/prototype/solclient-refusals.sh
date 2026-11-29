#!/bin/sh
# PROTOTYPE (#134), never merged: the folders the identity check was tried on (POLYSCOPE_PROTOTYPE_BAD), besides
# the repo's node_modules/react and a missing /tmp/nowhere.
set -eu
mkdir -p /tmp/bad-solclient/old /tmp/bad-solclient/fake
echo '{"name":"solclientjs","version":"9.0.0","main":"index.js"}' > /tmp/bad-solclient/old/package.json
echo '{"name":"solclientjs","version":"10.18.3","main":"index.js"}' > /tmp/bad-solclient/fake/package.json
echo 'module.exports = { Version: { summary: "not it" } }' > /tmp/bad-solclient/fake/index.js
echo "POLYSCOPE_PROTOTYPE_BAD=/tmp/bad-solclient/old:/tmp/bad-solclient/fake:$(cd "$(dirname "$0")/../.." && pwd)/node_modules/react:/tmp/nowhere"
