#!/bin/sh
# PROTOTYPE (#134), never merged: the SEMP v2 calls behind question 4, against the seeded local broker.
M=http://127.0.0.1:8080/SEMP/v2/monitor/msgVpns/default
C=http://127.0.0.1:8080/SEMP/v2/config/msgVpns/default
j() { python3 -c "import json,sys; d=json.load(sys.stdin); $1"; }
echo '== depth: collections.msgs.count, beside the cumulative spooledMsgCount'
curl -s -u admin:admin "$M/queues?count=100&select=queueName,msgs,spooledMsgCount" | j "print([(q['queueName'], q['spooledMsgCount'], c['msgs']['count']) for q, c in zip(d['data'], d['collections'])])"
echo '== paging: 10 a page, following nextPageUri'
url="$M/queues?count=10&select=queueName"
while [ -n "$url" ]; do r=$(curl -s -u admin:admin "$url"); echo "$r" | j "print([q['queueName'] for q in d['data']])"
  url=$(echo "$r" | j "print(d['meta'].get('paging', {}).get('nextPageUri', ''))"); done
echo '== where on a non-key attribute filters each page after paging: first page empty, with a next page'
curl -s -u admin:admin "$M/queues?count=10&where=deadMsgQueue==orders.dmq&select=queueName" | j "print(d['data'], 'next page:', bool(d['meta'].get('paging')))"
echo '== Dead-letter Queues: every deadMsgQueue named'
curl -s -u admin:admin "$M/queues?count=100&select=deadMsgQueue" | j "print(sorted({q['deadMsgQueue'] for q in d['data']}))"
echo '== per-message metadata'
curl -s -u admin:admin "$M/queues/orders.in/msgs?count=2" | j "print(d['data'])"
echo '== who can see what'
for u in reader:reader-pass vpn-ro:vpn-ro-pass; do printf '%s monitor queues: ' "$u"; curl -s -o /dev/null -w '%{http_code}\n' -u "$u" "$M/queues?count=1"; done
printf 'vpn-ro config write: '; curl -s -u vpn-ro:vpn-ro-pass -X PATCH -H 'content-type: application/json' "$C/queues/bulk.q01" -d '{"maxTtl":77}' | j "print(d['meta']['responseCode'], d['meta']['error'])"
printf 'vpn-ro about/user: '; curl -s -u vpn-ro:vpn-ro-pass http://127.0.0.1:8080/SEMP/v2/monitor/about/user | j "print(d['data']['globalAccessLevel'])"
