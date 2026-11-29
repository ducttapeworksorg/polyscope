#!/bin/sh
# PROTOTYPE (#134), never merged: seeds the local Solace PubSub+ Standard broker's default VPN over SEMP v2 config.
set -eu
semp=${SEMP:-http://127.0.0.1:8080/SEMP/v2/config}
c() { method=$1 path=$2 body=$3; curl -s -u admin:admin -X "$method" -H 'content-type: application/json' "$semp$path" -d "$body" | grep -o '"responseCode":[0-9]*\|"description":"[^"]*"' | paste -sd' '; }
vpn=/msgVpns/default
c PATCH "$vpn" '{"authenticationBasicType":"internal"}'
c PATCH "$vpn/clientUsernames/default" '{"enabled":false}'
c POST "$vpn/clientUsernames" '{"clientUsername":"reader","password":"reader-pass","enabled":true}'
c POST "$vpn/clientUsernames" '{"clientUsername":"app","password":"app-pass","enabled":true}'
# A read-only management user for the VPN: what a support engineer might be given. SEMP v2 can't create one on the
# software broker (POST /usernames: 400 "No paths found"), so it's made through the CLI.
${ENGINE:-docker} exec -i proto-solace sh -c 'cat > /usr/sw/jail/cliscripts/ro.cli' <<'CLI'
enable
configure
create username vpn-ro password vpn-ro-pass
global-access-level none
message-vpn
default-access-level read-only
CLI
${ENGINE:-docker} exec proto-solace /usr/sw/loads/currentload/bin/cli -A -s ro.cli > /dev/null
q() { c POST "$vpn/queues" "$1"; }
# Owned by app; others (reader) may only browse: read-only.
q '{"queueName":"orders.dmq","accessType":"exclusive","owner":"app","permission":"read-only","ingressEnabled":true,"egressEnabled":true}'
q '{"queueName":"#DEAD_MSG_QUEUE","accessType":"exclusive","owner":"app","permission":"read-only","ingressEnabled":true,"egressEnabled":true}'
q '{"queueName":"orders.in","accessType":"exclusive","owner":"app","permission":"read-only","ingressEnabled":true,"egressEnabled":true,"deadMsgQueue":"orders.dmq","maxRedeliveryCount":2}'
q '{"queueName":"payments.in","accessType":"non-exclusive","owner":"app","permission":"read-only","ingressEnabled":true,"egressEnabled":true}'
q '{"queueName":"secret.q","accessType":"exclusive","owner":"app","permission":"no-access","ingressEnabled":true,"egressEnabled":true}'
c POST "$vpn/queues/orders.in/subscriptions" '{"subscriptionTopic":"shop/orders/>"}'
for n in $(seq -w 1 25); do q "{\"queueName\":\"bulk.q$n\",\"owner\":\"app\",\"permission\":\"read-only\",\"ingressEnabled\":true,\"egressEnabled\":true}" > /dev/null; done
echo seeded
