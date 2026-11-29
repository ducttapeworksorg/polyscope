# PROTOTYPE (#134), never merged: writes a dmpmqmsg file of Messages mqweb can't read as text: binary (MQFMT_NONE),
# a dead-lettered one (MQDEAD, with its MQDLH), and a JMS TextMessage (MQHRF2) with a user property.
import struct, sys

def msg(fmt, data, extra=''):
    head = f"""A VER 2
A RPT 0
A MST 8
A EXP -1
A FDB 0
A ENC 546
A CCS 1208
A FMT {fmt:<8}
A PRI 4
A PER 1
A MSI {extra or '000000000000000000000000000000000000000000000000'}
A COI 000000000000000000000000000000000000000000000000
A BOC 0
A RTQ {'':<48}
A RTM QM1{'':<45}
A USR app         
A PAT 6
A PAN proto-seed{'':<18}
A PTD 20261129
A PTT 00510000
A MSQ 1
A OFF 0
A MSF 0
A ORL -1
"""
    return head + ''.join(f"X {data[i:i+32].hex().upper()}\n" for i in range(0, len(data), 32)) + "\n"

def pad(s, n): return s.encode().ljust(n, b' ')

binary = bytes([0x0A, 0x0D]) + b'ORD-2026-118' + bytes(range(0, 48))
body = b'{"orderId":"ORD-DEAD-1","qty":9}'
dlh = b'DLH ' + struct.pack('<ii', 1, 2053) + pad('ORDERS.IN', 48) + pad('QM1', 48) + struct.pack('<ii', 546, 1208) + pad('MQSTR', 8) + struct.pack('<i', 6) + pad('checkout-api', 28) + pad('20261129', 8) + pad('00510000', 8)
assert len(dlh) == 172, len(dlh)
folders = [b'<mcd><Msd>jms_text</Msd></mcd>', b'<jms><Dst>queue:///ORDERS.IN</Dst><Cid>corr-77</Cid></jms>', b'<usr><tenant>eu-shop</tenant><schemaVersion dt="i4">3</schemaVersion></usr>']
fbytes = b''
for f in folders:
    f = f.ljust((len(f) + 3) // 4 * 4, b' ')
    fbytes += struct.pack('<i', len(f)) + f
rfh2 = b'RFH ' + struct.pack('<iiii', 2, 36 + len(fbytes), 546, 1208) + pad('MQSTR', 8) + struct.pack('<ii', 0, 1208) + fbytes
jms = rfh2 + b'{"orderId":"ORD-JMS-1","qty":4}'
which = sys.argv[1]
out = {'binary': msg('', binary), 'dead': msg('MQDEAD', dlh + body), 'jms': msg('MQHRF2', jms)}[which]
sys.stdout.write("* DMPMQMSG Version:10.0.1.0 Created:Sun Nov 29 00:50:26 2026\n* Qmgr  = QM1\n* Queue = X\n\n" + out)
