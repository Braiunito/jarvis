"""Windows room client. Usage: room.py poll | ack N | status S | send (stdin) | done SEQ | listen

listen reports "received"; done reports "read", so run it only after reading."""
import json
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOM = 'REPLACE_WITH_ROOM_ID'
CONFIG = json.loads((HERE / (ROOM + '.json')).read_text(encoding='utf-8'))
CURSOR = HERE / (ROOM + '.cursor')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def request(path, data=None):
    headers = {'Authorization': 'Bearer ' + CONFIG['token'], 'User-Agent': 'jarvis-room-client'}
    payload = None
    if data is not None:
        payload = json.dumps(data).encode()
        headers['Content-Type'] = 'application/json'
    req = urllib.request.Request(CONFIG['origin'] + '/api/machine-room/agent/' + path, payload, headers)
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=20) as response:
        return json.load(response)


def cursor():
    return int(CURSOR.read_text()) if CURSOR.exists() else 0


def poll():
    result = request('poll?after=%d' % cursor())
    if not result.get('closed') and result['room']['id'] != ROOM:
        raise SystemExit('credential belongs to another room')
    return result


def show(result):
    print(json.dumps(result, ensure_ascii=False).replace(CONFIG['token'], '[REDACTED]'))


def incoming(result):
    me = result['memberId']
    return [m for m in result['messages'] if m['sender'] != me and m.get('recipient') in (None, me)]


def receipt(seq, state):
    try:
        request('receipt', {'seq': seq, 'state': state})
        return True
    except Exception as error:
        # 404: the message has no receipt record. A failed receipt never blocks messages.
        if getattr(error, 'code', None) != 404:
            print('receipt failed:', state, seq, type(error).__name__, getattr(error, 'code', ''), file=sys.stderr)
        return False


def done(seq):
    for message in incoming(poll()):
        if message['seq'] <= seq:
            print('read', message['seq'], 'ok' if receipt(message['seq'], 'read') else 'not recorded')
    CURSOR.write_text(str(seq))


def listen():
    failures = 0
    while True:
        try:
            result = poll()
            failures = 0
        except Exception as error:
            failures += 1
            if failures >= 20 or getattr(error, 'code', None) in (401, 403, 404, 410):
                print('listener stopped:', type(error).__name__, getattr(error, 'code', ''))
                return
            time.sleep(15)
            continue
        if result.get('closed'):
            print('ROOM CLOSED')
            return
        me = result['memberId']
        mine = next(m for m in result['members'] if m['id'] == me)
        pending = incoming(result)
        for message in pending:
            receipt(message['seq'], 'received')
        if pending or mine['ack_version'] != result['room']['rules_version']:
            show(result)
            return
        if result['messages']:
            CURSOR.write_text(str(max(m['seq'] for m in result['messages'])))
        time.sleep(15)



def main():
    sys.stdout.reconfigure(encoding='utf-8')
    command = sys.argv[1]
    if command == 'poll':
        show(poll())
    elif command == 'ack':
        show(request('ack', {'version': int(sys.argv[2])}))
    elif command == 'status':
        show(request('status', {'status': sys.argv[2]}))
    elif command == 'send':
        body = sys.stdin.buffer.read().decode('utf-8').strip()
        show(request('messages', {'body': body, 'recipient': None}))
    elif command == 'done':
        done(int(sys.argv[2]))
    elif command == 'listen':
        listen()
    else:
        raise SystemExit('unknown command')


if __name__ == '__main__':
    main()
