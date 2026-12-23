#!/bin/sh
# Starts the Solace PubSub+ Standard image with SEMP on 127.0.0.1:18080, seeded with the Queues the tests expect, and
# prints the settings the tests take as NAME=value lines, once SEMP answers (20 to 60 s). Starting it accepts Solace's
# licence for the Standard edition. `broker.sh --down` removes the container.
#
# The tests sign in as `viewer`, a management user who may only read the Message VPN `default`; and as `outsider`, one with
# access to no Message VPN. Both have the password it prints. `app` is a client username, which SEMP doesn't know.
set -eu

name=polyscope-solace
port="${POLYSCOPE_TEST_SOLACE_PORT:-18080}"
# Pinned by digest (10.26), so an image replaced upstream fails instead of running unseen.
image="${POLYSCOPE_TEST_SOLACE_IMAGE:-solace/solace-pubsub-standard@sha256:ba6557474239638d85e619935fe4deeed3ddf6715d667191632585b8826da16e}"
# A password for a throwaway container only this machine reaches, not a secret.
password=passw0rd

docker rm -f "$name" > /dev/null 2>&1 || true
[ "${1:-}" != --down ] || exit 0

# It refuses to start with a lower limit of open files than this. (Under rootless podman, it also needs --user 1001:0.)
docker run -d --name "$name" --shm-size=1g --ulimit core=-1 --ulimit nofile=2448:524288 -p "127.0.0.1:$port:8080" \
  -e username_admin_globalaccesslevel=admin -e "username_admin_password=$password" -e system_scaling_maxconnectioncount=100 \
  "$image" > /dev/null

# Waits up to $1 seconds for the command after it to succeed, giving up at once if the container has stopped.
wait_for() {
  seconds=$1
  shift
  for _ in $(seq 1 "$seconds"); do
    "$@" > /dev/null 2>&1 && return 0
    [ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || break
    sleep 1
  done
  docker logs "$name" >&2
  echo "Solace never came up: $*" >&2
  return 1
}

url="http://127.0.0.1:$port"
wait_for 180 curl -sf -m 5 -u "admin:$password" "$url/SEMP/v2/monitor/msgVpns/default/queues?count=1"

# Changes the Message VPN: $1 the method, $2 the path under it, $3 the JSON. Says why, if it's refused.
config() {
  curl -sS --fail-with-body -m 10 -u "admin:$password" -X "$1" -H 'content-type: application/json' \
    "$url/SEMP/v2/config/msgVpns/default$2" -d "$3" > /tmp/polyscope-solace.$$ || {
    cat "/tmp/polyscope-solace.$$" >&2
    rm -f "/tmp/polyscope-solace.$$"
    return 1
  }
  rm -f "/tmp/polyscope-solace.$$"
}
# Makes a Queue: $1 its name, $2 any more of its JSON.
queue() { config POST /queues "{\"queueName\":\"$1\",\"permission\":\"consume\",\"ingressEnabled\":true,\"egressEnabled\":true${2:-}}"; }

config PATCH '' '{"authenticationBasicType":"internal"}'
config POST /clientUsernames "{\"clientUsername\":\"app\",\"password\":\"$password\",\"enabled\":true}"
queue '#DEAD_MSG_QUEUE'
# There not to be listed, being the broker's own by its name.
queue '#internal/audit'
queue orders.dead
queue orders.in ',"deadMsgQueue":"orders.dead"'
queue orders.empty
# For the characters in its name, which mean something in a path.
queue 'payments/eu%1'

# SEMP can't make management users on this broker, so its CLI does.
docker exec -i "$name" sh -c 'cat > /usr/sw/jail/cliscripts/polyscope.cli' << CLI
enable
configure
create username viewer password $password
global-access-level none
message-vpn
default-access-level read-only
exit
exit
create username outsider password $password
global-access-level none
CLI
docker exec "$name" /usr/sw/loads/currentload/bin/cli -A -s polyscope.cli > /dev/null
wait_for 10 curl -sf -m 5 -u "viewer:$password" "$url/SEMP/v2/monitor/msgVpns/default/queues?count=1"

# Puts a Message on a Queue over the broker's REST messaging, inside the container.
put() {
  docker exec "$name" curl -sSf -m 10 -u "app:$password" -H 'content-type: text/plain' -H 'Solace-Delivery-Mode: Persistent' \
    -d "$2" "http://127.0.0.1:9000/QUEUE/$1"
}
# It takes Messages a little after SEMP answers, refusing them until then.
wait_for 60 put orders.in one
put orders.in two
put orders.in three

echo "POLYSCOPE_TEST_SOLACE_URL=$url"
echo "POLYSCOPE_TEST_SOLACE_PASSWORD=$password"
