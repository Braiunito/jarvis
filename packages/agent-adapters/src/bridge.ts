/**
 * El puente: lo que corre entre el wrapper y la CLI cuando un turno admite mensajes nuevos.
 *
 * `claude -p <prompt>` y `codex exec` leen el encargo y dejan de escuchar. Para meter un mensaje en
 * un turno en marcha hace falta tener abierto el canal que cada uno ofrece —la entrada
 * `stream-json` de Claude Code y `turn/steer` del `app-server` de Codex—, y alguien en la máquina
 * que lo sostenga mientras el core no mira. Eso es este script.
 *
 * El contrato con el core son ficheros y líneas:
 *   · el core deja `inbox/<id>.msg` (con `rename`, así que nunca se lee a medias);
 *   · el puente escribe en la salida del run `{"type":"jarvis.steer","id":…,"state":…}`:
 *     `claimed` antes de entregar, y después `delivered` o `rejected`;
 *   · al terminar el turno renombra `inbox` a `inbox.closed`: desde ese instante no se acepta nada.
 *
 * Un mensaje sin `claimed` no llegó al agente y se puede ejecutar como un trabajo normal. Con
 * `claimed` y sin resolución no se sabe, y el core no lo repite.
 *
 * Python sin dependencias porque es lo que hay en todas las máquinas de la flota.
 */
