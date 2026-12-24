#!/bin/sh
# Starts the Solace PubSub+ Standard image with SEMP on 127.0.0.1:18080 and messaging on 127.0.0.1:15555, and over TLS,
# once a test gives it a certificate, on 127.0.0.1:15443; seeded with the Queues the tests expect. It prints the settings the tests take as NAME=value lines, once SEMP answers (20 to 60 s). Starting it accepts Solace's
# licence for the Standard edition. `broker.sh --down` removes the container.
#
# The tests sign in as `viewer`, a management user who may only read the Message VPN `default`; and as `outsider`, one with
# access to no Message VPN. Both have the password it prints, as do three client usernames, which SEMP doesn't know: `app`,
# which owns the Queues; `reader`, which may only browse them, but for `secret.in`, which it may not even do that to, and
# subscribe to any topic but those under `secret/`; and
# `direct`, whose client profile doesn't let it receive guaranteed Messages, which those on a Queue are.
set -eu

name=polyscope-solace
port="${POLYSCOPE_TEST_SOLACE_PORT:-18080}"
messaging_port="${POLYSCOPE_TEST_SOLACE_MESSAGING_PORT:-15555}"
messaging_tls_port="${POLYSCOPE_TEST_SOLACE_MESSAGING_TLS_PORT:-15443}"
# Pinned by digest (10.26), so an image replaced upstream fails instead of running unseen.
image="${POLYSCOPE_TEST_SOLACE_IMAGE:-solace/solace-pubsub-standard@sha256:ba6557474239638d85e619935fe4deeed3ddf6715d667191632585b8826da16e}"
# A password for a throwaway container only this machine reaches, not a secret.
password=passw0rd

docker rm -f "$name" > /dev/null 2>&1 || true
[ "${1:-}" != --down ] || exit 0

# It refuses to start with a lower limit of open files than this. (Under rootless podman, it also needs --user 1001:0.)
docker run -d --name "$name" --shm-size=1g --ulimit core=-1 --ulimit nofile=2448:524288 -p "127.0.0.1:$port:8080" \
  -p "127.0.0.1:$messaging_port:55555" -p "127.0.0.1:$messaging_tls_port:55443" \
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
# Makes a Queue `app` owns: $1 its name, $2 any more of its JSON, $3 what others may do with it, `read-only` unless given.
queue() { config POST /queues "{\"queueName\":\"$1\",\"owner\":\"app\",\"permission\":\"${3:-read-only}\",\"ingressEnabled\":true,\"egressEnabled\":true${2:-}}"; }

config PATCH '' '{"authenticationBasicType":"internal"}'
config POST /clientUsernames "{\"clientUsername\":\"app\",\"password\":\"$password\",\"enabled\":true}"
config POST /aclProfiles '{"aclProfileName":"reader","clientConnectDefaultAction":"allow","publishTopicDefaultAction":"disallow","subscribeTopicDefaultAction":"allow"}'
config POST /aclProfiles/reader/subscribeTopicExceptions '{"subscribeTopicException":"secret/>","subscribeTopicExceptionSyntax":"smf"}'
config POST /clientUsernames "{\"clientUsername\":\"reader\",\"password\":\"$password\",\"aclProfileName\":\"reader\",\"enabled\":true}"
config POST /clientProfiles '{"clientProfileName":"direct","allowGuaranteedMsgReceiveEnabled":false}'
config POST /clientUsernames "{\"clientUsername\":\"direct\",\"password\":\"$password\",\"clientProfileName\":\"direct\",\"enabled\":true}"
queue '#DEAD_MSG_QUEUE'
# There not to be listed, being the broker's own by its name.
queue '#internal/audit'
queue orders.dead
# Counting its deliveries, so that the tests can tell that Peeking makes none.
queue orders.in ',"deadMsgQueue":"orders.dead","deliveryCountEnabled":true'
queue orders.empty
# For a payload that isn't text, and one that says it's JSON.
queue orders.mixed
# For the tests to take a Message from, and give back.
queue orders.returned ',"deliveryCountEnabled":true'
queue secret.in '' no-access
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

# Puts a Message on a Queue over the broker's REST messaging, inside the container: $1 the Queue, $2 the payload, as printf
# takes it, $3 its content type, text unless given, $4 one more header, if any. It says when it was sent, as a publisher may.
put() {
  # shellcheck disable=SC2059 # The payload is a format, for its bytes.
  printf "$2" | docker exec -i "$name" curl -sSf -m 10 -u "app:$password" -H "content-type: ${3:-text/plain}" \
    -H 'Solace-Delivery-Mode: Persistent' -H "Solace-Timestamp: $(date +%s)000" -H 'Solace-Correlation-ID: c-1' \
    -H 'Solace-User-Property-tenant: eu' ${4:+-H "$4"} --data-binary @- "http://127.0.0.1:9000/QUEUE/$1"
}
# It takes Messages a little after SEMP answers, refusing them until then.
wait_for 60 put orders.in one
put orders.in two
put orders.in three
# With a user property the client won't give the value of, being of more than 48 bits.
put orders.mixed '\000\001\002\377' application/octet-stream 'Solace-User-Property-orderNo: 1234567890123456789;type=int64'
put orders.returned back
put orders.mixed '{"order":7}' application/json

echo "POLYSCOPE_TEST_SOLACE_URL=$url"
echo "POLYSCOPE_TEST_SOLACE_MESSAGING=tcp://127.0.0.1:$messaging_port"
echo "POLYSCOPE_TEST_SOLACE_MESSAGING_TLS=tcps://127.0.0.1:$messaging_tls_port"
echo "POLYSCOPE_TEST_SOLACE_PASSWORD=$password"
