"""Watchdog, supervisor, wake-up stream and collaboration commands of the Linux receiver."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from http.server import BaseHTTPRequestHandler
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_receiver import FILE, receiver, serving  # noqa: E402

sys.dont_write_bytecode = True


class Capture(BaseHTTPRequestHandler):
    """Records every call and answers with canned JSON by path prefix."""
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


def cli(temp, *args, text='', extra_env=None):
    env = dict(os.environ, HOME=temp, PYTHONDONTWRITEBYTECODE='1', **(extra_env or {}))
    return subprocess.run([sys.executable, str(FILE), *args], input=text, env=env, capture_output=True, text=True, timeout=60)


def item(kind, key, since='2020-01-01T00:00:00.000Z', detail='x', hint='state'):
    return {'kind': kind, 'key': key, 'since': since, 'detail': detail, 'hint': hint}


class WatchdogTests(unittest.TestCase):
    def test_it_only_wakes_the_model_after_the_grace_period_and_never_for_undelivered_messages(self):
        items = [item('rules_unconfirmed', 'rules:3'), item('undelivered', 'undelivered:9')]
        now = time.time()
        due, state, _ = receiver.watchdog_due(items, {}, now)
        self.assertEqual(due, [])  # first sighting: the message flow may still close it
        due, state, _ = receiver.watchdog_due(items, state, now + 91)
        self.assertEqual([i['key'] for i in due], ['rules:3'])  # the other one is the receiver's own job, not the model's

    def test_cooldown_cap_escalation_and_resolution(self):
        entry = item('vote_pending', 'vote:abc')
        state, now = {}, time.time()
        _, state, _ = receiver.watchdog_due([entry], state, now)
        woke = []
        for _ in range(60):
            now += 60 * 10
            due, state, _ = receiver.watchdog_due([entry], state, now)
            if due:
                woke.append(now)
                state = receiver.watchdog_mark(state, due, now)
        self.assertEqual(len(woke), receiver.WATCH_MAX)  # then it stops nagging
        self.assertGreaterEqual(woke[1] - woke[0], receiver.WATCH_COOLDOWN)  # and waits longer each time
        self.assertGreaterEqual(woke[2] - woke[1], receiver.WATCH_COOLDOWN * 2)
        _, _, escalated = receiver.watchdog_due([entry], state, now + 5000)
        self.assertEqual(escalated, ['vote:abc'])
        _, state, _ = receiver.watchdog_due([], state, now + 6000)  # resolved: forgotten
        self.assertEqual(state['seen'], {})

    def test_a_working_model_is_not_interrupted(self):
        entry = item('task_blocked', 'blocked:t1')
        now = time.time()
        _, state, _ = receiver.watchdog_due([entry], {}, now)
        self.assertEqual(receiver.watchdog_due([entry], state, now + 99999, busy=True)[0], [])
        self.assertEqual(len(receiver.watchdog_due([entry], state, now + 99999, busy=False)[0]), 1)

    def test_the_message_is_compact_and_names_the_exact_command(self):
        text = receiver.watchdog_message([item('vote_pending', 'vote:abc', detail='propuesta abc espera tu voto', hint='proposals; vote abc approve|object')], 'p1')
        self.assertIn('--profile p1', text)
        self.assertIn('propuesta abc espera tu voto', text)
        self.assertLess(len(text), 700)

    def test_run_wakes_the_model_once_for_an_open_item_and_reports_poll_mode(self):
        polls = []

        class Attention(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                self.rfile.read(int(self.headers.get('Content-Length') or 0))
                self.send_response(200)
                self.send_header('Content-Length', '11')
                self.end_headers()
                self.wfile.write(b'{"ok":true}')

            def do_GET(self):
                polls.append(self.path)
                body = json.dumps({'closed': False, 'memberId': 'me', 'room': {'id': 'room', 'rules_version': 1}, 'members': [{'id': 'me', 'name': 'Yo', 'ack_version': 1, 'status': 'idle'}], 'messages': [],
                                   'attention': [{'kind': 'rules_unconfirmed', 'key': 'rules:1', 'since': '2020-01-01T00:00:00.000Z', 'detail': 'reglas v1 sin confirmar', 'hint': 'rules; ack 1'}]}).encode()
                self.send_response(200)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        with serving(Attention) as port, tempfile.TemporaryDirectory() as temp:
            ticks = {'n': 0}

            def stop_after_three(*_args):
                ticks['n'] += 1
                if ticks['n'] >= 3:
                    receiver.RUNNING = False

            with mock.patch.object(receiver, 'ROOT', Path(temp)), mock.patch.object(receiver, 'inject', return_value='queued') as inject, mock.patch.object(receiver.signal, 'signal'):
                folder = receiver.directory('w')
                receiver.save(folder / 'config.json', {'origin': f'http://127.0.0.1:{port}', 'token': 'private', 'room_id': 'room', 'provider': 'codex', 'thread': 't', 'stream': False})
                receiver.save(folder / 'watchdog.json', {'seen': {'rules:1': {'first': 0, 'count': 0, 'last': 0}}})
                receiver.RUNNING = True
                with mock.patch.object(receiver.Waker, 'wait', side_effect=stop_after_three):
                    receiver.run('w')
                receiver.RUNNING = True
            self.assertEqual(inject.call_count, 1)
            self.assertIn('reglas v1 sin confirmar', inject.call_args[0][1])
            self.assertEqual(json.loads((folder / 'watchdog.json').read_text())['seen']['rules:1']['count'], 1)
            self.assertGreaterEqual(len(polls), 3)
            self.assertIn('mode=poll', polls[0])
            self.assertIn('health=', polls[0])


class SupervisorTests(unittest.TestCase):
    def folder(self, temp, state=None, age=0, supervised=True):
        with mock.patch.object(receiver, 'ROOT', Path(temp)):
            folder = receiver.directory('s')
        folder.mkdir(parents=True, exist_ok=True)
        (folder / 'config.json').write_text(json.dumps({'origin': 'http://x', 'token': 't', 'room_id': 'r', 'provider': 'codex', 'thread': 't'}))
        if supervised:
            (folder / 'supervised').write_text('1')
        if state:
            (folder / 'status.json').write_text(json.dumps({'state': state, 'at': int(time.time()) - age}))
        return folder

    def test_ensure_restarts_a_fallen_receiver_but_respects_stops_and_states_that_need_a_person(self):
        with tempfile.TemporaryDirectory() as temp:
            for state, restarts in (('listening', True), ('retrying', True), ('interrupted', True), ('stopped', False), ('closed', False),
                                    ('authentication_failed', False), ('delivery_uncertain', False), ('lease_conflict', False)):
                folder = self.folder(temp, state)
                (folder / 'supervisor.json').unlink(missing_ok=True)
                with mock.patch.object(receiver, 'is_running', return_value=False), mock.patch.object(receiver, 'start') as start:
                    result = receiver.ensure(folder, 's')
                self.assertEqual(start.called, restarts, state)
                self.assertEqual(result['action'], 'restarted' if restarts else 'none', state)
                shutil.rmtree(folder)

    def test_ensure_is_idle_when_unsupervised_or_healthy_and_replaces_a_hung_process(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = self.folder(temp, 'listening', supervised=False)
            with mock.patch.object(receiver, 'is_running', return_value=False), mock.patch.object(receiver, 'start') as start:
                self.assertEqual(receiver.ensure(folder, 's')['reason'], 'not supervised')
            self.assertFalse(start.called)
            (folder / 'supervised').write_text('1')
            with mock.patch.object(receiver, 'is_running', return_value=True), mock.patch.object(receiver, 'start') as start:
                self.assertEqual(receiver.ensure(folder, 's')['action'], 'none')
            self.assertFalse(start.called)
            # Alive but silent for longer than any wait it can be in: stopped and replaced.
            (folder / 'status.json').write_text(json.dumps({'state': 'listening', 'at': int(time.time()) - 3600}))
            (folder / 'receiver.pid').write_text('424242')
            state = {'running': True}

            def fake_kill(pid, _sig):
                self.assertEqual(pid, 424242)
                state['running'] = False

            with mock.patch.object(receiver, 'is_running', side_effect=lambda _f: state['running']), mock.patch.object(receiver.os, 'kill', side_effect=fake_kill) as kill, mock.patch.object(receiver, 'start') as start:
                result = receiver.ensure(folder, 's')
            self.assertEqual((result['action'], result['reason']), ('restarted', 'stalled'))
            kill.assert_called_once()
            self.assertTrue(start.called)

    def test_ensure_gives_up_instead_of_restarting_in_a_loop(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = self.folder(temp, 'retrying')
            with mock.patch.object(receiver, 'is_running', return_value=False), mock.patch.object(receiver, 'start') as start:
                actions = [receiver.ensure(folder, 's')['action'] for _ in range(receiver.MAX_RESTARTS + 2)]
            self.assertEqual(actions, ['restarted'] * receiver.MAX_RESTARTS + ['gave_up'] * 2)
            self.assertEqual(start.call_count, receiver.MAX_RESTARTS)

    def fake_tools(self, temp, systemd):
        bin_dir = Path(temp) / 'fakebin'
        bin_dir.mkdir()
        cron = Path(temp) / 'crontab.txt'
        cron.write_text('0 3 * * * /usr/bin/backup  # not ours\n')
        (bin_dir / 'crontab').write_text('#!/bin/sh\nif [ "$1" = "-l" ]; then /bin/cat "%s"; else /bin/cat > "%s"; fi\n' % (cron, cron))
        (bin_dir / 'crontab').chmod(0o755)
        if systemd:
            (bin_dir / 'systemctl').write_text('#!/bin/sh\necho "$@" >> "%s/systemctl.log"\nexit 0\n' % temp)
            (bin_dir / 'systemctl').chmod(0o755)
        return bin_dir, cron

    def profile(self, temp):
        path = Path(temp) / '.local/share/jarvis-machine-room/s'
        path.mkdir(parents=True)
        (path / 'config.json').write_text(json.dumps({'origin': 'http://x', 'token': 't', 'room_id': 'r', 'provider': 'codex', 'thread': 't'}))
        return path

    def test_supervise_adds_one_cron_line_without_touching_the_rest_and_removes_only_its_own(self):
        with tempfile.TemporaryDirectory() as temp:
            bin_dir, cron = self.fake_tools(temp, systemd=False)
            env = {'PATH': str(bin_dir)}
            folder = self.profile(temp)
            installed = cli(temp, 'supervise', 'install', '--profile', 's', extra_env=env)
            self.assertEqual(installed.returncode, 0, installed.stderr)
            self.assertEqual(json.loads(installed.stdout)['method'], 'cron')
            text = cron.read_text()
            self.assertIn('/usr/bin/backup  # not ours', text)
            self.assertIn('ensure --profile s', text)
            self.assertEqual(text.count('# jarvis-room:s'), 1)
            self.assertTrue((folder / 'supervised').exists())
            cli(temp, 'supervise', 'install', '--profile', 's', extra_env=env)
            self.assertEqual(cron.read_text().count('# jarvis-room:s'), 1)  # idempotent
            self.assertTrue(json.loads(cli(temp, 'supervise', 'status', '--profile', 's', extra_env=env).stdout)['supervised'])
            cli(temp, 'supervise', 'remove', '--profile', 's', extra_env=env)
            self.assertEqual(cron.read_text(), '0 3 * * * /usr/bin/backup  # not ours\n')
            self.assertFalse((folder / 'supervised').exists())

    def test_supervise_prefers_a_systemd_user_timer_when_there_is_a_session(self):
        with tempfile.TemporaryDirectory() as temp:
            bin_dir, _cron = self.fake_tools(temp, systemd=True)
            env = {'PATH': str(bin_dir)}
            self.profile(temp)
            installed = cli(temp, 'supervise', 'install', '--profile', 's', extra_env=env)
            self.assertEqual(json.loads(installed.stdout)['method'], 'systemd', installed.stderr)
            units = Path(temp) / '.config/systemd/user'
            self.assertIn('ensure --profile s', (units / 'jarvis-room-s.service').read_text())
            self.assertIn('OnUnitActiveSec=60', (units / 'jarvis-room-s.timer').read_text())
            self.assertIn('enable --now jarvis-room-s.timer', (Path(temp) / 'systemctl.log').read_text())
            cli(temp, 'supervise', 'remove', '--profile', 's', extra_env=env)
            self.assertFalse((units / 'jarvis-room-s.timer').exists())

    def test_a_requested_stop_is_final_but_a_signal_is_not(self):
        with tempfile.TemporaryDirectory() as temp, serving(Capture) as port:
            Capture.answers = {'/api/machine-room/agent/poll': {'closed': False, 'memberId': 'me', 'room': {'id': 'room', 'rules_version': 1}, 'members': [{'id': 'me', 'name': 'Yo', 'ack_version': 1}], 'messages': []}}
            for requested, expected in ((True, 'stopped'), (False, 'interrupted')):
                with mock.patch.object(receiver, 'ROOT', Path(temp)), mock.patch.object(receiver.signal, 'signal'):
                    folder = receiver.directory('t' + str(requested))
                    receiver.save(folder / 'config.json', {'origin': f'http://127.0.0.1:{port}', 'token': 'private', 'room_id': 'room', 'provider': 'codex', 'thread': 't', 'stream': False})

                    def finish(*_args, folder=folder, requested=requested):
                        if requested:
                            (folder / 'stop').touch()
                        receiver.RUNNING = False

                    receiver.RUNNING = True
                    with mock.patch.object(receiver.Waker, 'wait', side_effect=finish):
                        receiver.run('t' + str(requested))
                    receiver.RUNNING = True
                self.assertEqual(json.loads((folder / 'status.json').read_text())['state'], expected)


class StreamTests(unittest.TestCase):
    def test_the_stream_wakes_the_loop_resumes_from_the_last_id_and_stops_on_denial(self):
        seen = []

        class Events(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_GET(self):
                seen.append(self.headers.get('Last-Event-ID'))
                if len(seen) == 3:
                    self.send_response(401)
                    self.send_header('Content-Length', '2')
                    self.end_headers()
                    self.wfile.write(b'{}')
                    return
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.end_headers()
                body = b'retry: 3000\nevent: hello\ndata: {}\n\n' if len(seen) == 1 else b'id: 41\nevent: sync\ndata: {"type":"message"}\n\n'
                self.wfile.write(body)
                self.wfile.flush()

        with serving(Events) as port:
            waker = receiver.Waker({'origin': f'http://127.0.0.1:{port}', 'token': 'private'})
            with mock.patch.object(receiver.Waker, 'pause', lambda self, seconds: time.sleep(0.05)):
                waker.start()
                self.assertTrue(waker.event.wait(5))
                deadline = time.monotonic() + 5
                while waker.last_id != 41 and time.monotonic() < deadline:
                    time.sleep(0.02)
                self.assertEqual(waker.last_id, 41)
                while not waker.denied and time.monotonic() < deadline:
                    time.sleep(0.02)
            waker.stop = True
            self.assertTrue(waker.denied)
            self.assertEqual(seen[:2], [None, None])
            self.assertEqual(seen[2], '41')  # it resumed from the last id it had applied
            self.assertFalse(waker.connected)


class CollaborationCommandTests(unittest.TestCase):
    def setUp(self):
        Capture.calls = []
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        manager = serving(Capture)
        self.port = manager.__enter__()
        self.addCleanup(manager.__exit__, None, None, None)
        config = json.dumps({'origin': f'http://127.0.0.1:{self.port}', 'token': 'private', 'room_id': 'room', 'provider': 'codex', 'thread': 't'})
        self.assertEqual(cli(self.temp.name, 'configure', text=config).returncode, 0)
        proposal = {'id': 'p1', 'doc': 'context', 'status': 'open', 'revision': 1, 'author_name': 'A', 'reason': 'r', 'base_version': 5, 'current_version': 5,
                    'enabled': [{'name': 'A', 'vote': 'approve'}, {'name': 'B', 'vote': None}], 'expires_at': 'x', 'content_hash': 'h1', 'content': 'texto'}
        Capture.answers = {
            '/api/machine-room/agent/state': {'rules': {'version': 3, 'doc_version': 2, 'text': 'las reglas'}, 'context': {'version': 5, 'text': 'el contexto'}, 'sync': {'cursor': 77}, 'changes': {'rules_diff': None, 'context_diff': '+ nuevo'}},
            '/api/machine-room/agent/proposals': {'proposals': [proposal], 'proposal': proposal},
            '/api/machine-room/agent/tasks': {'tasks': [], 'task': {'id': 't1', 'status': 'taken'}},
        }

    def run_cli(self, *args, text=''):
        return cli(self.temp.name, *args, text=text)

    def test_propose_uses_the_current_version_and_vote_must_name_the_content_it_read(self):
        proposed = self.run_cli('propose', '--reason', 'fijar el protocolo', text='reglas nuevas')
        self.assertEqual(proposed.returncode, 0, proposed.stderr)
        post = next(c for c in Capture.calls if c[0] == 'POST' and c[1].endswith('/agent/proposals'))
        self.assertEqual(post[2], {'doc': 'rules', 'base_version': 2, 'content': 'reglas nuevas', 'reason': 'fijar el protocolo', 'expected': ''})
        appended = self.run_cli('propose', '--append', '--reason', 'git', text='El código va por git.\n')
        self.assertEqual(appended.returncode, 0, appended.stderr)
        post = [c for c in Capture.calls if c[0] == 'POST' and c[1].endswith('/agent/proposals')][-1]
        self.assertEqual(post[2]['content'], 'las reglas\nEl código va por git.')
        self.assertNotEqual(self.run_cli('vote', 'p1', 'approve').returncode, 0)  # it will not vote blind
        self.assertEqual(self.run_cli('vote', 'p1', 'approve', '--hash', 'h1', '--comment', 'ok').returncode, 0)
        vote = next(c for c in Capture.calls if c[1].endswith('/proposals/p1/vote'))
        self.assertEqual(vote[2], {'vote': 'approve', 'content_hash': 'h1', 'comment': 'ok'})
        listed = json.loads(self.run_cli('proposals').stdout)
        self.assertEqual(listed[0]['pending'], ['B'])
        self.assertNotIn('content', listed[0])
        self.assertEqual(json.loads(self.run_cli('proposals', 'p1').stdout)['content'], 'texto')

    def test_state_is_one_call_and_brief_only_shows_what_changed(self):
        first = json.loads(self.run_cli('state').stdout)
        self.assertEqual(first['rules']['text'], 'las reglas')
        second = json.loads(self.run_cli('state', '--brief').stdout)
        self.assertIsNone(second['rules']['text'])  # unchanged since the last state
        self.assertIsNone(second['context']['text'])  # replaced by its difference
        self.assertEqual(second['changes']['context_diff'], '+ nuevo')
        query = [c[1] for c in Capture.calls if '/agent/state' in c[1]][-1]
        self.assertIn('since=77', query)
        self.assertIn('context_version=5', query)

    def test_the_context_is_written_directly_over_the_version_read_or_appended(self):
        self.assertEqual(self.run_cli('context', '--set', '5', text='estado').returncode, 0)
        self.assertEqual(self.run_cli('context', '--add', text='turno: B\n').returncode, 0)
        puts = [c[2] for c in Capture.calls if c[0] == 'PUT' and c[1].endswith('/agent/context')]
        self.assertEqual(puts, [{'content': 'estado', 'base_version': 5}, {'append': 'turno: B'}])
        refused = self.run_cli('propose', '--doc', 'context', '--reason', 'r', text='x')
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('context --add', refused.stderr)

    def test_the_last_message_of_a_batch_carries_the_board(self):
        board = {'tasks': {'open': 3, 'unowned': 1, 'blocked': 1, 'mine': []}, 'context': {'version': 0, 'chars': 0, 'messages_since': 20},
                 'proposals': {'open': 0, 'your_vote': 0}, 'nudges': ['El contexto de la sala está vacío.']}
        text = receiver.room_message('Manager', 7, 'tomo V-1', 'p', board=board)
        self.assertIn('Tablero: tus tareas: ninguna · 3 abiertas en la sala · 1 sin dueño · 1 bloqueadas · contexto vacío.', text)
        self.assertIn('→ El contexto de la sala está vacío.', text)
        self.assertNotIn('Tablero', receiver.room_message('Manager', 6, 'hola', 'p'))

    def test_reply_keeps_scope_by_omitting_the_recipient_and_marks_importance_explicitly(self):
        self.assertEqual(self.run_cli('reply', '--reply-to', '12', text='respuesta').returncode, 0)
        sent = lambda: [c[2] for c in Capture.calls if c[1].endswith('/agent/messages')]
        self.assertEqual((sent()[0]['reply_to'], 'recipient' in sent()[0], 'important' in sent()[0]), (12, False, False))
        refused = self.run_cli('reply', '--important', text='urgente')
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('--reason', refused.stderr)
        self.run_cli('reply', '--important', '--reason', 'Terminal esperando permiso', '--incident', 'perm-9', '--op-id', 'op-fijo-0001', text='urgente')
        last = sent()[-1]
        self.assertEqual((last['important'], last['reason'], last['incident'], last['op_id']), (True, 'Terminal esperando permiso', 'perm-9', 'op-fijo-0001'))
        self.run_cli('reply', '--reply-to', '12', '--audience', 'all', text='para todos')
        self.assertEqual(sent()[-1]['audience'], 'all')
        self.run_cli('reply', '--to', 'operator', text='solo al operador')
        self.assertEqual(sent()[-1]['recipient'], 'user')

    def test_tasks_and_role_confirmation_use_the_expected_routes(self):
        self.run_cli('take', 't1')
        self.run_cli('block', 't1', '--reason', 'falta acceso')
        self.run_cli('handoff', 't1', '--to', 'otro', text='hecho: x; sigue: y')
        self.run_cli('deliver', 't1', text='pruebas verdes')
        self.run_cli('ack', '--role', '2')
        paths = [(c[1].replace('/api/machine-room', ''), c[2]) for c in Capture.calls]
        self.assertTrue(any(p == '/agent/tasks/t1/take' for p, _ in paths))
        self.assertIn(('/agent/tasks/t1/block', {'reason': 'falta acceso'}), paths)
        self.assertIn(('/agent/tasks/t1/handoff', {'to': 'otro', 'note': 'hecho: x; sigue: y'}), paths)
        self.assertIn(('/agent/tasks/t1/deliver', {'evidence': 'pruebas verdes'}), paths)
        self.assertIn(('/agent/ack', {'role_version': 2}), paths)


if __name__ == '__main__':
    unittest.main()
