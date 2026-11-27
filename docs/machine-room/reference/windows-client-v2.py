"""Windows room client. Usage: room.py poll | ack N | status S | send (stdin) | done SEQ [SEQ ...] | listen

listen reports "received". done reports "read" for exactly the listed messages, so
list only messages you actually read. The cursor never passes an unread message or
a receipt that still has to be retried."""
import contextlib
import json
import msvcrt
import os
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOM = 'REPLACE_WITH_ROOM_ID'
INTERVAL = 15
MAX_FAILURES = 20


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def config():
    return json.loads((HERE / (ROOM + '.json')).read_text(encoding='utf-8'))


def request(path, data=None):
    settings = config()
    headers = {'Authorization': 'Bearer ' + settings['token'], 'User-Agent': 'jarvis-room-client'}
    payload = None
    if data is not None:
        payload = json.dumps(data).encode()
        headers['Content-Type'] = 'application/json'
    req = urllib.request.Request(settings['origin'] + '/api/machine-room/agent/' + path, payload, headers)
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=20) as response:
        return json.load(response)


@contextlib.contextmanager
def file_lock(name, wait):
    """Exclusive lock released by Windows if the process dies. Yields False if busy."""
    handle = open(HERE / (ROOM + name), 'a+b')
    held = False
    deadline = time.monotonic() + wait
    try:
        while True:
            try:
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                held = True
                break
            except OSError:
                if time.monotonic() >= deadline:
                    break
                time.sleep(0.05)
        yield held
    finally:
        if held:
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        handle.close()


def load_state():
    path = HERE / (ROOM + '.state.json')
    if path.exists():
        return json.loads(path.read_text(encoding='utf-8'))
    legacy = HERE / (ROOM + '.cursor')
    seq = int(legacy.read_text()) if legacy.exists() else 0
    return {'seq': seq, 'read': [], 'pending': []}


def save_state(state):
    path = HERE / (ROOM + '.state.json')
    temp = path.with_name(path.name + '.tmp')
    with open(temp, 'w', encoding='utf-8') as file:
        json.dump(state, file)
        file.flush()
        os.fsync(file.fileno())
    os.replace(temp, path)


@contextlib.contextmanager
def update_state():
    with file_lock('.state.lock', 10) as held:
        if not held:
            raise RuntimeError('state is locked by another process')
        state = load_state()
        yield state
        save_state(state)


def poll():
    result = request('poll?after=%d' % load_state()['seq'])
    if not result.get('closed') and result['room']['id'] != ROOM:
        raise SystemExit('credential belongs to another room')
    return result


def show(result):
    print(json.dumps(result, ensure_ascii=False).replace(config()['token'], '[REDACTED]'))


def is_incoming(message, me):
    return message['sender'] != me and message.get('recipient') in (None, me)


def queue_receipts(seqs, receipt_state):
    with update_state() as state:
        for seq in seqs:
            if [seq, receipt_state] not in state['pending']:
                state['pending'].append([seq, receipt_state])
            if receipt_state == 'read' and seq > state['seq'] and seq not in state['read']:
                state['read'].append(seq)


def flush_receipts():
    for seq, receipt_state in load_state()['pending']:
        try:
            request('receipt', {'seq': seq, 'state': receipt_state})
        except Exception as error:
            # 404 means there is no receipt record, so retrying cannot succeed.
            if getattr(error, 'code', None) != 404:
                print('receipt will be retried:', receipt_state, seq, type(error).__name__,
                      getattr(error, 'code', ''), file=sys.stderr)
                continue
        with update_state() as state:
            if [seq, receipt_state] in state['pending']:
                state['pending'].remove([seq, receipt_state])


def advance(result):
    """Move the cursor over the leading messages that need nothing else."""
    me = result['memberId']
    with update_state() as state:
        unsent = {seq for seq, receipt_state in state['pending'] if receipt_state == 'read'}
        for message in sorted(result['messages'], key=lambda m: m['seq']):
            seq = message['seq']
            if seq <= state['seq']:
                continue
            if is_incoming(message, me) and (seq not in state['read'] or seq in unsent):
                break
            state['seq'] = seq
        state['read'] = [seq for seq in state['read'] if seq > state['seq']]


def done(seqs):
    result = poll()
    if result.get('closed'):
        print('ROOM CLOSED')
        return
    me = result['memberId']
    known = {m['seq'] for m in result['messages'] if is_incoming(m, me)}
    unknown = sorted(set(seqs) - known)
    if unknown:
        print('ignored (not an unprocessed incoming message):', unknown, file=sys.stderr)
    queue_receipts([seq for seq in seqs if seq in known], 'read')
    flush_receipts()
    advance(result)
    print('cursor', load_state()['seq'])


def listen_loop():
    failures = 0
    while True:
        try:
            result = poll()
            if result.get('closed'):
                print('ROOM CLOSED')
                return
            failures = 0
            me = result['memberId']
            mine = next(m for m in result['members'] if m['id'] == me)
            read = set(load_state()['read'])
            unread = [m for m in result['messages'] if is_incoming(m, me) and m['seq'] not in read]
            queue_receipts([m['seq'] for m in unread], 'received')
            flush_receipts()
            advance(result)
            if unread or mine['ack_version'] != result['room']['rules_version']:
                show({**result, 'messages': unread})
                return
        except Exception as error:
            failures += 1
            code = getattr(error, 'code', None)
            if failures >= MAX_FAILURES or code in (401, 403, 404, 410):
                print('listener stopped:', type(error).__name__, code or '')
                return
        time.sleep(INTERVAL)


def listen():
    with file_lock('.listener.lock', 0) as held:
        if not held:
            raise SystemExit('listener already running')
        listen_loop()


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
    elif command == 'done' and len(sys.argv) > 2:
        done([int(value) for value in sys.argv[2:]])
    elif command == 'listen':
        listen()
    else:
        raise SystemExit('unknown command')


if __name__ == '__main__':
    main()
