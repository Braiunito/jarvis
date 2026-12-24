/**
 * Migraciones: SQL versionado y monotónico.
 *
 * Van en TypeScript en vez de en ficheros `.sql` sueltos por una razón práctica: así el binario
 * compilado lleva el esquema dentro y no hay un paso de build que copiar ficheros ni una ruta que
 * resolver en tiempo de ejecución. El contenido sigue siendo SQL explícito, sin ORM ni DSL.
 *
 * Reglas: una migración aplicada no se edita nunca (el checksum lo impide) y no hay migraciones
 * destructivas mientras la ventana de rollback siga abierta. La v19 es la excepción, decidida por
 * el dueño el 2026-11-07: ver su comentario.
 */
export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'core',
    sql: `
      -- Un workspace es la identidad estable de «esta sesión de agente, para Jarvis».
      -- UNIQUE sobre la SessionRef: abrir dos veces la misma sesión da el mismo workspace.
      CREATE TABLE workspaces (
        id                     TEXT PRIMARY KEY,
        session_host           TEXT NOT NULL,
        provider               TEXT NOT NULL,
        session_id             TEXT NOT NULL,
        cwd                    TEXT,
        source_root            TEXT,
        title                  TEXT,
        created_by             TEXT NOT NULL,
        created_at             TEXT NOT NULL,
        updated_at             TEXT NOT NULL,
        last_opened_at         TEXT,
        provenance             TEXT NOT NULL DEFAULT 'jarvis',
        source_installation_id TEXT,
        source_conversation_id TEXT,
        UNIQUE (session_host, provider, session_id)
      );
      CREATE UNIQUE INDEX idx_workspaces_source
        ON workspaces (source_installation_id, source_conversation_id)
        WHERE source_installation_id IS NOT NULL AND source_conversation_id IS NOT NULL;
      CREATE INDEX idx_workspaces_opened ON workspaces (last_opened_at DESC);

      -- Borrador por workspace y usuario, con versión para compare-and-swap.
      CREATE TABLE drafts (
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        user_id      TEXT NOT NULL,
        body         TEXT NOT NULL,
        version      INTEGER NOT NULL,
        updated_at   TEXT NOT NULL,
        PRIMARY KEY (workspace_id, user_id)
      );

      -- Auditoría operacional: sólo se inserta, nunca se actualiza ni se borra.
      CREATE TABLE audit_events (
        id           TEXT PRIMARY KEY,
        at           TEXT NOT NULL,
        actor_user   TEXT NOT NULL,
        event_type   TEXT NOT NULL,
        request_id   TEXT,
        workspace_id TEXT,
        run_id       TEXT,
        host         TEXT,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX idx_audit_at ON audit_events (at DESC);
      CREATE INDEX idx_audit_run ON audit_events (run_id);

      -- Último snapshot bueno conocido de cuenta/cuota por proveedor y host de ejecución.
      CREATE TABLE usage_snapshots (
        provider       TEXT NOT NULL,
        execution_host TEXT NOT NULL,
        account_json   TEXT,
        limits_json    TEXT NOT NULL,
        fetched_at     TEXT NOT NULL,
        refresh_error  TEXT,
        PRIMARY KEY (provider, execution_host)
      );

      -- Capacidades por host, conservadas para poder seguir sirviendo con la sonda caída.
      CREATE TABLE host_capabilities (
        host          TEXT PRIMARY KEY,
        binaries_json TEXT NOT NULL,
        providers_json TEXT NOT NULL,
        tmux          INTEGER NOT NULL,
        probed_at     TEXT NOT NULL,
        error         TEXT
      );
    `,
  },
  {
    version: 2,
    name: 'runs',
    sql: `
      -- Un run: la intención, el destino efectivo (snapshot) y su estado confirmado.
      CREATE TABLE runs (
        id                  TEXT PRIMARY KEY,
        workspace_id        TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        created_by          TEXT NOT NULL,
        provider            TEXT NOT NULL,
        session_id          TEXT,
        prompt              TEXT NOT NULL,
        work_host           TEXT NOT NULL,
        execution_host      TEXT NOT NULL,
        strategy            TEXT NOT NULL,
        strategy_reason     TEXT,
        cwd                 TEXT,
        permission_profile  TEXT NOT NULL,
        model               TEXT,
        status              TEXT NOT NULL,
        attempt             INTEGER NOT NULL DEFAULT 1,
        parent_run_id       TEXT REFERENCES runs(id),
        remote_name         TEXT,
        remote_spool_dir    TEXT,
        remote_cursor_bytes INTEGER NOT NULL DEFAULT 0,
        last_event_seq      INTEGER NOT NULL DEFAULT -1,
        created_at          TEXT NOT NULL,
        started_at          TEXT,
        finished_at         TEXT,
        cancel_requested_at TEXT,
        deadline_at         TEXT,
        exit_code           INTEGER,
        error_code          TEXT,
        error_message       TEXT,
        result_ok           INTEGER,
        result_summary      TEXT
      );
      CREATE INDEX idx_runs_workspace ON runs (workspace_id, created_at DESC);
      CREATE INDEX idx_runs_status ON runs (status, created_at DESC);

      -- El event log. 'seq' es identidad pública: empieza en 0 por run y nunca se reutiliza.
      CREATE TABLE run_events (
        run_id        TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        seq           INTEGER NOT NULL,
        at            TEXT NOT NULL,
        type          TEXT NOT NULL,
        payload_json  TEXT NOT NULL,
        payload_bytes INTEGER NOT NULL,
        compacted     INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (run_id, seq)
      );

      -- Repetir una mutación con la misma clave devuelve el mismo recurso, no otro.
      CREATE TABLE idempotency_keys (
        scope         TEXT NOT NULL,
        key           TEXT NOT NULL,
        request_hash  TEXT NOT NULL,
        resource_type TEXT,
        resource_id   TEXT,
        response_json TEXT,
        created_at    TEXT NOT NULL,
        expires_at    TEXT NOT NULL,
        PRIMARY KEY (scope, key)
      );

      -- Trabajo interno corto. No representa el proceso remoto: sólo lo que el core debe hacer.
      CREATE TABLE jobs (
        id            TEXT PRIMARY KEY,
        kind          TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id   TEXT NOT NULL,
        status        TEXT NOT NULL,
        available_at  TEXT NOT NULL,
        attempts      INTEGER NOT NULL DEFAULT 0,
        max_attempts  INTEGER NOT NULL DEFAULT 5,
        last_error    TEXT,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
      CREATE INDEX idx_jobs_ready ON jobs (status, available_at);

      -- Un lease corto y recuperable. Nunca se mantiene mientras el agente trabaja.
      CREATE TABLE leases (
        resource_type TEXT NOT NULL,
        resource_id   TEXT NOT NULL,
        owner_id      TEXT NOT NULL,
        acquired_at   TEXT NOT NULL,
        expires_at    TEXT NOT NULL,
        PRIMARY KEY (resource_type, resource_id)
      );

      -- Metadata de adjuntos: el contenido es efímero y remoto, esto es lo que permite limpiarlo.
      CREATE TABLE attachments (
        id              TEXT PRIMARY KEY,
        owner_user      TEXT NOT NULL,
        workspace_id    TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
        scope_id        TEXT NOT NULL,
        provider        TEXT NOT NULL,
        session_host    TEXT NOT NULL,
        execution_host  TEXT NOT NULL,
        strategy        TEXT NOT NULL,
        display_name    TEXT NOT NULL,
        mime_type       TEXT NOT NULL,
        size_bytes      INTEGER NOT NULL,
        remote_path     TEXT NOT NULL,
        state           TEXT NOT NULL,
        created_at      TEXT NOT NULL,
        expires_at      TEXT NOT NULL,
        claimed_run_id  TEXT REFERENCES runs(id) ON DELETE SET NULL,
        released_at     TEXT
      );
      CREATE INDEX idx_attachments_state ON attachments (state, expires_at);
    `,
  },
  {
    version: 3,
    name: 'plans',
    sql: `
      -- Un plan del Assistant: lineal a propósito en el MVP.
      CREATE TABLE plans (
        id           TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        created_by   TEXT NOT NULL,
        objective    TEXT NOT NULL,
        status       TEXT NOT NULL,
        current_step INTEGER NOT NULL DEFAULT 0,
        created_at   TEXT NOT NULL,
        updated_at   TEXT NOT NULL,
        finished_at  TEXT,
        summary      TEXT
      );
      CREATE INDEX idx_plans_status ON plans (status, updated_at DESC);

      CREATE TABLE plan_steps (
        id              TEXT PRIMARY KEY,
        plan_id         TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
        ordinal         INTEGER NOT NULL,
        kind            TEXT NOT NULL,
        status          TEXT NOT NULL,
        title           TEXT NOT NULL,
        input_json      TEXT NOT NULL,
        output_json     TEXT,
        run_id          TEXT REFERENCES runs(id) ON DELETE SET NULL,
        approval_id     TEXT,
        idempotency_key TEXT NOT NULL,
        attempt         INTEGER NOT NULL DEFAULT 1,
        available_at    TEXT,
        started_at      TEXT,
        finished_at     TEXT,
        error_code      TEXT,
        UNIQUE (plan_id, ordinal)
      );

      -- Una aprobación es un objeto de dominio: acción, target, permiso y caducidad.
      CREATE TABLE approvals (
        id            TEXT PRIMARY KEY,
        plan_id       TEXT REFERENCES plans(id) ON DELETE CASCADE,
        run_id        TEXT REFERENCES runs(id) ON DELETE SET NULL,
        action_type   TEXT NOT NULL,
        target_json   TEXT NOT NULL,
        action_digest TEXT NOT NULL,
        summary       TEXT NOT NULL,
        requested_by  TEXT NOT NULL,
        requested_at  TEXT NOT NULL,
        expires_at    TEXT NOT NULL,
        status        TEXT NOT NULL,
        resolved_by   TEXT,
        resolved_at   TEXT,
        consumed_at   TEXT
      );
      CREATE INDEX idx_approvals_status ON approvals (status, expires_at);
    `,
  },
  {
    version: 4,
    name: 'import_provenance',
    sql: `
      -- Mensajes traídos de LiteChat. Se guardan aparte del transcript remoto a propósito: lo
      -- importado nunca se atribuye a la sesión del agente.
      CREATE TABLE imported_messages (
        id                TEXT PRIMARY KEY,
        workspace_id      TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        source_message_id TEXT NOT NULL,
        role              TEXT NOT NULL,
        at                TEXT,
        text              TEXT NOT NULL,
        imported_at       TEXT NOT NULL,
        UNIQUE (workspace_id, source_message_id)
      );
    `,
  },
  {
    version: 5,
    name: 'workspace_title_source',
    sql: `
      -- De dónde salió el título. Existe para una regla concreta: el que escribe una persona
      -- gana siempre y no se vuelve a tocar. En el stack anterior el título automático pisaba
      -- el que el usuario había puesto, y eso es de las cosas que más molestan.
      ALTER TABLE workspaces ADD COLUMN title_source TEXT NOT NULL DEFAULT 'index';
    `,
  },
  {
    version: 6,
    name: 'plan_step_position_is_unique',
    sql: `
      -- Dos pasos no pueden ocupar la misma posición de un plan. El motor ya serializa los turnos,
      -- pero esto es lo que hace que una carrera se convierta en un error visible en vez de en un
      -- plan con un paso que nadie pidió: la base sostiene la regla aunque el proceso se equivoque.
      CREATE UNIQUE INDEX plan_steps_plan_ordinal ON plan_steps (plan_id, ordinal);
    `,
  },
  {
    version: 7,
    name: 'workspace_titled_at',
    sql: `
      -- Cuándo se puso el título. Es lo que sostiene la ventana de frescura: sin esta marca, entrar
      -- dos veces seguidas en un workspace costaba dos llamadas al modelo y podía cambiarle el
      -- nombre a alguien mientras lo estaba mirando.
      ALTER TABLE workspaces ADD COLUMN titled_at TEXT;
    `,
  },
  {
    version: 8,
    name: 'run_acknowledged',
    sql: `
      -- Cuándo alguien dio por visto un trabajo que pedía atención.
      --
      -- «Requieren atención» contaba todo lo que había fallado alguna vez, así que el aviso de la
      -- navegación no bajaba nunca: un fallo de hace tres días seguía pidiendo lo mismo que uno de
      -- hace un minuto. Un contador que no se puede vaciar deja de mirarse, y entonces no avisa de
      -- nada. Esto no borra nada: el trabajo y sus eventos siguen enteros, sólo deja de reclamar.
      ALTER TABLE runs ADD COLUMN acknowledged_at TEXT;
      ALTER TABLE runs ADD COLUMN acknowledged_by TEXT;
      CREATE INDEX idx_runs_attention ON runs (status, acknowledged_at);
    `,
  },
  {
    version: 9,
    name: 'workspace_session_pending',
    sql: `
      -- Una sesión que se estrena desde Jarvis y cuyo identificador todavía no ha confirmado el
      -- agente.
      --
      -- Claude deja fijar el suyo con --session-id, así que ahí nace ya definitivo. Codex y
      -- OpenCode generan el propio y lo dicen en su primer evento: hasta entonces el workspace
      -- lleva uno provisional, y esta marca es lo que permite sustituirlo **una vez** sin abrir la
      -- puerta a que la identidad de un workspace cambie porque sí (ADR-005).
      ALTER TABLE workspaces ADD COLUMN session_pending INTEGER NOT NULL DEFAULT 0;

      -- El trabajo que **estrena** la conversación en vez de continuarla. Lo sabe el run y no el
      -- workspace porque es una propiedad de esa ejecución: sólo el primero arranca sin reanudar,
      -- y los siguientes ya tienen algo que continuar.
      ALTER TABLE runs ADD COLUMN starts_session INTEGER NOT NULL DEFAULT 0;

      -- Si la conversación ya existe en la máquina. Una sesión creada desde Jarvis no existe allí
      -- hasta que arranca su primer trabajo, y eso permite crear el workspace vacío y escribir la
      -- primera tarea con calma en el compositor, como se hace con cualquier otra sesión.
      ALTER TABLE workspaces ADD COLUMN session_launched INTEGER NOT NULL DEFAULT 1;
    `,
  },
  {
    version: 10,
    name: 'workspace_cwd_source',
    sql: `
      -- De dónde salió el directorio de trabajo del workspace.
      --
      -- Hasta ahora el \`cwd\` sólo podía venir del índice, así que no hacía falta distinguir. Con
      -- la derivación de TEC-11 el core puede **deducirlo** del nombre del directorio de proyecto
      -- de Claude Code y confirmarlo contra la máquina, y eso es un dato de otra clase: acertado
      -- casi siempre, adivinado al fin y al cabo. Marcarlo permite que la interfaz lo diga en vez
      -- de presentarlo como un hecho, y que un directorio escrito por una persona no lo pise
      -- nunca una deducción posterior.
      ALTER TABLE workspaces ADD COLUMN cwd_source TEXT;
    `,
  },
  {
    version: 11,
    name: 'conversations',
    sql: `
      -- La conversación con el asistente local (ADR-009).
      --
      -- No es un plan. Un plan es una lista de pasos con checkpoint que puede pasarse cuatro horas
      -- esperando a que termine un run; una conversación es un ida y vuelta que se lee de arriba
      -- abajo. Comparten lo que importa —herramientas, aprobaciones, auditoría— y por eso una
      -- conversación puede acabar creando un plan, pero meterlas en la misma tabla obligaría a que
      -- una de las dos fingiera ser la otra.
      --
      -- \`workspace_id\` admite NULL a propósito: preguntar por el servidor no exige haber abierto
      -- antes una sesión de agente. Y va con ON DELETE SET NULL y no CASCADE porque borrar un
      -- workspace no debe llevarse por delante lo que se habló: la conversación deja de estar
      -- atada a esa sesión, no deja de haber ocurrido.
      CREATE TABLE conversations (
        id              TEXT PRIMARY KEY,
        title           TEXT NOT NULL,
        created_by      TEXT NOT NULL,
        workspace_id    TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
        autonomy        TEXT NOT NULL DEFAULT 'manual',
        status          TEXT NOT NULL DEFAULT 'idle',
        source          TEXT NOT NULL DEFAULT 'local',
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        last_message_at TEXT
      );
      CREATE INDEX idx_conversations_updated ON conversations (updated_at DESC);
      CREATE INDEX idx_conversations_workspace ON conversations (workspace_id);

      -- Un mensaje. \`seq\` es identidad pública dentro de la conversación y no se reutiliza jamás:
      -- es lo que hace que reconectar el stream con Last-Event-ID devuelva exactamente lo que
      -- falta. El UNIQUE lo garantiza incluso si dos turnos entraran a la vez, que es justo el
      -- caso en el que un contador en memoria se equivoca.
      CREATE TABLE chat_messages (
        id              TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        seq             INTEGER NOT NULL,
        role            TEXT NOT NULL,
        text            TEXT NOT NULL,
        tool_name       TEXT,
        tool_input      TEXT,
        tool_ok         INTEGER,
        source          TEXT,
        model_id        TEXT,
        approval_id     TEXT,
        run_ids         TEXT NOT NULL DEFAULT '[]',
        created_at      TEXT NOT NULL,
        UNIQUE (conversation_id, seq)
      );
      CREATE INDEX idx_chat_messages_conv ON chat_messages (conversation_id, seq);

      -- Una aprobación puede nacer en una conversación y no en un plan. Quien la resuelve necesita
      -- saber a dónde volver, y sobre todo: el motor que la ejecuta al aprobarla es distinto —un
      -- plan lanza un run, una conversación puede además ejecutar una capacidad MCP—.
      ALTER TABLE approvals ADD COLUMN conversation_id TEXT;
      CREATE INDEX idx_approvals_conversation ON approvals (conversation_id)
        WHERE conversation_id IS NOT NULL;

      -- Para qué paso se concedió salir a la nube.
      --
      -- Un número y no un booleano porque el permiso es **para un turno**, no para el plan: se
      -- guarda el ordinal del paso que puede pensarse fuera, y el siguiente vuelve a casa solo,
      -- sin que nadie tenga que acordarse de apagarlo. Un booleano "escalated = 1" se queda
      -- encendido para siempre y convierte una autorización puntual en una suscripción.
      ALTER TABLE plans ADD COLUMN escalate_for_step INTEGER;
    `,
  },
  {
    version: 12,
    name: 'model_spend',
    sql: `
      -- Lo que cuesta pensar.
      --
      -- Se guardan **los tokens, no el precio**: los tokens son el hecho y el precio es un
      -- parámetro que cambia y que además puede haberse configurado mal. Guardando el importe, un
      -- error de tarifa se congela en el histórico y ya no hay forma de recalcularlo; guardando
      -- los tokens, corregir la tarifa corrige también el pasado.
      --
      -- Existe porque la API no lo dice: una clave de proyecto no puede leer el saldo de la cuenta
      -- —contesta 403, le falta el scope— así que la única forma honesta de saber cuánto se lleva
      -- gastado es contarlo aquí, donde se gasta.
      CREATE TABLE model_spend (
        id                TEXT PRIMARY KEY,
        at                TEXT NOT NULL,
        model             TEXT NOT NULL,
        -- Cuál de los dos escalones: el que contesta siempre o el de la escalada.
        source            TEXT NOT NULL,
        conversation_id   TEXT,
        prompt_tokens     INTEGER NOT NULL,
        -- Los que no hubo que volver a leer. Se cobran aparte y mucho más baratos, así que
        -- mezclarlos con el resto haría que el gasto pareciera bastante mayor de lo que es.
        cached_tokens     INTEGER NOT NULL,
        completion_tokens INTEGER NOT NULL
      );
      CREATE INDEX idx_model_spend_at ON model_spend (at DESC);
      CREATE INDEX idx_model_spend_conversation ON model_spend (conversation_id)
        WHERE conversation_id IS NOT NULL;
    `,
  },
  {
    version: 13,
    name: 'chat_refs',
    sql: `
      -- Lo que se puede pulsar de un mensaje.
      --
      -- Hasta ahora el único canal de acción era \`run_ids\`, así que el asistente podía citar un
      -- trabajo y nada más: encontraba una sesión y a «ábremela» sólo sabía contestar dónde
      -- estaba. Aquí caben workspaces, sesiones, terminales ofrecidas y trabajos.
      --
      -- \`run_ids\` no se migra y se queda como está: las filas viejas lo usan, la interfaz pinta
      -- las dos cosas, y reescribir el histórico por uniformidad no arregla nada.
      ALTER TABLE chat_messages ADD COLUMN refs_json TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    version: 14,
    name: 'chat_artifacts',
    sql: `
      -- El cuerpo de lo que el asistente enseña.
      --
      -- Separado del mensaje a propósito. En \`refs_json\` va sólo el puntero, porque los últimos
      -- mensajes del hilo son también el contexto que se le pasa al modelo en cada turno: meter
      -- ahí una tabla de doscientas filas se paga en tokens mientras dure la conversación, y el
      -- frame del stream lleva el mensaje entero.
      --
      -- Un artifact es inmutable: nace con el turno y no se edita. Por eso el cuerpo es texto
      -- serializado y no columnas —nadie va a consultarlo por sus campos— y por eso se puede
      -- cachear para siempre en el navegador.
      CREATE TABLE chat_artifacts (
        id              TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        -- Sin FK a \`chat_messages\`: el artifact nace mientras el modelo razona y se ata al
        -- cerrar el turno, así que existe un rato sin mensaje al que colgarse. Si el turno se
        -- cae antes de cerrar, queda huérfano y lo barre la retención.
        message_id      TEXT,
        kind            TEXT NOT NULL,
        presentation    TEXT NOT NULL,
        title           TEXT NOT NULL,
        caption         TEXT,
        language        TEXT,
        body            TEXT NOT NULL,
        bytes           INTEGER NOT NULL,
        truncated       INTEGER NOT NULL DEFAULT 0,
        created_at      TEXT NOT NULL
      );
      CREATE INDEX idx_chat_artifacts_conversation ON chat_artifacts (conversation_id, created_at);
      CREATE INDEX idx_chat_artifacts_message ON chat_artifacts (message_id)
        WHERE message_id IS NOT NULL;
    `,
  },
  {
    version: 15,
    name: 'plan_autonomy',
    sql: `
      -- Cuánta cuerda tiene el asistente dentro de un plan.
      --
      -- No existía, y no era un olvido de columna: la autonomía se había pensado como algo de la
      -- conversación —«la elige quien escribe»— y un plan no tiene a nadie escribiendo en cada
      -- turno. Al no pasarla, el toolbox caía en su valor por defecto y **dentro de un plan no se
      -- pedía tarjeta nunca**, ni para lanzar trabajo con perfil de escritura.
      --
      -- Por defecto \`manual\`, que es lo que la casa ya usa para las conversaciones, y no el
      -- valor con el que se estaba comportando: los planes existentes pasan a preguntar, no al
      -- revés. Un cambio de conducta hacia pedir permiso no necesita justificarse; el contrario sí.
      ALTER TABLE plans ADD COLUMN autonomy TEXT NOT NULL DEFAULT 'manual';
    `,
  },
  {
    version: 16,
    name: 'chat_turn_jobs',
    sql: `
      -- La cola despierta, y sólo para lo que un reinicio perdería en silencio.
      --
      -- La tabla existe desde la v2 y nunca se usó. No se despierta como cola distribuida —sigue
      -- habiendo **un solo consumidor**, así que ADR-002 se mantiene— sino como registro durable
      -- de intención: hoy un turno vive en un \`Map\` en memoria, de modo que si el proceso muere
      -- entre que la persona escribe y el modelo contesta, lo que pidió **no existe en ningún
      -- sitio**. \`reconcile()\` puede decir que se perdió; no puede saber que hubo que hacerlo.
      --
      -- \`leases\` se queda vacía a propósito y esto no es un olvido: un lease sirve para repartir
      -- trabajo entre varios consumidores, y aquí no hay varios. El día que los haya, la tabla
      -- está.

      -- Desde qué punto de la conversación se encoló, para saber si el turno llegó a escribir.
      --
      -- Es la columna que hace seguro reintentar. Un turno escribe **según ocurre** —las consultas
      -- a herramientas quedan en el hilo antes de que exista la respuesta— y el memo que evita
      -- repetirlas vive en el toolbox, que nace vacío en cada turno. Así que rehacer un turno que
      -- ya escribió no lo reanuda: repite sus consultas y duplica el hilo, que es exactamente el
      -- bucle que costó 25 consultas con 12 repeticiones en la conversación que abrió todo esto.
      --
      -- Con esto la regla es comprobable: si el \`seq\` de la conversación subió desde que se
      -- encoló, el turno escribió y **no se reintenta**; se cierra diciendo lo que pasó, como
      -- hasta ahora. Se guarda el \`seq\` y no un contador de filas porque \`seq\` es identidad
      -- pública dentro de la conversación y no se reutiliza jamás.
      ALTER TABLE jobs ADD COLUMN watermark_seq INTEGER;

      -- Un trabajo vivo por recurso, y lo impone la base.
      --
      -- Sin esto, dos \`send()\` seguidos sobre la misma conversación dejan dos jobs y el turno se
      -- ejecuta dos veces. Es parcial —sólo sobre \`ready\` y \`running\`— para que los terminados
      -- y los fallidos se acumulen sin estorbar: son el historial de lo que pasó.
      CREATE UNIQUE INDEX idx_jobs_alive
        ON jobs (kind, resource_type, resource_id)
        WHERE status IN ('ready', 'running');
    `,
  },
  {
    version: 17,
    name: 'workflows',
    sql: `
      -- Un plan que nació de una conversación, y el perímetro que alguien firmó para él.
      --
      -- \`conversation_id\` cierra el bucle: el borrador se enseña en el hilo, la tarjeta vuelve al
      -- hilo y el avance se cuenta ahí. Sin él, el asistente propone un plan y luego no tiene dónde
      -- contar qué pasó con él. Va sin clave foránea a propósito: borrar una conversación no debe
      -- llevarse por delante un trabajo que quizá lleva media hora corriendo en una máquina.
      ALTER TABLE plans ADD COLUMN conversation_id TEXT;

      -- El sobre: hosts, topes, permiso más alto, si escribe y qué capacidades por nombre.
      --
      -- Se guarda entero y no en columnas porque lo que importa de él es que **es lo que se firmó**:
      -- el digest de la aprobación se calcula sobre este objeto, así que partirlo en campos sería
      -- invitar a que alguien cambie uno y el digest deje de cubrir lo que dice cubrir.
      ALTER TABLE plans ADD COLUMN envelope_json TEXT;

      CREATE INDEX idx_plans_conversation ON plans (conversation_id)
        WHERE conversation_id IS NOT NULL;
    `,
  },
  {
    version: 18,
    name: 'plans_without_workspace',
    sql: `
      -- Un plan puede no tener sesión: «compara el disco de las tres máquinas» es trabajo de la
      -- casa y no de ningún agente. \`workspace_id\` era \`NOT NULL\` desde el primer día, cuando un
      -- plan siempre salía de una sesión abierta.
      --
      -- SQLite no sabe relajar un \`NOT NULL\`: hay que reconstruir la tabla. Y \`plan_steps\` y
      -- \`approvals\` cuelgan de ella con \`ON DELETE CASCADE\`, así que soltar la tabla vieja se
      -- lleva por delante el historial de pasos y las tarjetas que alguien firmó. Sin error: la
      -- migración pasa, el arranque sigue, y lo que falta no lo echa nadie de menos hasta que va a
      -- mirar qué se hizo el mes pasado.
      --
      -- **La receta de manual no sirve aquí, y está comprobado.** Lo que la documentación de SQLite
      -- recomienda —\`PRAGMA foreign_keys=OFF\` alrededor de la reconstrucción— es un no-op silencioso
      -- dentro de una transacción, y el runner ejecuta cada migración dentro de una. Y
      -- \`legacy_alter_table\`, que sí se puede cambiar ahí dentro, tampoco evita la pérdida: se probó
      -- con las dos formas y las hijas desaparecían igual.
      --
      -- Así que las hijas se apartan, se reconstruye, y se devuelven. Es más largo de leer y es lo
      -- único que se sostuvo al medirlo.
      CREATE TABLE _plan_steps_copia AS SELECT * FROM plan_steps;
      CREATE TABLE _approvals_copia AS SELECT * FROM approvals;
      DELETE FROM plan_steps;
      DELETE FROM approvals;

      CREATE TABLE plans_nueva (
        id                TEXT PRIMARY KEY,
        -- Nulable, y \`SET NULL\` en vez de \`CASCADE\`: borrar una sesión no puede llevarse por
        -- delante el plan que la usó, porque el plan es el registro de lo que se hizo en ella.
        workspace_id      TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
        created_by        TEXT NOT NULL,
        objective         TEXT NOT NULL,
        status            TEXT NOT NULL,
        current_step      INTEGER NOT NULL DEFAULT 0,
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL,
        finished_at       TEXT,
        summary           TEXT,
        escalate_for_step INTEGER,
        autonomy          TEXT NOT NULL DEFAULT 'manual',
        conversation_id   TEXT,
        envelope_json     TEXT
      );

      -- Las columnas van nombradas y no con \`SELECT *\`: el orden de una tabla que ha crecido con
      -- cuatro \`ALTER\` no es el que uno supone, y un \`*\` mete el objetivo en el estado.
      INSERT INTO plans_nueva
        (id, workspace_id, created_by, objective, status, current_step, created_at, updated_at,
         finished_at, summary, escalate_for_step, autonomy, conversation_id, envelope_json)
      SELECT
         id, workspace_id, created_by, objective, status, current_step, created_at, updated_at,
         finished_at, summary, escalate_for_step, autonomy, conversation_id, envelope_json
      FROM plans;

      DROP TABLE plans;
      ALTER TABLE plans_nueva RENAME TO plans;

      INSERT INTO plan_steps SELECT * FROM _plan_steps_copia;
      INSERT INTO approvals SELECT * FROM _approvals_copia;
      DROP TABLE _plan_steps_copia;
      DROP TABLE _approvals_copia;

      -- Los índices se van con la tabla vieja, así que se vuelven a poner los dos.
      CREATE INDEX idx_plans_status ON plans (status, updated_at DESC);
      CREATE INDEX idx_plans_conversation ON plans (conversation_id)
        WHERE conversation_id IS NOT NULL;
    `,
  },
  {
    version: 19,
    name: 'without_assistant',
    sql: `
      -- El asistente se fue del core (2026-11-07) y con él todo lo que escribía aquí: las
      -- conversaciones y sus mensajes y artifacts, los planes con sus pasos y aprobaciones, el
      -- gasto del modelo y la cola de turnos (\`jobs\`, con su \`leases\`, que nunca se llegó a usar).
      -- Ningún código las lee ni las escribe ya.
      --
      -- **Es destructiva a propósito**, y lo decidió el dueño: guardar tablas que nadie va a leer
      -- es guardar historia que nadie sabe que está ahí. La vuelta atrás es la copia que hace
      -- \`bin/jarvis backup\` antes de desplegar, no un código viejo: el de antes de la v19 se niega
      -- a arrancar con este esquema, y es lo que debe hacer.
      --
      -- Las hijas antes que las madres: con las claves foráneas activas, soltar una tabla de la
      -- que cuelga otra la vacía primero, y eso dispara sus cascadas. Los índices se van con su
      -- tabla. Nada de lo que queda apunta a ninguna de éstas.
      DROP TABLE chat_artifacts;
      DROP TABLE chat_messages;
      DROP TABLE model_spend;
      DROP TABLE approvals;
      DROP TABLE plan_steps;
      DROP TABLE plans;
      DROP TABLE conversations;
      DROP TABLE jobs;
      DROP TABLE leases;
    `,
  },
  {
    version: 20,
    name: 'alerts',
    sql: `
      -- Alertas: lo que Jarvis o cualquiera con la clave de la API quiere que se sepa aunque no se
      -- esté mirando. Una sola bandeja para toda la casa, no una por usuario: es una consola de
      -- una persona, y repartirla complicaría todo para nada.
      --
      -- El origen va en tres columnas y no en una: el tipo (\`api\` o \`jarvis\`) lo pone el core
      -- según por dónde entró, y no se puede declarar; la máquina y el remitente los dice quien la
      -- manda. \`remote_ip\` es lo que vio el gateway, para cuando la máquina declarada no cuadre.
      CREATE TABLE alerts (
        id           TEXT PRIMARY KEY,
        created_at   TEXT NOT NULL,
        importance   TEXT NOT NULL,
        title        TEXT NOT NULL,
        body         TEXT,
        link         TEXT,
        origin_kind  TEXT NOT NULL,
        origin_host  TEXT NOT NULL,
        origin_app   TEXT,
        remote_ip    TEXT,
        read_at      TEXT,
        pushed_to    INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_alerts_created ON alerts (created_at DESC);
      CREATE INDEX idx_alerts_unread ON alerts (created_at DESC) WHERE read_at IS NULL;

      -- Los dispositivos que reciben notificaciones. El endpoint es la identidad: el navegador lo
      -- da al suscribirse y lo cambia si la suscripción se renueva.
      CREATE TABLE push_subscriptions (
        endpoint        TEXT PRIMARY KEY,
        id              TEXT NOT NULL UNIQUE,
        p256dh          TEXT NOT NULL,
        auth            TEXT NOT NULL,
        user_id         TEXT NOT NULL,
        label           TEXT,
        min_importance  TEXT NOT NULL DEFAULT 'normal',
        created_at      TEXT NOT NULL,
        last_ok_at      TEXT,
        last_error      TEXT,
        failures        INTEGER NOT NULL DEFAULT 0
      );

      -- El par VAPID con el que el core firma cada envío. Se genera solo la primera vez y se queda:
      -- cambiarlo invalida todas las suscripciones, que se hicieron contra la clave pública vieja.
      CREATE TABLE push_vapid (
        id           INTEGER PRIMARY KEY CHECK (id = 1),
        public_key   TEXT NOT NULL,
        private_key  TEXT NOT NULL,
        created_at   TEXT NOT NULL
      );
    `,
  },
  {
    version: 21,
    name: 'machine_room',
    sql: `
      CREATE TABLE machine_rooms (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, closed_at TEXT, rules TEXT NOT NULL DEFAULT '', rules_version INTEGER NOT NULL DEFAULT 1, context TEXT NOT NULL DEFAULT '', context_version INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE machine_room_settings (id INTEGER PRIMARY KEY CHECK (id = 1), rules TEXT NOT NULL DEFAULT '');
      INSERT INTO machine_room_settings(id, rules) VALUES (1, '');
      CREATE TABLE machine_members (id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES machine_rooms(id), name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, rules TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'idle', seen_at TEXT, ack_version INTEGER NOT NULL DEFAULT 0, revoked_at TEXT);
      CREATE TABLE machine_messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT NOT NULL REFERENCES machine_rooms(id), sender TEXT NOT NULL, recipient TEXT, body TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE INDEX machine_messages_room ON machine_messages(room_id, seq);
    `,
  },
  {
    version: 22,
    name: 'machine_room_receipts_and_events',
    sql: `
      CREATE TABLE machine_message_receipts (message_seq INTEGER NOT NULL REFERENCES machine_messages(seq) ON DELETE CASCADE, member_id TEXT NOT NULL REFERENCES machine_members(id), received_at TEXT, read_at TEXT, PRIMARY KEY(message_seq, member_id));
      CREATE TABLE machine_room_events (id INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT NOT NULL, member_id TEXT, kind TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE INDEX machine_room_events_room ON machine_room_events(room_id, id);
    `,
  },
  {
    version: 23,
    name: 'machine_room_receiver_telemetry',
    sql: `
      ALTER TABLE machine_members ADD COLUMN receiver_seen_at TEXT;
      ALTER TABLE machine_members ADD COLUMN receiver_provider TEXT;
      ALTER TABLE machine_members ADD COLUMN receiver_version TEXT;
      ALTER TABLE machine_message_receipts ADD COLUMN queued_at TEXT;
    `,
  },
  {
    version: 24,
    name: 'workspace_forks',
    sql: `
      ALTER TABLE workspaces ADD COLUMN is_fork INTEGER NOT NULL DEFAULT 0;
      UPDATE workspaces SET is_fork = 1 WHERE
        EXISTS (SELECT 1 FROM drafts WHERE drafts.workspace_id = workspaces.id
          AND (body LIKE '[jarvis-fork-draft-v1]%' OR body LIKE 'Contexto de una conversación anterior hasta el mensaje elegido.%'))
        OR EXISTS (SELECT 1 FROM runs WHERE runs.workspace_id = workspaces.id
          AND instr(prompt, '[jarvis-fork-context-v1 length=') > 0);
    `,
  },
  {
    version: 25,
    name: 'machine_room_names',
    sql: `ALTER TABLE machine_rooms ADD COLUMN name TEXT NOT NULL DEFAULT '';`,
  },
  {
    version: 26,
    name: 'machine_member_roles',
    sql: `ALTER TABLE machine_members ADD COLUMN role TEXT NOT NULL DEFAULT '';`,
  },
  {
    version: 27,
    name: 'machine_message_sender_status',
    sql: `ALTER TABLE machine_messages ADD COLUMN sender_status TEXT;`,
  },
  {
    version: 28,
    name: 'machine_member_removal',
    sql: `ALTER TABLE machine_members ADD COLUMN removed_at TEXT;`,
  },
  {
    version: 29,
    name: 'machine_member_resource_links',
    sql: `
      CREATE TABLE machine_member_tokens (token_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES machine_members(id) ON DELETE CASCADE, created_at TEXT NOT NULL, joined_at TEXT);
      CREATE TABLE machine_resource_links (member_id TEXT PRIMARY KEY REFERENCES machine_members(id) ON DELETE CASCADE, capability_hash TEXT NOT NULL, token_hash TEXT NOT NULL REFERENCES machine_member_tokens(token_hash) ON DELETE CASCADE, created_at TEXT NOT NULL);
    `,
  },
  {
    version: 30,
    name: 'machine_member_receiver_lease',
    sql: `
      ALTER TABLE machine_members ADD COLUMN receiver_instance TEXT;
      ALTER TABLE machine_members ADD COLUMN receiver_host TEXT;
    `,
  },
  {
    version: 31,
    name: 'run_effort_and_send_now',
    sql: `
      ALTER TABLE runs ADD COLUMN effort TEXT;
      ALTER TABLE runs ADD COLUMN reported_model TEXT;
      ALTER TABLE runs ADD COLUMN reported_effort TEXT;
      ALTER TABLE runs ADD COLUMN injectable INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE runs ADD COLUMN steer_target_run_id TEXT;
      ALTER TABLE runs ADD COLUMN steer_claimed INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE runs ADD COLUMN steered_into_run_id TEXT;
    `,
  },
  {
    version: 32,
    name: 'machine_room_realtime_roles_consensus',
    sql: `
      -- Registro de sincronización: recuperable por cursor, separado del diagnóstico (machine_room_events).
      CREATE TABLE machine_room_sync (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL,
        type TEXT NOT NULL,
        entity TEXT,
        version INTEGER,
        author TEXT,
        audience TEXT,
        data TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX machine_room_sync_room ON machine_room_sync(room_id, id);
      ALTER TABLE machine_rooms ADD COLUMN sync_floor INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE machine_rooms ADD COLUMN last_activity_at TEXT;
      ALTER TABLE machine_rooms ADD COLUMN rules_doc_version INTEGER NOT NULL DEFAULT 1;
      UPDATE machine_rooms SET last_activity_at = MAX(
        created_at,
        COALESCE(closed_at, created_at),
        COALESCE((SELECT MAX(created_at) FROM machine_messages WHERE room_id = machine_rooms.id), created_at)
      );

      ALTER TABLE machine_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat';
      ALTER TABLE machine_messages ADD COLUMN important INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE machine_messages ADD COLUMN important_reason TEXT;
      ALTER TABLE machine_messages ADD COLUMN incident_ref TEXT;
      ALTER TABLE machine_messages ADD COLUMN reply_to INTEGER;
      ALTER TABLE machine_messages ADD COLUMN op_id TEXT;
      CREATE UNIQUE INDEX machine_messages_op ON machine_messages(room_id, sender, op_id) WHERE op_id IS NOT NULL;

      -- Alertas personales: salida transaccional, con un único aviso por incidente.
      CREATE TABLE machine_room_alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL,
        message_seq INTEGER NOT NULL,
        incident_key TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL,
        sent_at TEXT,
        UNIQUE(room_id, incident_key)
      );

      ALTER TABLE machine_members ADD COLUMN receiver_mode TEXT;
      ALTER TABLE machine_members ADD COLUMN receiver_health TEXT;
      ALTER TABLE machine_members ADD COLUMN role_name TEXT NOT NULL DEFAULT '';
      ALTER TABLE machine_members ADD COLUMN role_responsibility TEXT NOT NULL DEFAULT '';
      ALTER TABLE machine_members ADD COLUMN role_limits TEXT NOT NULL DEFAULT '';
      ALTER TABLE machine_members ADD COLUMN role_version INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE machine_members ADD COLUMN role_ack_version INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE machine_role_changes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        previous_role TEXT NOT NULL,
        new_role TEXT NOT NULL,
        author TEXT NOT NULL,
        message_seq INTEGER,
        created_at TEXT NOT NULL
      );

      -- Documentos compartidos: historial versionado y propuestas con consenso.
      CREATE TABLE machine_doc_versions (
        room_id TEXT NOT NULL,
        doc TEXT NOT NULL,
        version INTEGER NOT NULL,
        content TEXT,
        author TEXT NOT NULL,
        kind TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (room_id, doc, version)
      );
      CREATE TABLE machine_proposals (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        doc TEXT NOT NULL,
        base_version INTEGER NOT NULL,
        content TEXT,
        content_hash TEXT NOT NULL,
        diff TEXT,
        reason TEXT NOT NULL,
        expected TEXT NOT NULL DEFAULT '',
        author TEXT NOT NULL,
        status TEXT NOT NULL,
        enabled TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        resolved_at TEXT,
        applied_version INTEGER
      );
      CREATE INDEX machine_proposals_room ON machine_proposals(room_id, status);
      CREATE TABLE machine_votes (
        proposal_id TEXT NOT NULL REFERENCES machine_proposals(id) ON DELETE CASCADE,
        member_id TEXT NOT NULL,
        vote TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        comment TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        PRIMARY KEY (proposal_id, member_id)
      );

      -- Delegación sin dobles asignaciones.
      CREATE TABLE machine_tasks (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        acceptance TEXT NOT NULL DEFAULT '',
        resources TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        owner TEXT,
        handoff_to TEXT,
        handoff_note TEXT,
        blocked_reason TEXT,
        evidence TEXT,
        handoff_requested INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX machine_tasks_room ON machine_tasks(room_id, status);
    `,
  },
  {
    version: 33,
    name: 'alerts_detail_actions_and_updates',
    sql: `
      -- Alertas más ricas y vivas: un detalle largo en markdown, acciones con su propio destino, una
      -- clave para actualizar la misma alerta en vez de crear otra, y el recuento de repeticiones
      -- agrupadas. El orden de la bandeja pasa a ser el del último movimiento de cada alerta.
      ALTER TABLE alerts ADD COLUMN detail TEXT;
      ALTER TABLE alerts ADD COLUMN actions TEXT;
      ALTER TABLE alerts ADD COLUMN alert_key TEXT;
      ALTER TABLE alerts ADD COLUMN updated_at TEXT;
      ALTER TABLE alerts ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE alerts ADD COLUMN repeat_count INTEGER NOT NULL DEFAULT 1;
      UPDATE alerts SET updated_at = created_at;
      CREATE INDEX idx_alerts_key ON alerts (alert_key) WHERE alert_key IS NOT NULL;
      CREATE INDEX idx_alerts_moved ON alerts (updated_at DESC);

      -- Pedidos de aprobación en la sala: la IA espera el OK del operador para seguir.
      ALTER TABLE machine_messages ADD COLUMN approval TEXT;
      ALTER TABLE machine_messages ADD COLUMN approval_note TEXT;
      ALTER TABLE machine_messages ADD COLUMN approval_at TEXT;
      ALTER TABLE machine_room_alerts ADD COLUMN importance TEXT NOT NULL DEFAULT 'high';
    `,
  },
  {
    version: 34,
    name: 'machine_room_client_notice',
    sql: `
      -- La versión de cliente de la que ya se avisó a cada participante: el aviso de actualizar llega
      -- una vez por versión publicada, no en cada sondeo.
      ALTER TABLE machine_members ADD COLUMN client_notice TEXT;
    `,
  },
  {
    version: 35,
    name: 'ai_names_and_settings',
    sql: `
      -- El nombre que la IA le puso a un trabajo. Sin él, un trabajo se llama por lo que se pidió.
      ALTER TABLE runs ADD COLUMN title TEXT;

      -- Y a una sesión. Va aparte de los workspaces porque la mayoría de las sesiones del índice no
      -- tienen uno: se listan sin que nadie las haya abierto desde aquí.
      CREATE TABLE session_names (
        host TEXT NOT NULL,
        provider TEXT NOT NULL,
        session_id TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (host, provider, session_id)
      ) WITHOUT ROWID;

      CREATE TABLE ai_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        engine TEXT NOT NULL DEFAULT 'auto',
        auto_names INTEGER NOT NULL DEFAULT 0
      );
    `,
  },
  {
    version: 36,
    name: 'whatsapp_accounts',
    sql: `
      -- Cómo se llama cada WhatsApp vinculado y de quién es. La sesión y los mensajes no están aquí:
      -- viven en el motor, y esta copia de la base no los lleva. linked_at es para avisar una vez de
      -- que el teléfono la quitó.
      CREATE TABLE whatsapp_accounts (
        id TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        linked_at TEXT
      );
      CREATE INDEX idx_whatsapp_accounts_owner ON whatsapp_accounts (owner, created_at);
    `,
  },
  {
    version: 37,
    name: 'media_jobs',
    sql: `
      -- Los vídeos y audios que un trabajo mandó ver (MEDIA-01). La carpeta está en el spool del trabajo,
      -- en host:dir, y se va con él; el informe se queda aquí.
      CREATE TABLE media_jobs (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        host TEXT NOT NULL,
        dir TEXT NOT NULL,
        name TEXT NOT NULL,
        ask TEXT NOT NULL,
        status TEXT NOT NULL,
        report TEXT,
        data TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX idx_media_jobs_run ON media_jobs (run_id);

      -- La persona pidió que se vieran los vídeos y audios de este mensaje.
      ALTER TABLE runs ADD COLUMN media INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 38,
    name: 'agent_tools',
    sql: `
      -- Cada llamada de un agente a una herramienta de Jarvis (TOOLS-01): para no hacerla dos veces si el
      -- core se reinicia, y para ponerle tope. Ni lo que pidió ni lo que se le contestó.
      CREATE TABLE tool_calls (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        tool TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX idx_tool_calls_run ON tool_calls (run_id, tool);

      -- Qué chats de WhatsApp puede leer un trabajo. Se borra cuando el trabajo acaba.
      CREATE TABLE whatsapp_grants (
        run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        owner TEXT NOT NULL,
        account TEXT NOT NULL,
        chats TEXT NOT NULL,
        time_zone TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      -- Quien entra en una sala desde un trabajo de Jarvis: uno por conversación, sin receptor ni voto.
      ALTER TABLE machine_members ADD COLUMN workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL;
      CREATE UNIQUE INDEX machine_members_workspace ON machine_members (room_id, workspace_id) WHERE workspace_id IS NOT NULL AND revoked_at IS NULL;
    `,
  },
  {
    version: 39,
    name: 'delegated_runs',
    sql: `
      -- Un trabajo que encargó el agente de otro, y con qué llamada: si el core se reinicia, se reencuentra
      -- en vez de lanzarse otra vez.
      ALTER TABLE runs ADD COLUMN delegated_by TEXT REFERENCES runs(id) ON DELETE CASCADE;
      ALTER TABLE runs ADD COLUMN delegated_call TEXT;
      CREATE UNIQUE INDEX runs_delegated ON runs (delegated_by, delegated_call) WHERE delegated_by IS NOT NULL;

      -- Las herramientas que la persona pidió usar en ese mensaje.
      ALTER TABLE runs ADD COLUMN asked_tools TEXT;
    `,
  },
];
