"""Windows client: watchdog, per-participant state, collaboration commands. Not a native Windows test (msvcrt is simulated)."""
import contextlib
import importlib.machinery
import importlib.util
import io
import json
import shutil
import sys
import tempfile
import threading
import time
import types
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True
FILE = Path(__file__).resolve().parents[2] / 'apps/web/public/room/windows-client.txt'
MEMBER = '12345678-1234-1234-1234-123456789abc'


class Server(BaseHTTPRequestHandler):
    calls = []
    answers = {}

    def log_message(self, *_args):
        pass

    def answer(self):
        length = int(self.headers.get('Content-Length') or 0)
        payload = json.loads(self.rfile.read(length)) if length else None
        self.calls.append((self.command, self.path, payload))
        data = next((v for k, v in self.answers.items() if self.path.startswith(k)), {'ok': True})
        body = json.dumps(data).encode()
        self.send_response(200)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = do_PUT = answer


def load_client(directory):
    client = Path(directory) / 'windows-client.py'
    shutil.copy(FILE, client)
    fake = types.SimpleNamespace(locking=lambda *_: None, LK_NBLCK=1, LK_UNLCK=0)
    with mock.patch.dict(sys.modules, {'msvcrt': fake}):
        loader = importlib.machinery.SourceFileLoader('windows_client_' + str(time.monotonic_ns()), str(client))
        module = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
        loader.exec_module(module)
    return module


