#!/bin/sh
# Starts IBM's MQ developer image with its mqweb server on 127.0.0.1:9443, seeded with the Queues the tests expect, and
# prints the settings the tests take as NAME=value lines, once mqweb answers (about 45 s). Starting it accepts the licence
# of IBM MQ Advanced for Developers. `broker.sh --down` removes the container and its certificate.
#
# The tests sign in as `ro`, whose only role is MQWebAdminRO, and as `app`, whose only role is MQWebUser, which may not
# list Queues; both have the password it prints.
set -eu

name=polyscope-mq
dir="${POLYSCOPE_TEST_MQ_DIR:-/tmp/polyscope-mq}"
port="${POLYSCOPE_TEST_MQ_PORT:-9443}"
# Pinned by digest (9.4.2.0-r1), so an image replaced upstream fails instead of running unseen.
image="${POLYSCOPE_TEST_MQ_IMAGE:-icr.io/ibm-messaging/mq@sha256:943dccbb22afd7af2b8c1f8f89f48c344b91b9469677ef32b80657525708e312}"
# A password for a throwaway container only this machine reaches, not a secret.
password=passw0rd

docker rm -f "$name" > /dev/null 2>&1 || true
rm -rf "$dir"
[ "${1:-}" != --down ] || exit 0
mkdir -p "$dir"

# IBM publishes the image for amd64 only, not for arm64.
docker run -d --platform linux/amd64 --name "$name" -p "127.0.0.1:$port:9443" -e LICENSE=accept -e MQ_QMGR_NAME=QM1 \
  -e "MQ_ADMIN_PASSWORD=$password" -e "MQ_APP_PASSWORD=$password" -e MQ_ENABLE_EMBEDDED_WEB_SERVER=true "$image" > /dev/null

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
  echo "IBM MQ never came up: $*" >&2
  return 1
}

# Reached by the name its self-signed certificate is for.
url="https://localhost:$port"
queues="$url/ibmmq/rest/v1/admin/qmgr/QM1/queue"
wait_for 180 curl -skf -m 5 -u "admin:$password" "$queues"

# The image has no setting for a user with only MQWebAdminRO, so it's added beside the image's own admin and app; mqweb
# picks the change up by itself.
docker exec "$name" sh -c 'f=/var/mqm/web/installations/Installation1/servers/mqweb/mqwebcontainer.xml
  sed -i "s#^            <security-role name=\"MQWebUser\">#            <security-role name=\"MQWebAdminRO\"><group name=\"MQWebRO\" realm=\"defaultRealm\"/></security-role>\n&#
    s#^        <group name=\"MQWebUI\">#        <user name=\"ro\" password=\"'"$password"'\"/><group name=\"MQWebRO\"><member name=\"ro\"/></group>\n&#" "$f"'
wait_for 60 curl -skf -m 5 -u "ro:$password" "$queues"

# The queue manager's Dead-letter Queue is the image's own, DEV.DEAD.LETTER.QUEUE. The remote and model queues are there
# not to be listed, the topic alias not to be as deep as the queue its topic shares a name with, and orders/in%1 is there for the characters in its name, which mean something in a path.
docker exec -i "$name" runmqsc QM1 > /dev/null << 'MQSC'
DEFINE QLOCAL('ORDERS.IN') REPLACE
DEFINE QALIAS('ORDERS.ALIAS') TARGET('ORDERS.IN') REPLACE
DEFINE QREMOTE('ORDERS.REMOTE') RNAME('X') RQMNAME('QM2') XMITQ('') REPLACE
DEFINE QALIAS('ORDERS.REMOTE.ALIAS') TARGET('ORDERS.REMOTE') REPLACE
DEFINE QALIAS('ORDERS.TOPIC.ALIAS') TARGET('ORDERS.IN') TARGTYPE(TOPIC) REPLACE
DEFINE QMODEL('ORDERS.MODEL') REPLACE
DEFINE QLOCAL('orders/in%1') REPLACE
MQSC
docker exec "$name" sh -c 'printf "one\ntwo\nthree\n\n" | /opt/mqm/samp/bin/amqsput ORDERS.IN QM1' > /dev/null

openssl s_client -connect "localhost:$port" -servername localhost < /dev/null 2> /dev/null | openssl x509 -out "$dir/ca.pem"

echo "POLYSCOPE_TEST_MQ_URL=$url"
echo "POLYSCOPE_TEST_MQ_PASSWORD=$password"
echo "POLYSCOPE_TEST_MQ_CA=$dir/ca.pem"