export const BRIDGE_SCRIPT = String.raw`#!/usr/bin/env python3
# jarvis bridge — generated, do not edit
import glob, json, os, queue, re, signal, subprocess, sys, threading, time

SPOOL = sys.argv[1]
INBOX = os.path.join(SPOOL, 'inbox')
with open(os.path.join(SPOOL, 'request.json'), encoding='utf-8') as handle:
    REQUEST = json.load(handle)
PROMPT = REQUEST['prompt']
CHILD = None

def emit(record):
    sys.stdout.write(json.dumps(record, ensure_ascii=False) + '\n')
    sys.stdout.flush()

def steer_event(message_id, state, **extra):
    emit(dict({'type': 'jarvis.steer', 'id': message_id, 'state': state}, **extra))

def forward(signum, _frame):
    if CHILD is not None and CHILD.poll() is None:
        CHILD.send_signal(signum)
        try:
            CHILD.wait(timeout=4)
        except subprocess.TimeoutExpired:
            CHILD.kill()
    sys.exit(128 + signum)

def die_with_parent():
    """Si al puente lo matan a lo bruto, el agente no se queda trabajando solo."""
    try:
        import ctypes
        ctypes.CDLL(None).prctl(1, signal.SIGKILL)
    except (OSError, AttributeError, ImportError):
        pass

def start(argv):
    global CHILD
    CHILD = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0,
                             preexec_fn=die_with_parent)
    lines = queue.Queue()
    def pump():
        for raw in iter(CHILD.stdout.readline, b''):
            lines.put(raw.decode('utf-8', 'replace'))
        lines.put(None)
    threading.Thread(target=pump, daemon=True).start()
    return lines

def send(record):
    data = (json.dumps(record) + '\n').encode('utf-8')
    while data:
        data = data[CHILD.stdin.write(data):]

def take_messages():
    """Reclama lo que haya en el buzón, en orden de llegada."""
    found = []
    paths = glob.glob(os.path.join(INBOX, '*.msg'))
    for path in sorted(paths, key=lambda p: (os.path.getmtime(p) if os.path.exists(p) else 0, p)):
        claimed = path[:-4] + '.taken'
        try:
            os.rename(path, claimed)
            with open(claimed, encoding='utf-8') as handle:
                found.append(json.load(handle))
        except (OSError, ValueError):
            continue
    return found

def close_inbox():
    """Cierra el buzón. Devuelve False si quedaba algo dentro, y entonces sigue abierto."""
    closed = INBOX + '.closed'
    try:
        os.rename(INBOX, closed)
    except OSError:
        return True
    if glob.glob(os.path.join(closed, '*.msg')):
        os.rename(closed, INBOX)
        return False
    return True

# ---- Claude Code -----------------------------------------------------------

def claude_effort(session_id, since):
    """El esfuerzo no viaja en el stream: queda en el transcript, junto a cada respuesta.

    Sólo valen las respuestas de este trabajo: al reanudar, las anteriores pueden decir otro.
    """
    if not session_id or not re.match(r'^[A-Za-z0-9_-]+$', session_id):
        return None
    root = os.environ.get('CLAUDE_CONFIG_DIR') or os.path.expanduser('~/.claude')
    for path in glob.glob(os.path.join(root, 'projects', '*', session_id + '.jsonl')):
        try:
            with open(path, 'rb') as handle:
                handle.seek(0, 2)
                handle.seek(max(0, handle.tell() - 262144))
                tail = handle.read().decode('utf-8', 'replace')
        except OSError:
            continue
        for line in reversed(tail.split('\n')):
            try:
                record = json.loads(line)
            except ValueError:
                continue
            if (isinstance(record, dict) and record.get('type') == 'assistant' and record.get('effort')
                    and str(record.get('timestamp', '')) >= since):
                return record['effort']
    return None

def claude_message(text, message_id=None):
    record = {'type': 'user', 'message': {'role': 'user', 'content': text}}
    if message_id:
        record['uuid'] = message_id
    send(record)

def run_claude():
    lines = start(REQUEST['argv'] + ['--input-format', 'stream-json', '--replay-user-messages'])
    claude_message(PROMPT)
    waiting = {}        # uuid -> id del mensaje, entregado al CLI y sin confirmar
    answered = False    # el último turno ya cerró y no hay nada posterior pendiente
    session_id = None
    effort = None
    since = time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime())
    counter = 0
    open_ = True
    while True:
        try:
            line = lines.get(timeout=0.3)
        except queue.Empty:
            line = ''
        if line is None:
            break
        if line:
            try:
                record = json.loads(line)
            except ValueError:
                record = None
            replay = isinstance(record, dict) and record.get('isReplay') is True
            if replay:
                message_id = waiting.pop(record.get('uuid'), None)
                if message_id:
                    steer_event(message_id, 'delivered')
                    answered = False
            else:
                # La repetición del propio encargo no es algo que haya dicho el agente.
                if not (isinstance(record, dict) and record.get('type') == 'command_lifecycle'):
                    sys.stdout.write(line if line.endswith('\n') else line + '\n')
                    sys.stdout.flush()
            if isinstance(record, dict):
                session_id = record.get('session_id') or session_id
                if record.get('type') in ('assistant', 'result') and effort is None:
                    effort = claude_effort(session_id, since)
                    if effort:
                        emit({'type': 'jarvis.meta', 'effort': effort})
                if record.get('type') == 'result':
                    answered = True
        if open_:
            for message in take_messages():
                counter += 1
                uuid = '00000000-0000-4000-8000-%012x' % counter
                steer_event(message['id'], 'claimed')
                try:
                    claude_message(message['text'], uuid)
                    waiting[uuid] = message['id']
                    answered = False
                except OSError:
                    steer_event(message['id'], 'rejected', reason='the agent closed its input')
            if answered and not waiting and close_inbox():
                open_ = False
                try:
                    CHILD.stdin.close()
                except OSError:
                    pass
    code = CHILD.wait()
    if effort is None:
        effort = claude_effort(session_id, since)
        if effort:
            emit({'type': 'jarvis.meta', 'effort': effort})
    return code

# ---- Codex -----------------------------------------------------------------

def codex_item(item):
    """De un item del app-server al registro que ya escribe codex exec --json."""
    kind = item.get('type')
    if kind == 'agentMessage':
        return {'id': item.get('id'), 'type': 'agent_message', 'text': item.get('text', '')}
    if kind == 'reasoning':
        text = '\n'.join(item.get('summary') or item.get('content') or [])
        return {'id': item.get('id'), 'type': 'reasoning', 'text': text} if text else None
    if kind == 'commandExecution':
        return {'id': item.get('id'), 'type': 'command_execution', 'command': item.get('command'),
                'aggregated_output': item.get('aggregatedOutput') or '', 'exit_code': item.get('exitCode')}
    if kind == 'fileChange':
        return {'id': item.get('id'), 'type': 'file_change', 'changes': item.get('changes')}
    if kind == 'userMessage':
        return None
    return dict(item)

# Lo que dura y se quiere ver mientras corre; un mensaje llega entero al completarse.
SHOWN_RUNNING = ('commandExecution', 'fileChange', 'webSearch', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall')

class Subagents:
    """Los agentes que lanza este turno. Cada uno trabaja en su hilo; aquí se sabe de quién es cada cosa."""

    def __init__(self):
        self.launched = {}      # hilo del agente -> id del item que lo lanzó
        self.failed = set()

    def activity(self, method, item, owner):
        thread, kind = item.get('agentThreadId'), item.get('kind')
        if not thread:
            return
        if kind == 'started':
            if thread not in self.launched:
                self.launched[thread] = item.get('id')
                self.tell('item.started', item, owner)
        elif method == 'item/completed' and thread in self.launched and kind in ('completed', 'interrupted') and thread not in self.failed:
            self.tell('item.completed', dict(item, id=self.launched[thread]), owner)

    def tell(self, event, item, owner):
        emit(dict({'type': event, 'item': codex_item(item)}, **({'agent': owner} if owner else {})))

    def hear(self, method, body):
        """Algo que pasó en el hilo de un agente."""
        owner = self.launched[body['threadId']]
        item = body.get('item') or {}
        if item.get('type') == 'subAgentActivity':
            self.activity(method, item, owner)
        elif method == 'item/started' and item.get('type') in SHOWN_RUNNING:
            self.tell('item.started', item, owner)
        elif method == 'item/completed' and codex_item(item):
            self.tell('item.completed', item, owner)
        elif method == 'turn/started':
            self.failed.discard(body['threadId'])
        elif method == 'turn/completed' and (body.get('turn') or {}).get('status') == 'failed':
            self.failed.add(body['threadId'])
            reason = ((body.get('turn') or {}).get('error') or {}).get('message') or ''
            emit({'type': 'item.completed', 'item': {'type': 'subAgentActivity', 'id': owner, 'kind': 'failed', 'text': reason}})

def run_codex():
    params = REQUEST['codex']
    lines = start(REQUEST['argv'])
    next_id = [0]
    def request(method, body):
        next_id[0] += 1
        send({'id': next_id[0], 'method': method, 'params': body})
        return next_id[0]
    def receive(timeout):
        try:
            line = lines.get(timeout=timeout)
        except queue.Empty:
            return {}
        if line is None:
            return None
        try:
            record = json.loads(line)
        except ValueError:
            return {}
        return record if isinstance(record, dict) else {}

    state = {'thread': None, 'turn': None, 'done': None, 'usage': None}
    steering = {}       # id de petición -> id del mensaje
    subagents = Subagents()

    def handle(record):
        method = record.get('method')
        body = record.get('params') or {}
        if method and 'id' in record:
            # Nadie puede contestar aprobaciones aquí: se rechazan en vez de dejar el turno colgado.
            send({'id': record['id'], 'error': {'code': -32601, 'message': 'not available in an unattended Jarvis run'}})
            return
        if method is None:
            message_id = steering.pop(record.get('id'), None)
            if message_id:
                if 'error' in record:
                    steer_event(message_id, 'rejected', reason=str(record['error'].get('message', '')))
                else:
                    steer_event(message_id, 'delivered')
            return
        if body.get('threadId') not in (None, state['thread']):
            # Un agente lanzado por éste: se cuenta como suyo, nunca como la respuesta de este trabajo.
            if body['threadId'] in subagents.launched:
                subagents.hear(method, body)
            return
        if method in ('item/started', 'item/completed') and (body.get('item') or {}).get('type') == 'subAgentActivity':
            subagents.activity(method, body['item'], None)
        elif method == 'item/started':
            item = body.get('item') or {}
            if item.get('type') in SHOWN_RUNNING:
                emit({'type': 'item.started', 'item': codex_item(item)})
        elif method == 'item/completed':
            item = codex_item(body.get('item') or {})
            if item:
                emit({'type': 'item.completed', 'item': item})
        elif method == 'thread/tokenUsage/updated':
            state['usage'] = (body.get('tokenUsage') or {}).get('last')
        elif method == 'turn/completed':
            turn = body.get('turn') or {}
            if state['turn'] in (None, turn.get('id')):
                state['done'] = turn
        elif method == 'error' and not body.get('willRetry'):
            emit({'type': 'error', 'message': (body.get('error') or {}).get('message', 'codex reported an error')})

    def call(method, body):
        wanted = request(method, body)
        deadline = time.time() + 120
        while time.time() < deadline:
            record = receive(1)
            if record is None:
                break
            if record.get('id') == wanted and 'method' not in record:
                if 'error' in record:
                    raise RuntimeError(method + ': ' + str(record['error'].get('message')))
                return record.get('result') or {}
            if record:
                handle(record)
        raise RuntimeError(method + ': codex app-server did not answer')

    try:
        call('initialize', {'clientInfo': {'name': 'jarvis', 'title': 'Jarvis', 'version': '1'}})
        send({'method': 'initialized'})
        thread_params = {'cwd': os.getcwd(), 'approvalPolicy': 'never', 'sandbox': params['sandbox']}
        if params.get('model'):
            thread_params['model'] = params['model']
        if params.get('threadId'):
            thread_params['threadId'] = params['threadId']
            opened = call('thread/resume', thread_params)
        else:
            if params.get('ephemeral'):
                thread_params['ephemeral'] = True
            opened = call('thread/start', thread_params)
        state['thread'] = opened['thread']['id']
        emit({'type': 'thread.started', 'thread_id': state['thread']})
        effort = params.get('effort') or opened.get('reasoningEffort')
        emit({'type': 'jarvis.meta', 'model': opened.get('model'), 'effort': effort})
        turn_params = {'threadId': state['thread'], 'input': [{'type': 'text', 'text': PROMPT}]}
        if params.get('effort'):
            turn_params['effort'] = params['effort']
        state['turn'] = call('turn/start', turn_params)['turn']['id']
        emit({'type': 'turn.started'})
        grace = None
        while True:
            record = receive(0.3)
            if record is None:
                break
            if record:
                handle(record)
            if state['done'] is None:
                for message in take_messages():
                    steer_event(message['id'], 'claimed')
                    wanted = request('turn/steer', {'threadId': state['thread'], 'expectedTurnId': state['turn'],
                                                    'input': [{'type': 'text', 'text': message['text']}]})
                    steering[wanted] = message['id']
            else:
                grace = grace or time.time() + 10
                # Antes de salir se espera la respuesta de lo que se estaba entregando.
                if (not steering or time.time() > grace) and close_inbox():
                    break
    except (RuntimeError, OSError, KeyError) as error:
        emit({'type': 'turn.failed', 'error': {'message': str(error)}})
        return 1
    finally:
        if CHILD.poll() is None:
            try:
                CHILD.stdin.close()
                CHILD.wait(timeout=5)
            except (OSError, subprocess.TimeoutExpired):
                CHILD.kill()

    done = state['done']
    if done and done.get('status') == 'completed':
        emit({'type': 'turn.completed', 'usage': state['usage']})
        return 0
    message = ((done or {}).get('error') or {}).get('message') or 'the Codex turn did not complete'
    emit({'type': 'turn.failed', 'error': {'message': message}})
    return 1

def main():
    signal.signal(signal.SIGTERM, forward)
    signal.signal(signal.SIGHUP, forward)
    os.makedirs(INBOX, mode=0o700, exist_ok=True)
    return run_codex() if REQUEST['provider'] == 'codex' else run_claude()

if __name__ == '__main__':
    sys.exit(main())
`;

/** Lo que el puente lee de `request.json`. El encargo viaja aquí y no en la línea de comandos. */
export interface BridgeRequest {
  provider: 'claude' | 'codex';
  argv: string[];
  prompt: string;
  codex?: {
    threadId: string | null;
    sandbox: string;
    model: string | null;
    effort: string | null;
    /** De usar y tirar: Codex no guarda el hilo. */
    ephemeral?: boolean;
  };
}
