#!/bin/sh
# PROTOTYPE (#134), never merged: the local brokers the prototype ran against, then seeded. Works with docker or
# rootless podman (ENGINE=podman). Then: scripts/prototype/solace-seed.sh, a solclientjs installed outside the repo
# (cd /tmp/user-solclient && npm i solclientjs), node scripts/prototype/solace-publish.mjs /tmp/user-solclient, and
# $ENGINE exec -i proto-mq runmqsc QM1 < scripts/prototype/mq-seed.mqsc, plus the messages in mq-messages.py.
set -eu
engine=${ENGINE:-docker}
# Solace 10.26 refuses to start (POST Violation [022]) unless the hard nofile limit is at least 524288. Rootless podman
# can't map its default user 1000001 into a 65536-wide subuid range, so it's run as another user there.
user=; [ "$engine" = podman ] && user='--user 1001:0'
# shellcheck disable=SC2086
$engine run -d --name proto-solace $user --shm-size=1g --ulimit core=-1 --ulimit nofile=2448:524288 \
  -p 127.0.0.1:8080:8080 -p 127.0.0.1:55555:55555 \
  -e username_admin_globalaccesslevel=admin -e username_admin_password=admin -e system_scaling_maxconnectioncount=100 \
  solace/solace-pubsub-standard:latest
$engine run -d --name proto-mq -p 127.0.0.1:9443:9443 -e LICENSE=accept -e MQ_QMGR_NAME=QM1 \
  -e MQ_ADMIN_PASSWORD=passw0rd -e MQ_APP_PASSWORD=passw0rd -e MQ_ENABLE_EMBEDDED_WEB_SERVER=true \
  icr.io/ibm-messaging/mq:latest
# SEMP answers after ~60 s; mqweb after ~45 s.
until curl -sf -u admin:admin http://127.0.0.1:8080/SEMP/v2/monitor/about/api > /dev/null; do sleep 2; done
until curl -skf -u admin:passw0rd https://127.0.0.1:9443/ibmmq/rest/v1/admin/installation > /dev/null; do sleep 2; done
# A user with only MQWebAdminRO, beside the image's admin (MQWebAdmin) and app (MQWebUser).
$engine exec proto-mq sh -c 'f=/var/mqm/web/installations/Installation1/servers/mqweb/mqwebcontainer.xml
  sed -i "s#            <security-role name=\"MQWebUser\">#            <security-role name=\"MQWebAdminRO\"><group name=\"MQWebRO\" realm=\"defaultRealm\"/></security-role>\n            <security-role name=\"MQWebUser\">#; s#        <group name=\"MQWebUI\">#        <user name=\"ro\" password=\"passw0rd\"/><group name=\"MQWebRO\"><member name=\"ro\"/></group>\n        <group name=\"MQWebUI\">#" $f'