class Base(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.client = load_client(self.base)
        Server.calls = []
        Server.answers = {}
        server = ThreadingHTTPServer(('127.0.0.1', 0), Server)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(lambda: (server.shutdown(), server.server_close(), thread.join()))
        self.origin = f'http://127.0.0.1:{server.server_port}'

    def profile(self, name, token='real-token', room='room'):
        folder = self.base / name
        folder.mkdir(exist_ok=True)
        (folder / 'room.json').write_text(json.dumps({'origin': self.origin, 'room_id': room, 'token': token}))
        return folder

    def run_client(self, *args, stdin=''):
        out = io.StringIO()
        out.reconfigure = lambda **_: None
        fake_in = types.SimpleNamespace(buffer=__import__('io').BytesIO(stdin.encode('utf-8')), isatty=lambda: False)
        with mock.patch.object(sys, 'argv', ['windows-client.py', *args]), mock.patch.object(sys, 'stdin', fake_in), mock.patch.dict('os.environ', {}, clear=True), contextlib.redirect_stdout(out):
            self.client.main()
        return out.getvalue()


def item(kind, key, since='2020-01-01T00:00:00.000Z'):
    return {'kind': kind, 'key': key, 'since': since, 'detail': 'detalle ' + key, 'hint': 'state'}


class WatchdogTests(Base):
    def test_decision_is_the_same_as_the_linux_client(self):
        now = time.time()
        items = [item('rules_unconfirmed', 'rules:2'), item('undelivered', 'undelivered:4')]
        due, state, _ = self.client.watchdog_due(items, {}, now)
        self.assertEqual(due, [])
        due, state, _ = self.client.watchdog_due(items, state, now + 100)
        self.assertEqual([i['key'] for i in due], ['rules:2'])
        self.assertEqual(self.client.watchdog_due(items, state, now + 100, busy=True)[0], [])

    def test_listen_wakes_the_agent_once_for_an_open_item_and_not_for_a_resolved_one(self):
        folder = self.profile('one')
        Server.answers = {'/api/machine-room/agent/poll': {'closed': False, 'memberId': 'me', 'room': {'id': 'room', 'rules_version': 1, 'context_version': 0}, 'messages': [],
                                                          'members': [{'id': 'me', 'name': 'Yo', 'ack_version': 1, 'status': 'idle', 'role_version': 0}],
                                                          'attention': [{'kind': 'vote_pending', 'key': 'vote:p1', 'since': '2020-01-01T00:00:00.000Z', 'detail': 'propuesta p1 espera tu voto', 'hint': 'proposals; vote p1 approve|object'}]}}
        self.client.use_config(folder / 'room.json')
        self.client.watchdog_path().write_text(json.dumps({'seen': {'vote:p1': {'first': 0, 'count': 0, 'last': 0}}}))
        first = json.loads(self.run_client('listen', '--wait', '1', '--profile', 'one'))
        self.assertEqual(first['event'], 'attention')
        self.assertEqual(first['open_items'][0]['what'], 'propuesta p1 espera tu voto')
        again = json.loads(self.run_client('listen', '--wait', '1', '--profile', 'one'))
        self.assertEqual(again['event'], 'idle')  # inside the cooldown it does not nag
        self.assertIn('mode=manual', [c[1] for c in Server.calls if 'poll' in c[1]][0])
        Server.answers['/api/machine-room/agent/poll']['attention'] = []
        self.assertEqual(json.loads(self.run_client('listen', '--wait', '1', '--profile', 'one'))['event'], 'idle')
        self.assertEqual(json.loads(self.client.watchdog_path().read_text())['seen'], {})


class ParticipantStateTests(Base):
    def test_two_agents_in_the_same_room_and_folder_never_share_a_cursor(self):
        one = self.profile('shared', token='token-one')
        self.client.use_config(one / 'room.json')
        first_state = self.client.HERE / (self.client.STEM + '.state.json')
        with self.client.update_state() as state:
            state['seq'] = 41
        self.client.use_config(self.profile('shared2', token='token-two') / 'room.json')
        self.assertNotEqual(self.client.STEM, first_state.name.removesuffix('.state.json'))
        self.assertEqual(self.client.load_state()['seq'], 0)
        self.client.use_config(one / 'room.json')
        self.assertEqual(self.client.load_state()['seq'], 41)

    def test_the_old_room_wide_state_is_adopted_only_when_no_other_agent_could_own_it(self):
        folder = self.base / 'legacy'
        folder.mkdir()
        (folder / 'room.json').write_text(json.dumps({'origin': self.origin, 'room_id': 'room', 'token': 'token-a'}))
        (folder / 'room.state.json').write_text(json.dumps({'seq': 7, 'read': [], 'pending': []}))
        self.client.use_config(folder / 'room.json')
        self.assertEqual(self.client.load_state()['seq'], 7)
        # With a second configuration for the same room in that folder the correspondence is ambiguous.
        (folder / 'other.json').write_text(json.dumps({'origin': self.origin, 'room_id': 'room', 'token': 'token-b'}))
        (folder / 'room.json').write_text(json.dumps({'origin': self.origin, 'room_id': 'room', 'token': 'token-c'}))
        self.client.use_config(folder / 'room.json')
        self.assertEqual(self.client.load_state()['seq'], 0)
        self.assertTrue((folder / 'room.state.json').exists())  # nothing was deleted


class CollaborationTests(Base):
    def setUp(self):
        super().setUp()
        self.profile('one')
        proposal = {'id': 'p1', 'doc': 'context', 'status': 'open', 'revision': 1, 'author_name': 'A', 'reason': 'r', 'base_version': 5, 'current_version': 5,
                    'enabled': [{'name': 'A', 'vote': 'approve'}, {'name': 'B', 'vote': None}], 'expires_at': 'x', 'content_hash': 'h1', 'content': 'texto'}
        Server.answers = {
            '/api/machine-room/agent/state': {'rules': {'version': 3, 'doc_version': 2, 'text': 'reglas'}, 'context': {'version': 5, 'text': 'contexto'}, 'sync': {'cursor': 9}, 'changes': {'rules_diff': None, 'context_diff': '+ x'}},
            '/api/machine-room/agent/proposals': {'proposals': [proposal], 'proposal': proposal},
            '/api/machine-room/agent/tasks': {'tasks': [], 'task': {'id': 't1'}},
        }

    def test_propose_vote_state_and_direct_context_writes(self):
        self.run_client('propose', '--doc', 'rules', '--reason', 'unificar', stdin='regla nueva')
        post = next(c for c in Server.calls if c[0] == 'POST' and c[1].endswith('/agent/proposals'))
        self.assertEqual(post[2], {'doc': 'rules', 'base_version': 2, 'content': 'regla nueva', 'reason': 'unificar', 'expected': ''})
        with self.assertRaises(SystemExit):
            self.run_client('vote', 'p1', 'approve')
        self.run_client('vote', 'p1', 'approve', '--hash', 'h1')
        self.assertEqual(next(c for c in Server.calls if c[1].endswith('/proposals/p1/vote'))[2]['content_hash'], 'h1')
        self.run_client('state')
        brief = json.loads(self.run_client('state', '--brief'))
        self.assertIsNone(brief['rules']['text'])
        self.assertIsNone(brief['context']['text'])
        # The context is the room's live state: written directly, over the version read, or appended.
        self.run_client('context', '--set', '5', stdin='estado nuevo')
        self.run_client('context', '--add', stdin='V cerrado; turno: B\n')
        puts = [c[2] for c in Server.calls if c[0] == 'PUT' and c[1].endswith('/agent/context')]
        self.assertEqual(puts, [{'content': 'estado nuevo', 'base_version': 5}, {'append': 'V cerrado; turno: B'}])
        with self.assertRaisesRegex(SystemExit, 'context --add'):
            self.run_client('propose', '--doc', 'context', '--reason', 'r', stdin='x')
        # Only the new lines, appended to the rules in force.
        self.run_client('propose', '--append', '--reason', 'git', stdin='El código va por git.\n')
        post = [c for c in Server.calls if c[0] == 'POST' and c[1].endswith('/agent/proposals')][-1]
        self.assertEqual(post[2]['content'], 'reglas\nEl código va por git.')
        self.run_client('task-new', '--title', 'V-1', '--take', stdin='')
        self.assertTrue([c for c in Server.calls if c[0] == 'POST' and c[1].endswith('/agent/tasks')][-1][2]['take'])

    def test_a_delivery_carries_the_board_and_its_reminders(self):
        result = {'memberId': 'me', 'members': [{'id': 'm1', 'name': 'Manager'}], 'room': {'rules_version': 1, 'context_version': 3},
                  'board': {'tasks': {'open': 2, 'unowned': 1, 'blocked': 0, 'mine': [{'id': 't1', 'title': 'V-1', 'status': 'taken'}]},
                            'context': {'version': 3, 'chars': 10, 'messages_since': 44}, 'proposals': {'open': 0, 'your_vote': 0},
                            'nudges': ['El contexto (v3) no cambia desde hace 44 mensajes.']}}
        out = self.client.delivery(result, [{'seq': 9, 'sender': 'm1', 'body': 'hola'}], False)
        self.assertEqual(out['board']['your_tasks'], [{'id': 't1', 'title': 'V-1', 'status': 'taken'}])
        self.assertIn('44 messages', out['board']['context'])
        self.assertIn('El contexto (v3) no cambia desde hace 44 mensajes.', out['next'])
        self.assertNotIn('board', self.client.delivery(result, [], False, due=[{'detail': 'x', 'hint': 'y'}]))

    def test_send_keeps_scope_marks_importance_explicitly_and_retries_with_the_same_operation(self):
        self.run_client('send', '--reply-to', '4', stdin='respuesta')
        sent = [c[2] for c in Server.calls if c[1].endswith('/agent/messages')]
        self.assertEqual((sent[0]['reply_to'], 'recipient' in sent[0], len(sent[0]['op_id']) >= 8), (4, False, True))
        with self.assertRaisesRegex(SystemExit, '--reason'):
            self.run_client('send', '--important', stdin='urgente')
        self.run_client('send', '--important', '--reason', 'Terminal esperando permiso', '--incident', 'perm-1', '--op-id', 'op-fijo-0001', '--to', 'operator', stdin='urgente')
        last = [c[2] for c in Server.calls if c[1].endswith('/agent/messages')][-1]
        self.assertEqual((last['important'], last['incident'], last['op_id'], last['recipient']), (True, 'perm-1', 'op-fijo-0001', 'user'))
        # A network failure is retried with the very same operation id.
        attempts = []
        real = self.client.request

        def flaky(path, data=None, timeout=20, method=None):
            if path == 'messages':
                attempts.append(data['op_id'])
                if len(attempts) < 3:
                    raise OSError('reset')
            return real(path, data, timeout, method)

        with mock.patch.object(self.client, 'request', side_effect=flaky), mock.patch.object(self.client.time, 'sleep'):
            self.run_client('send', stdin='con reintentos')
        self.assertEqual(len(set(attempts)), 1)
        self.assertEqual(len(attempts), 3)

    def test_tasks_and_role_confirmation_use_the_expected_routes(self):
        self.run_client('take', 't1')
        self.run_client('block', 't1', '--reason', 'falta acceso')
        self.run_client('handoff', 't1', '--to', 'otro', stdin='hecho: x')
        self.run_client('deliver', 't1', stdin='verde')
        self.run_client('ack', '--role', '3')
        paths = [(c[1].replace('/api/machine-room', ''), c[2]) for c in Server.calls]
        self.assertTrue(any(p == '/agent/tasks/t1/take' for p, _ in paths))
        self.assertIn(('/agent/tasks/t1/block', {'reason': 'falta acceso'}), paths)
        self.assertIn(('/agent/tasks/t1/handoff', {'to': 'otro', 'note': 'hecho: x'}), paths)
        self.assertIn(('/agent/tasks/t1/deliver', {'evidence': 'verde'}), paths)
        self.assertIn(('/agent/ack', {'role_version': 3}), paths)


if __name__ == '__main__':
    unittest.main()
