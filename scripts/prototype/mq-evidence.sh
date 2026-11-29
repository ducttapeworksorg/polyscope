#!/bin/sh
# PROTOTYPE (#134), never merged: seeds ORDERS.IN, ORDERS.NOGET, ORDERS.BACKOUT and the Dead-letter Queue, then runs
# mq-peek.mjs between two reads of every Message's backout count (BOC) and depth, which mqweb itself never returns.
# The MQDEAD Message is hand-built (mq-messages.py), not one the queue manager dead-lettered itself.
set -eu
e=${ENGINE:-docker}
cd "$(dirname "$0")"
$e exec -i proto-mq runmqsc QM1 < mq-seed.mqsc > /dev/null
printf '%s\n' '{"orderId":"ORD-1","qty":1}' '{"orderId":"ORD-2","qty":2}' '<order id="ORD-3"/>' | $e exec -i proto-mq /opt/mqm/samp/bin/amqsput ORDERS.IN QM1 > /dev/null
printf '%s\n' '{"payment":1}' '{"payment":2}' | $e exec -i proto-mq /opt/mqm/samp/bin/amqsput ORDERS.BACKOUT QM1 > /dev/null
echo '{"x":1}' | $e exec -i proto-mq /opt/mqm/samp/bin/amqsput ORDERS.NOGET QM1 > /dev/null
load() { python3 mq-messages.py "$1" | $e exec -i proto-mq sh -c "cat > /tmp/$1.txt && dmpmqmsg -m QM1 -o $2 -f /tmp/$1.txt" > /dev/null; }
load binary ORDERS.IN; load jms ORDERS.IN; load dead DEV.DEAD.LETTER.QUEUE
state() { echo "== $1"; $e exec proto-mq dmpmqmsg -m QM1 -i ORDERS.IN -f stdout 2> /dev/null | grep -E '^A (MSI|BOC)' | paste - -
  echo "DISPLAY QSTATUS('ORDERS.IN') CURDEPTH LGETDATE LGETTIME" | $e exec -i proto-mq runmqsc QM1 | grep -E 'CURDEPTH|LGET'; }
state BEFORE
NODE_TLS_REJECT_UNAUTHORIZED=0 node mq-peek.mjs
state AFTER
